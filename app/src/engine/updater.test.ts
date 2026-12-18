import { describe, expect, it } from 'vitest'
import { versionBase } from './updater'

/** 内测 fix 轮防护的比较键（0.1.29 用户实测「发现新版本 v0.1.28」降级覆盖误导） */
describe('versionBase（fix 轮防护的比较键）', () => {
  it('剥掉 fix 后缀取基础号', () => {
    expect(versionBase('0.1.28-fix4')).toBe('0.1.28')
    expect(versionBase('0.1.28')).toBe('0.1.28')
    expect(versionBase('0.1.29')).toBe('0.1.29')
  })

  it('同基础号判定：本地 fix 轮不早于同号线上正式版', () => {
    const local = '0.1.28-fix4'
    const remoteSame = '0.1.28'
    const remoteHigher = '0.1.29'
    expect(versionBase(local) === versionBase(remoteSame)).toBe(true) // 不提示更新
    expect(versionBase(local) === versionBase(remoteHigher)).toBe(false) // 正常提示
  })
})
