import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  pushFromEvent, listClips, remove, clearAll,
  clipHistoryEnabled, setClipHistoryEnabled,
} from './clipHistory'

/**
 * 剪贴板历史引擎测试（0.1.29 项 49）：开关门控/去重/上限淘汰/删除清理。
 * fake-indexeddb 内存实现（setup.ts 全局注入，铁律 7 与真实库物理隔离）；
 * Tauri invoke 桩只记录调用（图片读取返回 1×1 PNG base64）。
 */

// 1×1 透明 PNG（真实字节，atob 可解）
const PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

const invokeCalls: { cmd: string; args: Record<string, unknown> }[] = []
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
    invokeCalls.push({ cmd, args: args ?? {} })
    if (cmd === 'clip_image_read') return PNG_B64
    return null
  }),
}))

beforeEach(async () => {
  invokeCalls.length = 0
  localStorage.clear()
  localStorage.setItem('pwork-welcomed', '1')
  localStorage.removeItem('pwork-clip-history-on')
  // 独立库不在 setup 的主库清理名单里——每例开头清自己的库（跨用例零残留）
  await clearAll()
})

describe('剪贴板历史引擎', () => {
  it('开关默认关：pushFromEvent 不入库', async () => {
    await pushFromEvent({ kind: 'text', text: '草稿一段' })
    expect(await listClips()).toHaveLength(0)
    expect(clipHistoryEnabled()).toBe(false)
  })

  it('开启后文本入库；相同文本去重置顶（单条）', async () => {
    setClipHistoryEnabled(true)
    localStorage.setItem('pwork-clip-history-on', '1')
    await pushFromEvent({ kind: 'text', text: '第一段' })
    await pushFromEvent({ kind: 'text', text: '第二段' })
    await pushFromEvent({ kind: 'text', text: '第一段' })
    const items = await listClips()
    expect(items).toHaveLength(2)
    expect(items[0]?.text).toBe('第一段')
    expect(items[1]?.text).toBe('第二段')
  })

  it('空文本/未知类型不入库', async () => {
    setClipHistoryEnabled(true)
    await pushFromEvent({ kind: 'text', text: '   ' })
    await pushFromEvent({ kind: 'weird' })
    expect(await listClips()).toHaveLength(0)
  })

  it('文件事件入库与去重；文件回贴命令带路径清单', async () => {
    setClipHistoryEnabled(true)
    await pushFromEvent({ kind: 'files', files: ['C:\\a\\报告.docx', 'C:\\b\\数据.xlsx'] })
    await pushFromEvent({ kind: 'files', files: ['C:\\a\\报告.docx', 'C:\\b\\数据.xlsx'] })
    const items = await listClips()
    expect(items).toHaveLength(1)
    expect(items[0]?.files).toEqual(['C:\\a\\报告.docx', 'C:\\b\\数据.xlsx'])
  })

  it('图片事件入库：指纹按图片字节，同图去重为一条', async () => {
    setClipHistoryEnabled(true)
    await pushFromEvent({ kind: 'image', path: 'clip_1.png', width: 1, height: 1, bytes: PNG_B64.length })
    await pushFromEvent({ kind: 'image', path: 'clip_2.png', width: 1, height: 1, bytes: PNG_B64.length })
    const items = await listClips()
    expect(items).toHaveLength(1)
    // 两条图片都向 Rust 要过字节（读回算指纹）；旧条目删除时触发文件清理
    const reads = invokeCalls.filter((c) => c.cmd === 'clip_image_read')
    expect(reads).toHaveLength(2)
    const removes = invokeCalls.filter((c) => c.cmd === 'clip_image_remove')
    expect(removes).toHaveLength(1)
  })

  it('上限 50 条：超出淘汰最旧（图片条目同时清理文件）', async () => {
    setClipHistoryEnabled(true)
    for (let i = 0; i < 52; i++) {
      await pushFromEvent({ kind: 'text', text: `内容${i}` })
    }
    const items = await listClips()
    expect(items).toHaveLength(50)
    expect(items[0]?.text).toBe('内容51')
    expect(items[49]?.text).toBe('内容2')
  })

  it('remove 删图片条目时清理磁盘文件；clearAll 全清', async () => {
    setClipHistoryEnabled(true)
    await pushFromEvent({ kind: 'image', path: 'clip_9.png', width: 1, height: 1, bytes: 100 })
    const items = await listClips()
    expect(items).toHaveLength(1)
    invokeCalls.length = 0
    await remove(items[0]!.id)
    expect(invokeCalls.some((c) => c.cmd === 'clip_image_remove')).toBe(true)
    await pushFromEvent({ kind: 'text', text: '再来一条' })
    await clearAll()
    expect(await listClips()).toHaveLength(0)
  })
})
