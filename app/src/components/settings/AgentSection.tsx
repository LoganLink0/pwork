import { useEffect, useState } from 'react'
import { agentTier, setAgentTier, type AgentTier } from '../../engine/agentTools'
import { listAgentOps, clearAgentOps, type AgentOp } from '../../engine/agentOps'
import { confirmDialog } from '../../engine/confirm'
import { toast } from '../../engine/toast'

/**
 * AI 代理设置区（0.1.29 项⑥）：权限三档（默认「每次都问」）+ 操作留痕清单。
 * 档位语义（拍板 2026-12-15）：仅可查看=AI 只能检索与阅读；每次都问=写操作每笔弹窗；
 * 完全权限=只增类自动执行，删除类仍弹窗。清空留痕显红确认。
 */

const TIER_OPTIONS: { id: AgentTier; label: string; desc: string }[] = [
  { id: 'view', label: '仅可查看', desc: 'AI 只能检索与阅读，不能改任何数据' },
  { id: 'ask', label: '每次都问', desc: 'AI 每次新增速记/待办前都先弹窗征求确认' },
  { id: 'full', label: '完全权限', desc: '只增类操作直接执行，删除类仍逐一弹窗' },
]

const OUTCOME_LABEL: Record<AgentOp['outcome'], string> = {
  ok: '执行',
  error: '失败',
  blocked: '档位拦截',
  cancelled: '已取消',
}

export function AgentSection({ active }: { active: boolean }) {
  const [tier, setTier] = useState<AgentTier>('ask')
  const [ops, setOps] = useState<AgentOp[]>([])
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (!active) return
    setTier(agentTier())
  }, [active])

  useEffect(() => {
    if (!active || !open) return
    void listAgentOps(50).then(setOps)
  }, [active, open])

  const pick = (t: AgentTier) => {
    setTier(t)
    setAgentTier(t)
  }

  const clear = async () => {
    const ok = await confirmDialog({ title: '清空 AI 操作留痕？', body: `${ops.length > 0 ? `现存 ${ops.length} 条记录，` : ''}清空后不可恢复。`, danger: true })
    if (!ok) return
    await clearAgentOps()
    setOps([])
    toast('ok', 'AI 操作留痕已清空')
  }

  return (
    <div className="help-cell" id="sec-ai-agent">
      <p className="help-cell-title">问小 P 代理权限</p>
      <div className="set-row">
        <label>权限档位</label>
        <div className="radio">
          {TIER_OPTIONS.map((t) => (
            <button key={t.id} type="button" className={tier === t.id ? 'on' : ''} onClick={() => pick(t.id)}>
              {t.label}
            </button>
          ))}
        </div>
        <span className="val val-block">{TIER_OPTIONS.find((t) => t.id === tier)?.desc}；AI 执行过的操作都记在下方留痕里</span>
      </div>
      <div className="set-row">
        <label>操作留痕</label>
        <button type="button" className="btn-ghost" onClick={() => setOpen((v) => !v)}>
          {open ? '收起' : '查看最近记录'}
        </button>
        <span className="val">{open ? `最近 ${ops.length} 条（上限 500 条自动淘汰最旧）` : 'AI 执行过的每一步都有记录，随时可查'}</span>
      </div>
      {open && (
        <div className="set-row">
          <label />
          <div style={{ flex: 1, minWidth: 0 }}>
            {ops.length === 0 ? (
              <span className="val" style={{ fontSize: 'var(--fs-xs)', color: 'var(--ink-faint)' }}>还没有记录——问小 P 执行过操作后会出现在这里</span>
            ) : (
              <div style={{ maxHeight: 220, overflowY: 'auto', fontSize: 'var(--fs-xs)', lineHeight: 1.8 }}>
                {ops.map((o) => (
                  <div key={o.id}>
                    <span style={{ color: 'var(--ink-faint)' }}>{o.at.slice(5, 16).replace('T', ' ')}</span>
                    {'  '}{o.summary || o.tool}
                    <span style={{ color: o.outcome === 'ok' ? 'var(--ok)' : o.outcome === 'error' ? 'var(--danger)' : 'var(--ink-faint)' }}>（{OUTCOME_LABEL[o.outcome]}）</span>
                  </div>
                ))}
              </div>
            )}
            {ops.length > 0 && (
              <div style={{ paddingTop: 'var(--sp-2)' }}>
                <button type="button" className="btn-ghost" style={{ color: 'var(--danger)' }} onClick={() => void clear()}>
                  清空留痕
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
