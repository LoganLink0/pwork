import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import App from '../App'
import { useGoals } from '../store/goals'
import { todayLocal } from '../engine/datetime'

/** 目标模块集成：创建带期限、行内编辑（标题+期限一次改全） */

async function gotoGoals(user: ReturnType<typeof userEvent.setup>) {
  await user.click(within(screen.getByLabelText('主导航')).getByRole('link', { name: '目标' }))
  await screen.findByTestId('goal-quick-add')
}

describe('目标模块', () => {
  it('快速创建即可带期限 → 行内编辑一次改标题与期限（2026-10-24 重做）', async () => {
    const user = userEvent.setup()
    render(<App />)
    const g = useGoals.getState()
    await g.load()
    await gotoGoals(user)

    // 创建时就填期限（自绘日期选择：点开用「今天」快捷）
    await user.type(screen.getByLabelText('新目标'), '带期限的目标')
    await user.click(screen.getByLabelText('新目标期限（可选）'))
    await user.click(screen.getByRole('button', { name: '今天' }))
    await user.type(screen.getByLabelText('新目标'), '{Enter}')
    await waitFor(() => {
      const stored = useGoals.getState().goals.find((x) => x.title === '带期限的目标')
      expect(stored?.due).toBe(todayLocal())
    })

    // 点击整卡进编辑：标题与期限一次改全（2026-10-25 点击热区=整卡）
    const row = screen.getByText('带期限的目标').closest<HTMLElement>('[data-testid="goal-row"]')!
    await user.click(row)
    const editRow = await screen.findByTestId('goal-edit')
    const titleInput = within(editRow).getByLabelText('目标标题')
    await user.clear(titleInput)
    await user.type(titleInput, '改名并延期的目标')
    const dueInput = within(editRow).getByLabelText('目标期限')
    // 自绘日期选择：点开弹层，翻到目标月点具体日期格（今天+3）
    await user.click(dueInput)
    const t3 = new Date(Date.now() + 3 * 86_400_000)
    if (t3.getMonth() !== new Date().getMonth()) {
      await user.click(screen.getByRole('button', { name: '下一月' }))
    }
    await user.click(screen.getByRole('button', { name: String(t3.getDate()) }))
    await user.click(within(editRow).getByRole('button', { name: '保存' }))

    await waitFor(() => {
      const stored = useGoals.getState().goals.find((x) => x.title === '改名并延期的目标')
      expect(stored?.due).toBe(todayLocal(new Date(Date.now() + 3 * 86_400_000)))
    })
    // 徽章带具体日期
    expect(screen.getByText(/月\d+日 · 剩 3 天/)).toBeInTheDocument()
  })
})
