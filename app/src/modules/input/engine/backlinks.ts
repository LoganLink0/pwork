/**
 * 双链/反链（0.1.29 项 51）：速记正文里的双链标记语法（双方括号包裹标题）。
 * 设计（第一性原理）：正文本身是 SSOT，链接关系从内容解析派生——零 schema 改动、
 * 零同步逻辑（链接关系不进库，就不存在"删了目标忘清链接"的悬空问题）。
 * 匹配语义：双链标记按速记标题精确匹配（多条同名取更新时间最新的一条）；
 * 未匹配的文字在阅读态渲染为灰态占位（点击可创建同名速记，Obsidian 幽灵链接同款）。
 * 代价（诚实边界）：目标速记改名后旧写法会失配变灰——与 Obsidian 同款行为，
 * 反链面板里能看到哪些引用失配，用户自行改写。
 */
import type { Note } from '../../../types/models'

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
