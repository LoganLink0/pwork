/**
 * 外部接入说明（0.1.29 统一批）：一键复制成整份 Markdown 发给 AI 助手，
 * 由它完成接入——界面不再铺开开发向的端点/字段细节（用户指认 2026-12-16）。
 */
export function accessDoc(token: string): string {
  return `# PWORK 外部接入说明

目标：把内容写入用户的 PWORK（速记 / 待办 / 网页剪藏）。本机 HTTP 接口，只增不删。

## 前置
- PWORK 桌面版正在运行（本机网关 127.0.0.1:8788，随应用启停）
- 接入令牌：${token}

## 接口
POST http://127.0.0.1:8788/api/v1/library/notes   （追加速记）
POST http://127.0.0.1:8788/api/v1/library/tasks   （创建待办）
POST http://127.0.0.1:8788/api/v1/library/items   （网页剪藏进条目库）

请求头：
  Content-Type: application/json
  Authorization: Bearer <令牌>（或 X-PWORK-Token: <令牌>）

## 载荷
notes: { "body": "正文（必填，最多 2 万字符）", "title": "可选", "tags": ["可选"] }
tasks: { "title": "标题（必填，最多 120 字）", "due": "YYYY-MM-DD 可选", "recurrenceDays": 1|7|14|30|90 可选 }
items: { "url": "必填 http/https", "title": "可选", "author": "可选", "description": "可选", "content": "可选" }

## 响应
成功 {"ok":true}；失败 {"ok":false,"error":"原因"}（401 令牌不匹配 / 400 字段不合法 / 429 每分钟 30 次限速）

## MCP 形态（可选）
支持 MCP 的 AI 客户端可配置：command=node，args=[PWORK 安装目录/mcp/pwork-mcp.mjs]；
工具三个：pwork_add_note（速记）、pwork_add_task（待办）、pwork_clip_page（网页剪藏）。
`
}
