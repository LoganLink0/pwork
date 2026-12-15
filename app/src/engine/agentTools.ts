import { db } from '../db/schema'
import { searchMulti } from './searchAll'
import { confirmDialog } from './confirm'
import { readPref, writePref } from './prefsFile'
import { useNotes } from '../store/notes'
import { useTasks } from '../store/tasks'
import { logAgentOp } from './agentOps'
import type { ToolSpec } from '../modules/review/engine/llm'

/**
 * AI 代理工具层（0.1.29 项⑥，拍板 2026-12-15：最小集=只读+低风险写；默认档「每次都问」）。
 * 三层结构：注册表（名称/schema/风险级）→ 执行器（档位门+确认弹窗+留痕）→ 既有 store 函数
 * （零新写入通路）。风险分级判定规则见 docs/design/10 §3.1。
 */

export type AgentTier = 'view' | 'ask' | 'full'

const TIER_KEY = 'pwork-agent-tier'

export function agentTier(): AgentTier {
  try {
    // 回落链：prefs.json 缓存（缺省 undefined 才落空）→ localStorage → 默认 ask。
    // 缓存未命中必须回落 localStorage（浏览器版不落 prefs.json），不能被默认值挡住
    const v = readPref<string | undefined>(TIER_KEY, undefined) ?? localStorage.getItem(TIER_KEY) ?? 'ask'
    return v === 'view' || v === 'full' ? v : 'ask'
  } catch {
    return 'ask'
  }
}

export function setAgentTier(t: AgentTier): void {
  try {
    writePref(TIER_KEY, t)
    localStorage.setItem(TIER_KEY, t)
  } catch {
    // 写不进偏好时仅本次会话生效
  }
}

type Risk = 'read' | 'low' | 'medium' | 'danger'

interface ToolDef {
  spec: ToolSpec
  risk: Risk
  label: string
  run: (args: Record<string, unknown>) => Promise<string>
  preview: (args: Record<string, unknown>) => string
}

/** 字符串参数取值（缺省/类型不符=空串） */
const s = (args: Record<string, unknown>, key: string): string => {
  const v = args[key]
  return typeof v === 'string' ? v.trim() : ''
}

function clip(text: string, cap: number): string {
  return text.length > cap ? `${text.slice(0, cap)}…` : text
}

/** 参数校验就地报错（人话），模型拿到错误文本后自行修正参数重试 */
function requireNonEmpty(args: Record<string, unknown>, key: string, what: string): string {
  const v = s(args, key)
  if (!v) throw new Error(`${key} 不能为空（${what}）`)
  return v
}

const DUE_RE = /^\d{4}-\d{2}-\d{2}$/
const RECURRENCE = new Set([1, 7, 14, 30, 90])

