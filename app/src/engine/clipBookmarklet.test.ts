import { describe, expect, it } from 'vitest'
import { clipBookmarklet } from './clipBookmarklet'

/** 书签脚本生成器契约：javascript: 单行可执行形态 + 令牌内嵌 + 固定回环端点 + 诚实弹窗 */
describe('clipBookmarklet', () => {
  const s = clipBookmarklet('abc123')

  it('是 javascript: 单行脚本（书签栏要求）', () => {
    expect(s.startsWith('javascript:')).toBe(true)
    expect(s).not.toContain('\n')
  })

  it('内嵌令牌与固定回环端点，页面网址只作数据字段', () => {
    expect(s).toContain("'abc123'")
    expect(s).toContain('http://127.0.0.1:8788/api/v1/library/items')
    expect(s).toContain('url: location.href')
  })

  it('弹窗如实报告三种结果（成功/网关报错/未运行）', () => {
    expect(s).toContain("j.ok ? '已送入 PWORK 条目库'")
    expect(s).toContain("'送入失败：' + (j.error || '')")
    expect(s).toContain("alert('送入失败：PWORK 未运行？')")
  })
})
