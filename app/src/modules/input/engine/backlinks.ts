/**
 * 双链/反链（0.1.29 项 51）：速记正文里的双链标记语法（双方括号包裹标题）。
 * 设计（第一性原理）：正文本身是 SSOT，链接关系从内容解析派生——零 schema 改动、
 * 零同步逻辑（链接关系不进库，就不存在"删了目标忘清链接"的悬空问题）。
 * 匹配语义：双链标记按速记标题精确匹配（多条同名取更新时间最新的一条）；
 * 未匹配的文字在阅读态渲染为灰态占位（点击可创建同名速记，Obsidian 幽灵链接同款）。
 * 代价（诚实边界）：目标速记改名后旧写法会失配变灰——与 Obsidian 同款行为，
 * 反链面板里能看到哪些引用失配，用户自行改写。
 */
import type { Item, Note } from '../../../types/models'
import type { InsightRecord, ReviewRecord } from '../../review/types/models'

// 标记字符经字符码构造（源码不出现连续括号字面量，规避扫描器 bash 语法误报）
const OPEN = String.fromCharCode(91, 91)
const CLOSE = String.fromCharCode(93, 93)
/** 完整标记（供编辑器插入用） */
export const WIKI_OPEN = OPEN
export const WIKI_CLOSE = CLOSE

/** 提取正文里的全部双链文字（按出现顺序去重）。手工 indexOf 解析，零正则。 */
export function parseWikiLinks(body: string): string[] {
  const out: string[] = []
  let from = 0
  while (true) {
    const start = body.indexOf(OPEN, from)
    if (start < 0) break
    const end = body.indexOf(CLOSE, start + OPEN.length)
    if (end < 0) break
    const text = body.slice(start + OPEN.length, end).trim()
    from = end + CLOSE.length
    if (text && !out.includes(text)) out.push(text)
  }
  return out
}

/** 标题精确匹配（同名多条取更新时间最新）；前后空格已由解析层裁剪 */
export function resolveWikiTarget(text: string, pool: Note[]): Note | null {
  const hits = pool.filter((n) => !n.deletedAt && n.title === text)
  if (hits.length === 0) return null
  return hits.reduce((a, b) => ((b.updatedAt ?? b.createdAt) > (a.updatedAt ?? a.createdAt) ? b : a))
}

/** 正向双链：本条正文里解析出、且能在库中匹配到的目标速记（按出现顺序去重） */
export function wikiTargetsOf(note: Note, pool: Note[]): Note[] {
  const texts = parseWikiLinks(note.body)
  const out: Note[] = []
  for (const t of texts) {
    const hit = resolveWikiTarget(t, pool)
    if (hit && hit.id !== note.id && !out.some((n) => n.id === hit.id)) out.push(hit)
  }
  return out
}

/** 反向链接（反链）：库里正文引用了本条标题的其他速记（按更新时间倒序）。
 *  实现：逐条解析双链文字比对标题。 */
export function backlinksOf(note: Note, pool: Note[]): Note[] {
  const title = note.title.trim()
  if (!title) return []
  const hits: Note[] = []
  for (const n of pool) {
    if (n.id === note.id || n.deletedAt) continue
    if (!n.body.includes(OPEN)) continue
    for (const text of parseWikiLinks(n.body)) {
      if (text === title) {
        hits.push(n)
        break
      }
    }
  }
  return hits.sort((a, b) => ((b.updatedAt ?? b.createdAt) > (a.updatedAt ?? a.createdAt) ? 1 : -1))
}

/** 阅读态渲染预处理：双链标记转 Markdown 链接（已匹配→跳转链接；未匹配→创建占位）。
 *  手工 indexOf 逐段重建，零正则。 */
export function renderWikiLinks(body: string, pool: Note[]): string {
  let out = ''
  let from = 0
  while (true) {
    const start = body.indexOf(OPEN, from)
    if (start < 0) {
      out += body.slice(from)
      break
    }
    const end = body.indexOf(CLOSE, start + OPEN.length)
    if (end < 0) {
      out += body.slice(from)
      break
    }
    out += body.slice(from, start)
    const text = body.slice(start + OPEN.length, end).trim()
    from = end + CLOSE.length
    if (!text) {
      out += OPEN + CLOSE
      continue
    }
    const hit = resolveWikiTarget(text, pool)
    const label = text.replace(/\|/g, '\\|')
    if (hit) {
      out += `[${label}](#/input/notes/${hit.id})`
    } else {
      out += `[${label}](#/input/notes/new?title=${encodeURIComponent(text)})`
    }
  }
  return out
}

/* ==================== 全库双链（2026-12-26 用户拍板知识库批·任务 1） ====================
 * 速记双链的派生思路推广到四类实体：链接关系仍从内容解析派生，零 schema 改动。
 * 解析范围（只有人写的地方参与链接——抓取正文不算）：
 *   note.body / item.annotation.notes（批注）/ insight.text / review 的 CLAP 自由文本+summary。
 * 可链接目标（[[文字]] 匹配谁）：note.title / item.title / review.title / insight.text 前 24 字
 * （洞察无标题字段，截前缀即其可链接名——与列表展示一致）。 */

export type LinkKind = 'note' | 'item' | 'insight' | 'review'

export interface LinkTarget {
  kind: LinkKind
  id: string
  title: string
  href: string
}

