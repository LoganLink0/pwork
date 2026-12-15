/**
 * AI 全库问答重启（0.4-4，2026-10-29）：10-23 回撤的根因是上下文只给检索标题
 * 导致答非所问——本次检索与上下文一起升到正文级（searchAll 正文级命中的同一套）。
 * 流程：检索命中 → 按命中取回完整正文 → 按字数预算装配上下文 → AI 作答并附来源。
 * 不可用时（未配 AI）调用方收到明确错误，检索不受影响。
 */
import { db } from '../db/schema'
import { searchMulti, type SearchHit } from './searchAll'
import { UNTRUSTED_DATA_RULE } from './promptSafety'
import { chatCompletion, chatCompletionMessages, type ChatMsg } from '../modules/review/engine/llm'
import { llmConfigFrom, loadCoachConfig } from '../modules/review/engine/coach'
import { loadLittlepTone, toneSystemLine } from './littlepTone'
import { AGENT_TOOL_SPECS, executeTool } from './agentTools'

export interface AskAiSource {
  kind: SearchHit['kind']
  title: string
  to: string
}

export interface AskAiResult {
  answer: string
  sources: AskAiSource[]
}

/** 单条正文预算与总预算（字符）：上下文过长会稀释答案并挤爆输出 */
const PER_ITEM_BUDGET = 600
export const ASK_TOTAL_BUDGET = 4000

/** 纯函数：正文数组 → 编号上下文块（单条截断 + 总预算约束；空文本跳过） */
export function pickBlocks(texts: string[], totalBudget: number = ASK_TOTAL_BUDGET, perItemBudget: number = PER_ITEM_BUDGET): string[] {
  const blocks: string[] = []
  let used = 0
  for (const raw of texts) {
    if (!raw) continue
    if (used >= totalBudget) break
    const clipped = raw.length > perItemBudget ? `${raw.slice(0, perItemBudget)}…` : raw
    const block = `[${blocks.length + 1}] ${clipped}`
    if (used + block.length > totalBudget) break
    blocks.push(block)
    used += block.length
  }
  return blocks
}

/** 按命中取回完整正文（速记全文 / 条目摘要+批注 / 洞察全文 / 复盘小结 / 任务执行意图） */
async function fullTextOf(hit: SearchHit): Promise<string> {
  switch (hit.kind) {
    case 'note': {
      const n = await db.notes.get(hit.id)
      return n ? `${n.title ? `标题：${n.title}\n` : ''}${n.body}` : ''
    }
    case 'item': {
      const i = await db.items.get(hit.id)
      if (!i) return ''
      return `${i.title}\n${i.summary ?? ''}${i.annotation?.notes ? `\n我的批注：${i.annotation.notes}` : ''}`
    }
    case 'insight': {
      const i = await db.insights.get(hit.id)
      return i?.text ?? ''
    }
    case 'review': {
      const r = await db.reviews.get(hit.id)
      return r ? `${r.title}\n${(r.summary ?? []).join('\n')}` : ''
    }
    case 'task': {
      const t = await db.tasks.get(hit.id)
      if (!t) return ''
      return `${t.title}${t.due ? `（期限 ${t.due}）` : ''}${t.ifThen ? ` 执行意图：${t.ifThen}` : ''}`
    }
    default:
      return ''
  }
}

/** 问答共用前置：配置检查 + 检索命中 + 正文装配（askLibrary 与 agentAsk 同源） */
async function prepareAsk(q: string): Promise<{ cfg: ReturnType<typeof llmConfigFrom>; sources: AskAiSource[]; blocks: string[] }> {
  const coach = loadCoachConfig()
  const cfg = llmConfigFrom(coach)
  if (coach.viaGateway !== true && !cfg.apiKey) throw new Error('还没有配置 AI——在 设置 → AI 或首访引导里配好 Key 即可使用')

  // 自然语言问句走多词检索（2026-11-08 修复：整句子串匹配对长问句永远零命中）
  const hits = await searchMulti(q)
  const sources: AskAiSource[] = hits
    .filter((h) => h.kind !== 'term')
    .map((h) => ({ kind: h.kind, title: h.title, to: h.to }))

  const texts: string[] = []
  for (const h of hits) texts.push(await fullTextOf(h))
  return { cfg, sources, blocks: pickBlocks(texts) }
}

