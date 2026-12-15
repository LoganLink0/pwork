import { useEffect, useMemo, useState } from 'react'
import {
  listClips, remove, clearAll, restoreToClipboard, saveAsNote,
  clipHistoryEnabled, setClipHistoryEnabled,
  type ClipItem,
} from '../../engine/clipHistory'
import { Toaster } from './Toast'
import { ConfirmDialog } from './ConfirmDialog'
import { confirmDialog } from '../../engine/confirm'
import { toast } from '../../engine/toast'
import { useUi } from '../../store/ui'

/**
 * 剪贴板历史浮层（0.1.29 项 49，主窗 overlay 形态，Windows 专属）：
 * 全局热键 Ctrl+` 把主窗提到前台并打开（与速记浮层 N 键同形态）。
 * 列表数据在独立 IndexedDB（engine/clipHistory）。图片条目不预载字节（列表只显示
 * 尺寸与大小占位——大截图的 base64 逐条累积会把渲染进程内存推高；「存为速记」
 * 点击时才按需读一次），点击条目=回贴（Rust 侧从盘读，写回系统剪贴板后关闭）。
 * 顶部开关=记录暂停（Rust 监听同步停）；清空=全部条目+磁盘图片一并删除。
 * 必须挂 ConfirmDialog 与 Toaster 宿主（PaletteWindow 同款事故教训）。
 */
export function ClipHistoryWindow() {
  const clipOpen = useUi((s) => s.clipOpen)
  const closeClip = useUi((s) => s.closeClip)
  const [items, setItems] = useState<ClipItem[]>([])
  const [query, setQuery] = useState('')
  // 开关态渲染期派生（clipOpen 翻转与 toggle 各自触发重渲染时都会重读，免 effect 同步）
  const [, setToggleTick] = useState(0)
  const enabled = clipOpen ? clipHistoryEnabled() : false

  const reload = () => {
    void listClips().then(setItems).catch(() => setItems([]))
  }

  useEffect(() => {
    // 打开时刷新列表（浮层关着期间剪贴板可能已变化）
    if (clipOpen) reload()
  }, [clipOpen])

  function hide() {
    closeClip()
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && useUi.getState().clipOpen) useUi.getState().closeClip()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return items
    return items.filter((it) =>
      it.kind === 'text' ? (it.text ?? '').toLowerCase().includes(q)
        : it.kind === 'files' ? (it.files ?? []).some((f) => f.toLowerCase().includes(q))
          : `图片 ${it.image?.width}×${it.image?.height}`.toLowerCase().includes(q),
    )
  }, [items, query])

  async function onRestore(item: ClipItem) {
    try {
      await restoreToClipboard(item)
    } catch (err) {
      toast('error', `回贴失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  async function onSaveNote(item: ClipItem) {
    try {
      await saveAsNote(item)
      toast('ok', '已存入速记（带「剪贴板」标签）')
    } catch (err) {
      toast('error', `存速记失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  async function onRemove(item: ClipItem) {
    await remove(item.id)
    reload()
  }

  async function onClearAll() {
    const yes = await confirmDialog({ title: '清空剪贴板历史？', body: '全部历史条目与图片文件会被删除，不可恢复。', danger: true, confirmLabel: '清空', cancelLabel: '取消' })
    if (!yes) return
    await clearAll()
    reload()
    toast('ok', '剪贴板历史已清空')
  }

  function onToggle() {
    const next = !enabled
    setClipHistoryEnabled(next)
    setToggleTick((t) => t + 1)
    toast(next ? 'ok' : 'info', next ? '已开始记录剪贴板' : '已暂停记录剪贴板')
  }

  if (!clipOpen) return null
  return (
    <div className="overlay" data-clip="1" onClick={(e) => { if (e.target === e.currentTarget) hide() }}>
    <div className="clip-win" role="dialog" aria-label="剪贴板历史">
      <div className="clip-head">
        <input
          className="clip-search"
          placeholder="搜索历史内容…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          autoFocus
          aria-label="搜索剪贴板历史"
        />
        <label className="clip-toggle" title="暂停后不再记录新的剪贴板内容">
          <input type="checkbox" checked={enabled} onChange={onToggle} />
          记录中
        </label>
        <button type="button" className="clip-btn" onClick={() => void onClearAll()}>清空</button>
      </div>
      <div className="clip-list">
        {filtered.length === 0 && (
          <div className="clip-empty">
            {items.length === 0
              ? (enabled
                ? '还没有记录——去任何应用复制一段文字、一个文件或一张截图，它会自动出现在这里'
                : '记录已关闭。打开上面的「记录中」开关后，复制的文字、文件和截图才会进到这里')
              : '没有匹配的内容'}
          </div>
        )}
        {filtered.map((it) => (
          <div key={it.id} className="clip-row" onClick={() => void onRestore(it)} role="button" tabIndex={0}
            onKeyDown={(e) => { if (e.key === 'Enter') void onRestore(it) }}>
            <span className={`clip-kind clip-kind-${it.kind}`} aria-hidden="true">
              {it.kind === 'text' ? '文' : it.kind === 'files' ? '件' : '图'}
            </span>
            <div className="clip-body">
              {it.kind === 'text' && <span className="clip-text">{it.text}</span>}
              {it.kind === 'files' && (
                <span className="clip-text">
                  {(it.files ?? []).slice(0, 3).map((f) => f.split('\\').pop()?.split('/').pop()).join('、')}
                  {(it.files?.length ?? 0) > 3 ? ` 等 ${it.files?.length} 个文件` : ''}
                </span>
              )}
              {it.kind === 'image' && (
                <span className="clip-imgrow">
                  <span className="clip-imgmeta">
                    图片 {it.image?.width}×{it.image?.height} · {Math.max(1, Math.round((it.image?.bytes ?? 0) / 1024))} KB · 回贴后 Ctrl+V 即为这张图
                  </span>
                </span>
              )}
            </div>
            <span className="clip-time">{new Date(it.createdAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}</span>
            <span className="clip-actions">
              <button type="button" onClick={(e) => { e.stopPropagation(); void onSaveNote(it) }} title="存为速记">速记</button>
              <button type="button" onClick={(e) => { e.stopPropagation(); void onRemove(it) }} title="删除这条">删</button>
            </span>
          </div>
        ))}
      </div>
      <div className="clip-foot">
        {items.length} 条 · 点条目回贴后按 Ctrl+V 粘贴 · 复制的密码也会被记录，用完记得清空
      </div>
      <ConfirmDialog />
      <Toaster />
    </div>
    </div>
  )
}