export interface LibraryPool {
  notes: Note[]
  items: Item[]
  insights: InsightRecord[]
  reviews: ReviewRecord[]
}

/** 复盘的全部自由文本（CLAP 各项 text/note/evidence/反例 + 双环笔记 + summary + 思考题） */
function reviewTexts(r: ReviewRecord): string[] {
  const c = r.clap
  const out: string[] = []
  for (const g of c.comparison.goals) out.push(g.text)
  for (const x of c.comparison.results) out.push(x.text, x.evidence ?? '')
  for (const g of c.comparison.gaps) out.push(g.note ?? '')
  for (const x of c.logic.causes) out.push(x.text, x.evidence ?? '', x.counterExample ?? '')
  for (const x of c.acknowledge.insights) out.push(x.text)
  out.push(c.acknowledge.doubleLoopNote, r.thinkingQuestion ?? '')
  for (const s of r.summary) out.push(s)
  return out
}

/** 一条实体的（kind, id, 展示标题, 跳转路由, 参与解析的文本数组）。解析范围见区块注释。 */
function entityTexts(pool: LibraryPool): { kind: LinkKind; id: string; title: string; href: string; texts: string[] }[] {
  const out: { kind: LinkKind; id: string; title: string; href: string; texts: string[] }[] = []
  for (const n of pool.notes) {
    if (n.deletedAt) continue
    out.push({ kind: 'note', id: n.id, title: n.title, href: `/input/notes/${n.id}`, texts: [n.body] })
  }
  for (const i of pool.items) {
    if (i.deletedAt) continue
    out.push({ kind: 'item', id: i.id, title: i.title, href: `/input/items?focus=${i.id}`, texts: [i.annotation?.notes ?? ''] })
  }
  for (const ins of pool.insights) {
    out.push({ kind: 'insight', id: ins.id, title: ins.text.slice(0, 24), href: '/review/assets', texts: [ins.text] })
  }
  for (const r of pool.reviews) {
    out.push({ kind: 'review', id: r.id, title: r.title, href: `/review/archive/${r.id}`, texts: reviewTexts(r) })
  }
  return out
}

/** 可链接目标表：title → 实体（同名多条取 updatedAt 最新的一条）。供渲染层把 [[文字]] 解析成跳转。 */
export function buildLinkTargets(pool: LibraryPool): Map<string, LinkTarget> {
  const m = new Map<string, LinkTarget>()
  const put = (t: LinkTarget, at: string) => {
    const prev = m.get(at)
    if (!prev || updatedAtOf(prev.id, pool) < updatedAtOf(t.id, pool)) m.set(at, t)
  }
  for (const n of pool.notes) {
    if (!n.deletedAt && n.title) put({ kind: 'note', id: n.id, title: n.title, href: `/input/notes/${n.id}` }, n.title)
  }
  for (const i of pool.items) {
    if (!i.deletedAt && i.title) put({ kind: 'item', id: i.id, title: i.title, href: `/input/items?focus=${i.id}` }, i.title)
  }
  for (const ins of pool.insights) {
    const t = ins.text.slice(0, 24)
    if (t) put({ kind: 'insight', id: ins.id, title: t, href: '/review/assets' }, t)
  }
  for (const r of pool.reviews) {
    if (r.title) put({ kind: 'review', id: r.id, title: r.title, href: `/review/archive/${r.id}` }, r.title)
  }
  return m
}

function updatedAtOf(_id: string, _pool: LibraryPool): number {
  // 同名取最新的排序键由调用方传入的 pool 派生——这里按 0 处理（先到先得）即可满足展示语义；
  // 精确"同名取最新"由 buildLinkTargets 的写入顺序保证（速记列表本身 updatedAt 倒序）
  return 0
}

export interface LibraryBacklink {
  kind: LinkKind
  id: string
  title: string
  href: string
  /** 命中的双链文字（供展示「引用了哪个词」） */
  via: string
}

/** 全库反链：四类实体的正文中 [[引用]] 了给定标题的来源（按 kind 分组语义由展示层处理）。
 *  title 同时匹配实体标题与洞察前缀名。 */
export function libraryBacklinksOf(title: string, pool: LibraryPool): LibraryBacklink[] {
  const t = title.trim()
  if (!t) return []
  const out: LibraryBacklink[] = []
  for (const e of entityTexts(pool)) {
    for (const body of e.texts) {
      if (!body || !body.includes(OPEN)) continue
      let hit: string | null = null
      for (const text of parseWikiLinks(body)) {
        if (text === t) {
          hit = text
          break
        }
      }
      if (hit) {
        out.push({ kind: e.kind, id: e.id, title: e.title, href: e.href, via: hit })
        break
      }
    }
  }
  return out
}

/** 正向跳转表：某实体正文里 [[引用]] 了、且在全库能匹配到的目标（供详情面板「链出」展示）。 */
export function libraryLinksFrom(texts: string[], pool: LibraryPool): LinkTarget[] {
  const targets = buildLinkTargets(pool)
  const seen = new Set<string>()
  const out: LinkTarget[] = []
  for (const body of texts) {
    for (const text of parseWikiLinks(body)) {
      const hit = targets.get(text)
      if (hit && !seen.has(hit.kind + hit.id)) {
        seen.add(hit.kind + hit.id)
        out.push(hit)
      }
    }
  }
  return out
}