const TOOLS: ToolDef[] = [
  {
    label: '全库检索',
    risk: 'read',
    spec: {
      type: 'function',
      function: {
        name: 'search_library',
        description: '全库检索：按关键词查速记/条目/任务/复盘/洞察，返回命中清单（标题与 id）。需要看某条全文时再用 read_* 工具。',
        parameters: { type: 'object', properties: { query: { type: 'string', description: '关键词（支持多词）' } }, required: ['query'] },
      },
    },
    preview: (a) => `检索「${s(a, 'query')}」`,
    run: async (a) => {
      const query = requireNonEmpty(a, 'query', '要搜的关键词')
      const hits = await searchMulti(query)
      const list = hits.filter((h) => h.kind !== 'term').slice(0, 8).map((h) => `${h.kind} ${h.id} ${h.title}`)
      return list.length > 0 ? `命中 ${hits.length} 条（最多列 8 条）：\n${list.join('\n')}` : '没有命中——可以换关键词再试。'
    },
  },
  {
    label: '读速记',
    risk: 'read',
    spec: {
      type: 'function',
      function: {
        name: 'read_note',
        description: '读一条速记的标题与正文（正文最多 1200 字）。',
        parameters: { type: 'object', properties: { id: { type: 'string', description: '速记 id（来自 search_library）' } }, required: ['id'] },
      },
    },
    preview: (a) => `读速记 ${s(a, 'id')}`,
    run: async (a) => {
      const id = requireNonEmpty(a, 'id', '来自检索结果')
      const n = await db.notes.get(id)
      if (!n) return `没有找到这条速记（${id}）——可能已被删除。`
      return `${n.title ? `标题：${n.title}\n` : ''}${clip(n.body, 1200)}`
    },
  },
  {
    label: '读任务',
    risk: 'read',
    spec: {
      type: 'function',
      function: {
        name: 'read_task',
        description: '读一条任务的标题、期限与执行意图。',
        parameters: { type: 'object', properties: { id: { type: 'string', description: '任务 id（来自 search_library）' } }, required: ['id'] },
      },
    },
    preview: (a) => `读任务 ${s(a, 'id')}`,
    run: async (a) => {
      const id = requireNonEmpty(a, 'id', '来自检索结果')
      const t = await db.tasks.get(id)
      if (!t) return `没有找到这条任务（${id}）——可能已被删除。`
      return `${t.title}${t.due ? `（期限 ${t.due}）` : ''}${t.ifThen ? ` 执行意图：${t.ifThen}` : ''}`
    },
  },
  {
    label: '读条目',
    risk: 'read',
    spec: {
      type: 'function',
      function: {
        name: 'read_item',
        description: '读一条库内条目的标题、摘要与我的批注。',
        parameters: { type: 'object', properties: { id: { type: 'string', description: '条目 id（来自 search_library）' } }, required: ['id'] },
      },
    },
    preview: (a) => `读条目 ${s(a, 'id')}`,
    run: async (a) => {
      const id = requireNonEmpty(a, 'id', '来自检索结果')
      const i = await db.items.get(id)
      if (!i) return `没有找到这条条目（${id}）——可能已被删除。`
      return `${i.title}\n${i.summary ?? ''}${i.annotation?.notes ? `\n我的批注：${i.annotation.notes}` : ''}`
    },
  },
  {
    label: '未打标签速记清单（批量归类建议的原料）',
    risk: 'read',
    spec: {
      type: 'function',
      function: {
        name: 'suggest_note_tags',
        description: '取最近没有标签的速记（最多 15 条，每条正文 300 字）。你阅读后给出每条的标签建议清单，用户确认后自己应用——你没有直接写标签的工具。',
        parameters: { type: 'object', properties: {}, required: [] },
      },
    },
    preview: () => '取未打标签的速记',
    run: async () => {
      // 存储委托的 TableStore 无 reverse/limit（跨后端接口面窄）：全量取回按 updatedAt
      // 倒序取最近 60 条再筛（个人量级速记全表读可接受，与 reload() 同款）
      const all = await db.notes.toArray()
      const recent = [...all].reverse().slice(0, 60)
      const untagged = recent.filter((n) => !n.deletedAt && (!n.tags || n.tags.length === 0)).slice(0, 15)
      if (untagged.length === 0) return '最近的速记都有标签，没有需要归类的。'
      return untagged.map((n) => `${n.id} ${n.title || '(无标题)'}\n${clip(n.body, 300)}`).join('\n\n')
    },
  },
  {
    label: '新增速记',
    risk: 'low',
    spec: {
      type: 'function',
      function: {
        name: 'create_note',
        description: '新增一条速记（只增不改）。body 必填（最多 2 万字符）；title 缺省取正文首行；tags 可选。',
        parameters: {
          type: 'object',
          properties: {
            body: { type: 'string', description: '速记正文' },
            title: { type: 'string', description: '标题（可选）' },
            tags: { type: 'array', items: { type: 'string' }, description: '标签（可选）' },
          },
          required: ['body'],
        },
      },
    },
    preview: (a) => `新增速记：${clip(s(a, 'body'), 80)}`,
    run: async (a) => {
      const body = requireNonEmpty(a, 'body', '速记要有正文')
      if (body.length > 20_000) throw new Error('body 超过 2 万字符上限')
      const title = s(a, 'title').slice(0, 60)
      const tags = Array.isArray(a.tags) ? a.tags.map(String).map((t) => t.trim().replace(/^#/, '')).filter(Boolean).slice(0, 10) : []
      await useNotes.getState().create({ body, title: title || undefined, tags, source: 'manual' })
      return `已新增速记「${title || clip(body, 30)}」`
    },
  },
  {
    label: '创建待办',
    risk: 'low',
    spec: {
      type: 'function',
      function: {
        name: 'create_task',
        description: '创建一条待办（只增不改）。title 必填（最多 120 字）；due 为 YYYY-MM-DD（可选）；recurrenceDays 为循环间隔（可选：1/7/14/30/90）。',
        parameters: {
          type: 'object',
          properties: {
            title: { type: 'string', description: '待办标题' },
            due: { type: 'string', description: '期限 YYYY-MM-DD（可选）' },
            recurrenceDays: { type: 'number', description: '循环间隔天数（可选：1/7/14/30/90）' },
          },
          required: ['title'],
        },
      },
    },
    preview: (a) => {
      const due = s(a, 'due')
      return `创建待办「${clip(s(a, 'title'), 60)}」${due ? `，期限 ${due}` : ''}`
    },
    run: async (a) => {
      const title = requireNonEmpty(a, 'title', '待办要有标题')
      if (title.length > 120) throw new Error('title 超过 120 字上限')
      const due = s(a, 'due')
      if (due && !DUE_RE.test(due)) throw new Error('due 必须是 YYYY-MM-DD 格式')
      const rec = a.recurrenceDays
      if (rec != null && (typeof rec !== 'number' || !RECURRENCE.has(rec))) throw new Error('recurrenceDays 只接受 1/7/14/30/90')
      await useTasks.getState().create({
        title,
        due: due || undefined,
        recurrenceDays: typeof rec === 'number' ? (rec as 1 | 7 | 14 | 30 | 90) : undefined,
        origin: { kind: 'manual', refId: null },
      })
      return `已创建待办「${clip(title, 30)}」`
    },
  },
]

/** 模型可见的工具声明清单（最小集=只读+低风险写，拍板 2026-12-15） */
export const AGENT_TOOL_SPECS: ToolSpec[] = TOOLS.map((t) => t.spec)

const BY_NAME = new Map(TOOLS.map((t) => [t.spec.function.name, t]))

export interface ToolExecResult {
  ok: boolean
  /** 回给模型的结果/错误文本（≤1500 字） */
  content: string
  /** 给 UI 的执行摘要（成功时），失败/拦截为空 */
  summary: string
}

/**
 * 执行单个工具调用：档位门 → 确认弹窗（写工具）→ 既有函数 → 留痕。
 * 每一步都落 ai_ops（ok/error/blocked/cancelled），失败以文本回模型而非抛出——
 * 循环要保持连续，模型看到错误可修正参数重试。
 */
export async function executeTool(name: string, rawArgs: string): Promise<ToolExecResult> {
  const tool = BY_NAME.get(name)
  const tier = agentTier()
  if (!tool) {
    await logAgentOp({ tool: name, risk: 'read', tier, confirmed: false, outcome: 'error', summary: '未注册的工具' })
    return { ok: false, content: `工具 ${name} 不存在——可用工具见声明清单。`, summary: '' }
  }
  let args: Record<string, unknown> = {}
  try {
    args = rawArgs.trim() ? (JSON.parse(rawArgs) as Record<string, unknown>) : {}
  } catch {
    await logAgentOp({ tool: name, risk: tool.risk, tier, confirmed: false, outcome: 'error', summary: '参数不是合法 JSON' })
    return { ok: false, content: '参数不是合法 JSON——请修正后重试。', summary: '' }
  }

  if (tool.risk !== 'read') {
    if (tier === 'view') {
      await logAgentOp({ tool: name, risk: tool.risk, tier, confirmed: false, outcome: 'blocked', summary: `档位拦截：${tool.preview(args)}` })
      return { ok: false, content: '当前权限档位是「仅可查看」，写操作被拒绝——告诉用户到 设置 → AI设置 放开档位后才能执行。', summary: '' }
    }
    if (tier === 'ask' || tool.risk === 'medium' || tool.risk === 'danger') {
      const ok = await confirmDialog({
        title: `AI 请求${tool.risk === 'danger' ? '（危险操作）' : ''}：${tool.label}`,
        body: tool.preview(args),
        danger: tool.risk === 'danger',
      })
      if (!ok) {
        await logAgentOp({ tool: name, risk: tool.risk, tier, confirmed: false, outcome: 'cancelled', summary: `用户取消：${tool.preview(args)}` })
        return { ok: false, content: '用户取消了这次操作——不要重试，改用文字回答。', summary: '' }
      }
    }
  }

  try {
    const content = await tool.run(args)
    await logAgentOp({ tool: name, risk: tool.risk, tier, confirmed: tool.risk !== 'read' && tier === 'ask', outcome: 'ok', summary: tool.preview(args) })
    return { ok: true, content: clip(content, 1500), summary: tool.preview(args) }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    await logAgentOp({ tool: name, risk: tool.risk, tier, confirmed: tool.risk !== 'read' && tier === 'ask', outcome: 'error', summary: `${tool.preview(args)}：${msg}` })
    return { ok: false, content: `执行失败：${msg}——修正参数后可重试。`, summary: '' }
  }
}
