import { beforeEach, describe, expect, it } from 'vitest'
import { LITTLEP_TONES, loadLittlepTone, saveLittlepTone, toneSystemLine } from './littlepTone'

describe('问小 P 语气偏好（第 12 批 backlog 37）', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  it('缺省=简洁（历史行为），且三档 id 都能读回', () => {
    expect(loadLittlepTone()).toBe('concise')
    for (const t of LITTLEP_TONES) {
      saveLittlepTone(t.id)
      expect(loadLittlepTone()).toBe(t.id)
    }
  })

  it('localStorage 坏值回落简洁档（prefsFile 缓存在测试环境为空）', () => {
    localStorage.setItem('littlep-tone', JSON.stringify('not-a-tone'))
    expect(loadLittlepTone()).toBe('concise')
    localStorage.setItem('littlep-tone', 'broken-json')
    expect(loadLittlepTone()).toBe('concise')
  })

  it('每档都有非空的风格指令行，且三行互不相同', () => {
    for (const t of LITTLEP_TONES) {
      expect(t.prompt.length).toBeGreaterThan(4)
    }
    expect(new Set(LITTLEP_TONES.map((t) => t.prompt)).size).toBe(LITTLEP_TONES.length)
    expect(toneSystemLine('detailed')).toBe(LITTLEP_TONES.find((t) => t.id === 'detailed')!.prompt)
  })
})
