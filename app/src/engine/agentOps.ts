import Dexie, { type Table } from 'dexie'

/**
 * AI 代理操作留痕（0.1.29 项⑥）：代理每次执行工具都记一条——「AI 做过什么」随时可查。
 * 独立 IndexedDB 库（与剪贴板历史同款先例）：不进业务库委托、不进备份与导出，
 * 上限 500 条滚动淘汰（拍板 2026-12-15），清空入口在 设置 → AI 设置。
 */

export interface AgentOp {
  id?: number
  at: string
  tool: string
  risk: 'read' | 'low' | 'medium' | 'danger'
  tier: string
  /** 人工确认：读=false；写工具在「每次都问」档确认=true、取消=false；「完全权限」低风险=false */
  confirmed: boolean
  /** blocked=档位拦截，cancelled=用户取消，ok=执行成功，error=执行失败 */
  outcome: 'ok' | 'error' | 'blocked' | 'cancelled'
  summary: string
}

const MAX_OPS = 500

class AgentOpsDB extends Dexie {
  ops!: Table<AgentOp, number>

  constructor() {
    super('pwork-agent-ops')
    this.version(1).stores({ ops: '++id, at' })
  }
}

const pdb = new AgentOpsDB()

/** 记一条留痕（at 时间由本函数填）；超上限滚动淘汰最旧 */
export async function logAgentOp(op: Omit<AgentOp, 'id' | 'at'>): Promise<void> {
  await pdb.ops.add({ ...op, at: new Date().toISOString() })
  const count = await pdb.ops.count()
  if (count > MAX_OPS) {
    const excess = count - MAX_OPS
    const oldest = await pdb.ops.orderBy('id').limit(excess).primaryKeys()
    await pdb.ops.bulkDelete(oldest)
  }
}

export async function listAgentOps(limit = 50): Promise<AgentOp[]> {
  return pdb.ops.orderBy('id').reverse().limit(limit).toArray()
}

export async function clearAgentOps(): Promise<void> {
  await pdb.ops.clear()
}
