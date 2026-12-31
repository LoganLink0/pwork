import { render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import App from '../../../App'

/** 复盘仪表盘集成：回顾概览取值格式回归 */
describe('复盘仪表盘', () => {
  it('回顾概览的行动完成率不含重复百分号（回归 0%% 双号）', async () => {
    window.location.hash = '#/review'
    render(<App />)
    const aside = await screen.findByLabelText('回顾概览', {}, { timeout: 15000 })
    const row = within(aside).getByText('行动完成率').closest('.kv')
    expect(row).toBeTruthy()
    const val = row!.querySelector('b')?.textContent ?? ''
    expect(val).not.toContain('%%')
    if (val.includes('%')) expect(val.indexOf('%')).toBe(val.length - 1)
  })
})
