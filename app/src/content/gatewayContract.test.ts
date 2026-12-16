import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * 网关库接口跨层契约（2.6）：Rust 网关路由 ↔ MCP 薄壳调用 ↔ 设置页文案——
 * 三层引用的端点路径必须一致（/api/v1/library/notes 与 /api/v1/library/tasks）。
 * 任一层漂移，CI 即红。
 */

const REPO = join(__dirname, '..', '..', '..') // content → src → app → 仓库根

const GATEWAY_RS = join(REPO, 'app', 'src-tauri', 'src', 'gateway.rs')
const MCP_MJS = join(REPO, 'tools', 'pwork-mcp.mjs')
const ACCESS_DOC_TS = join(REPO, 'app', 'src', 'content', 'accessDoc.ts')

describe('网关库接口跨层契约（/api/v1/library/*）', () => {
  const read = (p: string) => readFileSync(p, 'utf8')

  it('Rust 网关挂载 v1 路由（notes、tasks、items）', () => {
    const rs = read(GATEWAY_RS)
    expect(rs).toContain('/api/v1/library/')
    expect(rs).toContain('"/api/v1/library/notes"')
    expect(rs).toContain('"/api/v1/library/items"')
    expect(rs).not.toContain('"/api/library/notes"') // 旧无版本路径不得回潮
  })

  it('MCP 薄壳调用 v1 端点', () => {
    const mjs = read(MCP_MJS)
    expect(mjs).toContain("'/api/v1/library/notes'")
    expect(mjs).toContain("'/api/v1/library/tasks'")
    expect(mjs).toContain("'/api/v1/library/items'")
    expect(mjs).toContain("'pwork_clip_page'") // 0.1.29 项⑤ 网页剪藏工具
    expect(mjs).not.toContain("'/api/library/")
  })

  it('设置页一键复制的接入说明与网关路径一致（0.1.29：文档改「发给 AI 助手」形态，不再铺开在界面）', () => {
    const doc = read(ACCESS_DOC_TS)
    expect(doc).toContain('/api/v1/library/notes')
    expect(doc).toContain('/api/v1/library/tasks')
    expect(doc).toContain('/api/v1/library/items')
    expect(doc).not.toContain('/api/library/notes')
  })
})
