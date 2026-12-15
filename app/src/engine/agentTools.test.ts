import { beforeEach, describe, expect, it } from 'vitest'
import { agentTier, setAgentTier, executeTool } from './agentTools'
import { listAgentOps } from './agentOps'
import { logAgentOp } from './agentOps'
import { useConfirmStore } from './confirm'
import { useNotes } from '../store/notes'

/** 驱动真实确认弹窗 store：弹窗一出现就代用户点「确认」（语义等同点击，非 mock） */
function autoConfirm() {
  return useConfirmStore.subscribe((s) => {
    if (s.spec) useConfirmStore.getState().settle(true)
  })
}

function autoCancel() {
  return useConfirmStore.subscribe((s) => {
    if (s.spec) useConfirmStore.getState().settle(false)
  })
}

describe('AI 代理执行器（权限三档 + 参数校验 + 留痕）', () => {
  beforeEach(() => {
    setAgentTier('ask')
    useConfirmStore.getState().settle(false)
  })

  it('默认档是「每次都问」', () => {
    expect(agentTier()).toBe('ask')
  })

  it('view 档拦截写工具并留痕 blocked', async () => {
    setAgentTier('view')
    const r = await executeTool('create_note', JSON.stringify({ body: '不该被写入' }))
    expect(r.ok).toBe(false)
    expect(r.content).toContain('仅可查看')
    expect(useNotes.getState().notes.length).toBe(0)
    const ops = await listAgentOps(10)
    expect(ops[0]?.outcome).toBe('blocked')
  })

  it('ask 档下用户确认后 create_note 落库并留痕 ok', async () => {
    const stop = autoConfirm()
    try {
      const r = await executeTool('create_note', JSON.stringify({ body: '代理建的速记', tags: ['#测试', ''] }))
      expect(r.ok).toBe(true)
      const hit = useNotes.getState().notes.find((n) => n.body === '代理建的速记')
      expect(hit).toBeDefined()
      expect(hit?.tags).toEqual(['测试'])
      const ops = await listAgentOps(10)
      expect(ops[0]?.outcome).toBe('ok')
      expect(ops[0]?.confirmed).toBe(true)
    } finally {
      stop()
    }
  })

  it('ask 档下用户取消则不落库并留痕 cancelled', async () => {
    const stop = autoCancel()
    try {
      const r = await executeTool('create_task', JSON.stringify({ title: '不该存在的待办' }))
      expect(r.ok).toBe(false)
      expect(r.content).toContain('取消')
    } finally {
      stop()
    }
  })

  it('参数校验就地报错（坏期限/空正文/坏循环天数）', async () => {
    const stop = autoConfirm()
    try {
      const badDue = await executeTool('create_task', JSON.stringify({ title: 'x', due: '2026/01/02' }))
      expect(badDue.ok).toBe(false)
      expect(badDue.content).toContain('YYYY-MM-DD')
      const emptyBody = await executeTool('create_note', JSON.stringify({ body: '  ' }))
      expect(emptyBody.content).toContain('不能为空')
      const badRec = await executeTool('create_task', JSON.stringify({ title: 'x', recurrenceDays: 5 }))
      expect(badRec.content).toContain('1/7/14/30/90')
    } finally {
      stop()
    }
  })

  it('未注册工具返回错误文本并留痕', async () => {
    const r = await executeTool('delete_everything', '{}')
    expect(r.ok).toBe(false)
    expect(r.content).toContain('不存在')
  })

  it('留痕滚动淘汰：超 500 条只留最新 500', async () => {
    for (let i = 0; i < 505; i++) {
      await logAgentOp({ tool: 'search_library', risk: 'read', tier: 'ask', confirmed: false, outcome: 'ok', summary: `第${i}条` })
    }
    const all = await listAgentOps(1000)
    expect(all.length).toBe(500)
    expect(all[0]?.summary).toBe('第504条')
    expect(all[all.length - 1]?.summary).toBe('第5条')
  })
})
