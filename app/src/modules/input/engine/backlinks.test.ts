import { describe, expect, it } from 'vitest'
import {
  backlinksOf, parseWikiLinks, renderWikiLinks, resolveWikiTarget, wikiTargetsOf,
} from './backlinks'
import type { Note } from '../../../types/models'

/** 双链/反链引擎单测（0.1.29 项 51）：解析/正向/反向/渲染/改名失配 */

function note(id: string, title: string, body: string, updatedAt = 1000): Note {
  return {
    id,
    title,
    body,
    tags: [],
    links: { itemIds: [], reviewIds: [], taskIds: [] },
    source: 'manual',
    createdAt: updatedAt,
    updatedAt,
    deletedAt: null,
    schemaVersion: 1,
  } as unknown as Note
}

describe('parseWikiLinks', () => {
  it('提取双链文字并按出现顺序去重', () => {
    expect(parseWikiLinks('见 [[会议纪要]] 与 [[周报]]，再提 [[会议纪要]]')).toEqual(['会议纪要', '周报'])
  })
  it('未闭合标记与空标记忽略', () => {
    // 无闭合：整段忽略
    expect(parseWikiLinks('只有 [[未闭合 标记')).toEqual([])
    // 空标记忽略
    expect(parseWikiLinks('[[]]')).toEqual([])
  })
  it('标记内首尾空格裁剪', () => {
    expect(parseWikiLinks('[[  会议  ]]')).toEqual(['会议'])
  })
})

describe('resolveWikiTarget', () => {
  const pool = [note('a', '会议纪要', 'x'), note('b', '周报', 'y', 2000), note('c', '周报', 'z', 3000)]
  it('标题精确匹配', () => {
    expect(resolveWikiTarget('会议纪要', pool)?.id).toBe('a')
  })
  it('同名多条取更新时间最新', () => {
    expect(resolveWikiTarget('周报', pool)?.id).toBe('c')
  })
  it('无命中返回 null', () => {
    expect(resolveWikiTarget('不存在', pool)).toBeNull()
  })
})

describe('wikiTargetsOf', () => {
  it('正向双链解析出目标且排除自身', () => {
    const self = note('self', '本周计划', '先看 [[会议纪要]] 再写 [[本周计划]]')
    const pool = [note('a', '会议纪要', ''), self]
    const targets = wikiTargetsOf(self, pool)
    expect(targets).toHaveLength(1)
    expect(targets[0].id).toBe('a')
  })
})

describe('backlinksOf', () => {
  it('反向查出引用了本条标题的速记', () => {
    const target = note('t', '会议纪要', '原始内容')
    const ref = note('r', '随手记', '结论见 [[会议纪要]]')
    const other = note('o', '无关', '没有引用')
    const backs = backlinksOf(target, [target, ref, other])
    expect(backs).toHaveLength(1)
    expect(backs[0].id).toBe('r')
  })
  it('目标改名后旧引用失配（诚实边界：不再出现在反链里）', () => {
    const renamed = note('t', '会议纪要V2', '内容')
    const ref = note('r', '随手记', '见 [[会议纪要]]')
    expect(backlinksOf(renamed, [renamed, ref])).toHaveLength(0)
  })
  it('无标题的目标不参与反链', () => {
    const untitled = note('u', '', '正文')
    expect(backlinksOf(untitled, [untitled, note('r', '随手记', '见 [[]]')])).toHaveLength(0)
  })
})

describe('renderWikiLinks', () => {
  const pool = [note('a', '会议纪要', '')]
  it('已匹配标题渲染为跳转链接', () => {
    expect(renderWikiLinks('见 [[会议纪要]]', pool)).toContain('(#/input/notes/a)')
    expect(renderWikiLinks('见 [[会议纪要]]', pool)).toContain('会议纪要')
  })
  it('未匹配文字渲染为创建占位链接', () => {
    const out = renderWikiLinks('见 [[新主题]]', pool)
    expect(out).toContain('/input/notes/new?title=')
    expect(out).toContain(encodeURIComponent('新主题'))
  })
})