function baseSystemLine(): string {
  return [
    '你是个人工作台的资料问答助手。只依据提供的资料回答问题，并标注引用编号（如 [1]）。',
    UNTRUSTED_DATA_RULE,
    '资料没有覆盖的部分就直说"资料里没有"，不要编造。回答用简体中文。',
    // 用户选的回答语气（第 12 批 backlog 37；缺省=简洁，即历史行为）
    toneSystemLine(loadLittlepTone()),
  ].join('\n')
}

/**
 * 全库问答：检索 → 装配 → 作答。AI 未配置/网关不可达时抛错（调用方展示人话提示）。
 * 引入 now 参数体内不读时钟的纪律不涉及（无时间逻辑）。
 */
export async function askLibrary(question: string): Promise<AskAiResult> {
  const q = question.trim()
  if (!q) throw new Error('先输入要问的内容')
  const { cfg, sources, blocks } = await prepareAsk(q)
  if (blocks.length === 0) {
    return { answer: '全库里没有找到与这个问题相关的内容（检索是正文级的，包括速记正文、条目摘要与批注、洞察全文）。可以把问题换个说法，或先往库里记一些相关内容。', sources: [] }
  }

  const user = `我的资料：\n\n${blocks.join('\n\n')}\n\n问题：${q}`
  const answer = await chatCompletion(cfg, baseSystemLine(), user, { purpose: 'library-ask', maxTokens: 1200, timeoutMs: 60000 })
  return { answer, sources }
}

/** 工具回合上限：个人问答场景 4 轮足够（检索→读全文→写→答），超过说明问题该拆小 */
const AGENT_MAX_ROUNDS = 4

export interface AgentAskResult extends AskAiResult {
  /** 本次执行过的写操作摘要（工具卡片展示用；只读检索不进这个清单） */
  actions: string[]
}

/**
 * 问小 P「从答到做」（0.1.29 项⑥）：在问答装配之上加工具回合——模型可检索、读全文、
 * 造速记/待办；写工具经档位门+确认弹窗+留痕（executeTool 内）。最终仍以文字回答收尾。
 */
export async function agentAsk(question: string): Promise<AgentAskResult> {
  const q = question.trim()
  if (!q) throw new Error('先输入要问的内容')
  const { cfg, sources, blocks } = await prepareAsk(q)

  const system = [
    baseSystemLine(),
    '你可以使用声明的工具。需要查资料时先 search_library 再按需 read_*；需要记录或建待办时用写工具（写操作会先弹窗征求用户确认）。回答里用一句话说明你做了什么。',
  ].join('\n')
  const user = blocks.length > 0
    ? `我的资料（检索命中）：\n\n${blocks.join('\n\n')}\n\n问题：${q}`
    : `问题：${q}（检索没有命中，需要资料时先用工具查）`

  const messages: ChatMsg[] = [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ]
  const actions: string[] = []
  for (let round = 0; round < AGENT_MAX_ROUNDS; round++) {
    const r = await chatCompletionMessages(cfg, messages, {
      tools: AGENT_TOOL_SPECS,
      purpose: 'library-ask',
      maxTokens: 1200,
      timeoutMs: 60000,
    })
    if (r.finishReason === 'length') {
      throw new Error('AI 输出被输出上限截断（思考型模型的思考也占预算）——内容不完整已放弃，请重试')
    }
    if (r.toolCalls.length > 0) {
      messages.push({ role: 'assistant', content: r.content, tool_calls: r.toolCalls })
      for (const call of r.toolCalls) {
        const res = await executeTool(call.function.name, call.function.arguments)
        if (res.ok && res.summary) actions.push(res.summary)
        messages.push({ role: 'tool', tool_call_id: call.id, content: res.content })
      }
      continue
    }
    if (typeof r.content !== 'string' || r.content.trim() === '') {
      throw new Error('AI 响应为空（思考耗尽了输出预算？）——请重试，仍失败则减少一次要生成的内容量')
    }
    return { answer: r.content, sources, actions }
  }
  throw new Error(`工具回合超过 ${AGENT_MAX_ROUNDS} 轮上限——把问题拆小一点再问`)
}
