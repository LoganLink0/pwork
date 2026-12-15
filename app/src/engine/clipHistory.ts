/**
 * 剪贴板历史（0.1.29 项 49，Windows 专属）：
 * Rust 监听线程捕获系统剪贴板变化（文本/文件/图片）后发 clipboard-changed 事件，
 * 这里负责入库——独立 Dexie 库（不进主库的备份/云端/迁移体系：剪贴板历史是易失性
 * 辅助缓存，清空=一键删除，隐私口径清晰），图片字节驻留磁盘（数据目录 clipboard/，
 * 元数据存路径，预览经 Rust 读回 base64），上限 50 条淘汰最旧。
 * 开关默认关：剪贴板会记录包括密码在内的一切复制内容（微软 Win+V 系统剪贴板历史
 * 同款先例），在 设置 → 数据 显式开启。
 */
import Dexie, { type Table } from 'dexie'
import { invoke as tauriInvoke } from '@tauri-apps/api/core'
import { toast } from './toast'

export interface ClipItem {
  id: string
  kind: 'text' | 'files' | 'image'
  text?: string
  files?: string[]
  /** 图片条目：path 为数据目录 clipboard/ 内的文件名（clip_<时间戳>.png） */
  image?: { path: string; width: number; height: number; bytes: number }
  /** 去重指纹：文本/文件列表按内容 SHA-256；图片按字节 SHA-256（入库时读回计算） */
  fingerprint: string
  createdAt: number
}

const CLIP_DB = 'pwork-clip-history'
const MAX_ITEMS = 50
const ON_KEY = 'pwork-clip-history-on'

class ClipDB extends Dexie {
  clips!: Table<ClipItem, string>

  constructor() {
    super(CLIP_DB)
    this.version(1).stores({
      clips: 'id, createdAt, fingerprint',
    })
  }
}

let db: ClipDB | null = null
function clipDb(): ClipDB {
  if (!db) db = new ClipDB()
  return db
}

/** 单调递增时间戳锚（push 用，保证并列毫秒下排序稳定） */
let lastClipAt = 0

export function clipHistoryEnabled(): boolean {
  try {
    return localStorage.getItem(ON_KEY) === '1'
  } catch {
    return false
  }
}

export function setClipHistoryEnabled(on: boolean): void {
  try {
    localStorage.setItem(ON_KEY, on ? '1' : '0')
  } catch {
    /* 存不进配置时开关只影响本次会话 */
  }
  // Rust 侧开关同步（监听线程据此跳过读取——事件双闸的一闸）
  tauriInvoke('set_clip_history_enabled', { on }).catch(() => {
    /* 非 Tauri 环境（网页版无此能力）静默 */
  })
}

/** 按需读取图片字节（base64），预览与「存为速记」共用 */
export async function clipImageBytesBase64(path: string): Promise<string> {
  return tauriInvoke<string>('clip_image_read', { path })
}

async function sha256Hex(input: string | Uint8Array): Promise<string> {
  const data = typeof input === 'string' ? new TextEncoder().encode(input) : input
  const digest = await crypto.subtle.digest('SHA-256', data as unknown as ArrayBuffer)
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** Rust clipboard-changed 事件 → 入库（开关、去重、淘汰都在这里收口） */
export async function pushFromEvent(payload: {
  kind?: string
  text?: string
  files?: unknown
  path?: string
  width?: number
  height?: number
  bytes?: number
}): Promise<void> {
  if (!clipHistoryEnabled()) return
  const kind = payload.kind
  let fingerprint: string
  const item: ClipItem = {
    id: `clip_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    kind: kind === 'image' ? 'image' : kind === 'files' ? 'files' : 'text',
    fingerprint: '',
    createdAt: Date.now(),
  }
  try {
    if (item.kind === 'text') {
      const text = String(payload.text ?? '').replace(/\r\n/g, '\n')
      if (!text.trim()) return
      item.text = text
      fingerprint = await sha256Hex(text)
    } else if (item.kind === 'files') {
      const files = Array.isArray(payload.files) ? payload.files.map(String).filter(Boolean) : []
      if (files.length === 0) return
      item.files = files
      fingerprint = await sha256Hex(files.join('\n'))
    } else if (item.kind === 'image') {
      const path = String(payload.path ?? '')
      if (!path) return
      item.image = {
        path,
        width: Number(payload.width ?? 0),
        height: Number(payload.height ?? 0),
        bytes: Number(payload.bytes ?? 0),
      }
      // 指纹按图片字节（读回算 SHA-256）——同图重复复制会命中去重
      const b64 = await clipImageBytesBase64(path)
      const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
      fingerprint = await sha256Hex(bin)
    } else {
      return
    }
  } catch (err) {
    toast('error', `剪贴板历史入库失败：${err instanceof Error ? err.message : String(err)}`)
    return
  }
  item.fingerprint = fingerprint
  await push(item)
}

async function push(item: ClipItem): Promise<void> {
  const d = clipDb()
  // createdAt 单调递增：快速连复制会在同一毫秒产生并列时间戳，orderBy 排序在并列值
  // 间不稳定，淘汰最旧的判断会漂移——至少比上一条晚 1ms
  lastClipAt = Math.max(Date.now(), lastClipAt + 1)
  item.createdAt = lastClipAt
  // 去重：相同指纹删旧插新（置顶到最新）；同指纹旧条目若是图片，其文件已被新文件替代
  //（Rust 每次落新文件），旧条目删除时文件一并清理
  const dup = await d.clips.where('fingerprint').equals(item.fingerprint).toArray()
  for (const old of dup) {
    await remove(old.id)
  }
  await d.clips.put(item)
  // 淘汰：超过上限删最旧（图片条目同时删磁盘文件）
  const all = await d.clips.orderBy('createdAt').toArray()
  if (all.length > MAX_ITEMS) {
    const stale = all.slice(0, all.length - MAX_ITEMS)
    for (const old of stale) {
      await remove(old.id)
    }
  }
}

export async function listClips(): Promise<ClipItem[]> {
  const all = await clipDb().clips.orderBy('createdAt').toArray()
  return all.reverse()
}

/** 删除单条（图片条目同时删磁盘文件——文件不存在时 Rust 侧静默成功） */
export async function remove(id: string): Promise<void> {
  const d = clipDb()
  const item = await d.clips.get(id)
  if (item?.image?.path) {
    await tauriInvoke('clip_image_remove', { path: item.image.path }).catch(() => {})
  }
  await d.clips.delete(id)
}

/** 清空全部（图片文件一并清理——隐私口径：一键清空后不留任何残留） */
export async function clearAll(): Promise<void> {
  const d = clipDb()
  const all = await d.clips.toArray()
  for (const item of all) {
    if (item.image?.path) {
      await tauriInvoke('clip_image_remove', { path: item.image.path }).catch(() => {})
    }
  }
  await d.clips.clear()
}

/** 回贴：把历史条目写回系统剪贴板（文本/图片/文件统一走自定义命令——浮层窗
 *  不授剪贴板插件权限，capability 最小面），成功后关浮层 */
export async function restoreToClipboard(item: ClipItem): Promise<void> {
  if (item.kind === 'text') {
    await tauriInvoke('clip_text_restore', { text: item.text })
  } else if (item.kind === 'files' && item.files) {
    await tauriInvoke('clip_files_restore', { paths: item.files })
  } else if (item.kind === 'image' && item.image) {
    await tauriInvoke('clip_image_write_back', { path: item.image.path })
  }
  await tauriInvoke('clip_history_hide').catch(() => {})
}

/** 存为速记：文本/文件直接入速记库；图片经附件通路转速记（与粘贴即存同款，字节落盘） */
export async function saveAsNote(item: ClipItem): Promise<string> {
  const { useNotes } = await import('../store/notes')
  if (item.kind === 'image' && item.image) {
    const b64 = await clipImageBytesBase64(item.image.path)
    const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
    const { saveImageAttachment } = await import('./attachments')
    const att = await saveImageAttachment(new Blob([bin], { type: 'image/png' }), item.image.path)
    const note = await useNotes.getState().create({
      body: '（图片）',
      source: 'quick',
      tags: ['剪贴板'],
      attachments: [att],
    })
    return note.id
  }
  // 文件条目：全部为图片扩展名时按图片附件入速记（2026-12-14 用户验证指认——
  // 微信等应用复制图片是把它作为文件放进剪贴板的，历史里 kind=files，
  // 存速记若拼路径文本，用户看到的是一串路径而不是图片）
  if (item.kind === 'files' && item.files) {
    const imgRe = /\.(png|jpe?g|gif|webp|bmp)$/i
    const mimeOf = (f: string): string => {
      const ext = f.split('.').pop()?.toLowerCase() ?? ''
      if (ext === 'png') return 'image/png'
      if (ext === 'gif') return 'image/gif'
      if (ext === 'webp') return 'image/webp'
      if (ext === 'bmp') return 'image/bmp'
      return 'image/jpeg'
    }
    if (item.files.length > 0 && item.files.every((f) => imgRe.test(f))) {
      const { saveImageAttachment } = await import('./attachments')
      const atts = []
      for (const f of item.files) {
        const b64 = await tauriInvoke<string>('clip_file_read', { path: f })
        const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
        const name = f.split('\\').pop()?.split('/').pop() ?? 'image'
        atts.push(await saveImageAttachment(new Blob([bin], { type: mimeOf(name) }), name))
      }
      const note = await useNotes.getState().create({
        body: atts.length > 1 ? `（图片 ×${atts.length}）` : '（图片）',
        source: 'quick',
        tags: ['剪贴板'],
        attachments: atts,
      })
      return note.id
    }
    const note = await useNotes.getState().create({
      body: item.files.join('\n'),
      source: 'quick',
      tags: ['剪贴板'],
    })
    return note.id
  }
  const note = await useNotes
    .getState()
    .create({ body: (item.text ?? '').slice(0, 50_000), source: 'quick', tags: ['剪贴板'] })
  return note.id
}
