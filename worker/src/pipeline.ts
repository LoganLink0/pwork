/**
 * 抓取流水线（04 §4 五级的 C2 云端形态）：Fetch → Dedup → PreFilter → AI/规则评分 → 写 D1。
 * 约束：并发 ≤5、单源超时 10s；免费档子请求限额——单次 cron 最多处理 24 个源（4 批 × 并发 6）。
 */

import type { AiConfig } from './ai'
import { aiBatchFilterScore } from './ai'
import { fingerprintOf, prefilterByRules, scoreByRules, type WorkerSource } from './rules'
import { parseFeed, parseRss2Json } from './rss'
import { assertPublicHttpUrl, guardedFetch } from './urlGuard'

export interface Env {
  DB: D1Database
  TOKEN: string
  LLM_TOKEN?: string
  /** 读端点可选鉴权（安全审计 B9）：设置后 /api/items、/api/digest、/api/sources、/rss/daily.xml 需携带 */
  READ_TOKEN?: string
  AI_BASE_URL: string
  AI_MODEL_CHEAP: string
  AI_MODEL_STRONG: string
  /** LLM 代理端点允许的第二个模型（与 AI_MODEL_CHEAP 构成白名单） */
  AI_MODEL?: string
  AI_DAILY_TOKEN_BUDGET: string
  INTERESTS: string
  DISLIKES: string
  CONTEXT: string
  AI_API_KEY?: string
}

export const TTL_DAYS = 14
const CONCURRENCY = 5
const TIMEOUT_MS = 10_000

export function aiConfigFrom(env: Env): AiConfig {
  return {
    baseUrl: env.AI_BASE_URL,
    apiKey: env.AI_API_KEY,
    modelCheap: env.AI_MODEL_CHEAP,
    modelStrong: env.AI_MODEL_STRONG,
    dailyBudget: Number(env.AI_DAILY_TOKEN_BUDGET) || 300_000,
    interests: env.INTERESTS.split(',').map((s) => s.trim()).filter(Boolean),
    dislikes: env.DISLIKES.split(',').map((s) => s.trim()).filter(Boolean),
    context: env.CONTEXT,
  }
}

/** 运行时配置（2026-10-27 偏好云端化）：env 值为基础，D1 config 表里有用户推送的
 *  兴趣域/屏蔽词/上下文则覆盖——用户在应用设置页改偏好即生效，无需重新部署。 */
export async function loadAiConfig(env: Env): Promise<AiConfig> {
  const base = aiConfigFrom(env)
  try {
    const rows = await env.DB.prepare(
      "SELECT key, value FROM config WHERE key IN ('interests', 'dislikes', 'context')",
    ).all<{ key: string; value: string }>()
    const map = new Map((rows.results ?? []).map((r) => [r.key, r.value]))
    const interests = map.get('interests')
    const dislikes = map.get('dislikes')
    const context = map.get('context')
    return {
      ...base,
      interests: interests !== undefined ? interests.split(',').map((s) => s.trim()).filter(Boolean) : base.interests,
      dislikes: dislikes !== undefined ? dislikes.split(',').map((s) => s.trim()).filter(Boolean) : base.dislikes,
      context: context !== undefined ? context : base.context,
    }
  } catch {
    return base // config 表未建（升级窗口期）→ 用 env 部署值照常跑
  }
}

/** 每日 token 熔断（D1 usage 表，UTC 日）；返回 false 表示已熔断 */
export async function spendTokens(env: Env, n: number): Promise<boolean> {
  const day = new Date().toISOString().slice(0, 10)
  const row = await env.DB.prepare('SELECT tokens FROM usage WHERE day = ?').bind(day).first<{ tokens: number }>()
  const used = row?.tokens ?? 0
  const budget = Number(env.AI_DAILY_TOKEN_BUDGET) || 300_000
  if (used >= budget) return false
  await env.DB.prepare(
    'INSERT INTO usage (day, tokens) VALUES (?, ?) ON CONFLICT(day) DO UPDATE SET tokens = tokens + ?',
  )
    .bind(day, n, n)
    .run()
  return used + n <= budget
}

async function fetchWithTimeout(url: string, timeoutMs: number, headers?: Record<string, string>): Promise<Response> {
  // 出站统一走 guardedFetch（URL 守卫：拒绝内网/环回/保留地址）
  return guardedFetch(url, headers ? { headers } : undefined, timeoutMs)
}

// 部分源（如 Solidot）会 403 拒绝非浏览器 UA——出站统一带浏览器 UA
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36'

/** 抓一个源：直连 →（失败）rss2json 服务端转接。云端无 CORS 限制，直连为主。
 *  守卫拒绝（内网/环回地址）的 URL 不再交给 rss2json——内网主机名不能向第三方披露（安全审计 B6） */
export async function fetchSourceFeed(url: string): Promise<{ ok: boolean; error: string | null; items: { title: string; url: string; summary: string; publishedAt: string | null }[] }> {
  assertPublicHttpUrl(url)
  try {
    const resp = await fetchWithTimeout(url, TIMEOUT_MS, { 'user-agent': BROWSER_UA })
    if (resp.ok) {
      const r = parseFeed(await resp.text())
      if (r.ok) return r
    } else {
      const via = await fetchWithTimeout(
        `https://api.rss2json.com/v1/api.json?rss_url=${encodeURIComponent(url)}`,
        TIMEOUT_MS,
      )
      if (via.ok) {
        const r = parseRss2Json(await via.text())
        if (r.ok) return r
        return { ok: false, items: [], error: `HTTP ${resp.status} + 转接失败` }
      }
      return { ok: false, items: [], error: `HTTP ${resp.status}` }
    }
  } catch (e) {
    if (e instanceof Error && e.message.startsWith('拒绝')) return { ok: false, items: [], error: e.message }
    const msg = e instanceof Error && e.name === 'AbortError' ? '超时（>10s）' : '网络失败'
    try {
      const via = await fetchWithTimeout(
        `https://api.rss2json.com/v1/api.json?rss_url=${encodeURIComponent(url)}`,
        TIMEOUT_MS,
      )
      if (via.ok) {
        const r = parseRss2Json(await via.text())
        if (r.ok) return r
      }
    } catch {
      /* 转接也失败 */
    }
    return { ok: false, items: [], error: msg }
  }
  return { ok: false, items: [], error: '解析失败' }
}

export interface SourceRunResult {
  sourceId: string
  sourceName: string
  ok: boolean
  newCount: number
  duplicateCount: number
  discardedCount: number
  error: string | null
  autoStopped: boolean
}

/** 处理单个源：抓取 → 去重 → 预筛（AI→规则）→ 评分（AI→规则）→ 写 D1 */
export async function runSource(env: Env, ai: AiConfig, source: WorkerSource, domainCount: Map<string, number>, todayUtc: string): Promise<SourceRunResult> {
  const base: SourceRunResult = { sourceId: source.id, sourceName: source.name, ok: false, newCount: 0, duplicateCount: 0, discardedCount: 0, error: null, autoStopped: false }
  const feed = await fetchSourceFeed(source.url)
  if (!feed.ok) {
    base.error = feed.error
    base.autoStopped = await markFail(env, source, feed.error ?? '未知错误')
    return base
  }
  await env.DB.prepare('UPDATE sources SET fail_streak = 0, last_ok_at = ?, last_error = NULL WHERE id = ?')
    .bind(new Date().toISOString(), source.id)
    .run()

  // 批量查重（性能批 P0-4）：源内全部指纹一次 IN 查询替代逐条 SELECT（此前每条 1 次 D1 往返）
  const fps = feed.items.map((raw) => fingerprintOf(raw.url, raw.title))
  const dupSet = new Set<string>()
  if (fps.length > 0) {
    const placeholders = fps.map(() => '?').join(', ')
    const rows = await env.DB
      .prepare(`SELECT fingerprint FROM items WHERE fingerprint IN (${placeholders})`)
      .bind(...fps)
      .all<{ fingerprint: string }>()
    for (const r of rows.results ?? []) dupSet.add(r.fingerprint)
  }

  // 收集未去重条目，批量 AI 预筛+评分（每源 1 次调用替代每条 2 次；子请求降 ~90%）
  const fresh: { raw: (typeof feed.items)[number]; fp: string }[] = []
  for (let i = 0; i < feed.items.length; i++) {
    const raw = feed.items[i]!
    if (dupSet.has(fps[i]!)) {
      base.duplicateCount++
      continue
    }
    fresh.push({ raw, fp: fps[i]! })
  }

  const batchIn = fresh.map((f, idx) => ({ i: idx, title: f.raw.title, summary: f.raw.summary }))
  const batchOut = await aiBatchFilterScore(ai, batchIn, (n) => spendTokens(env, n))

  interface ScoredRow {
    raw: (typeof feed.items)[number]
    fp: string
    now: string
    expiresAt: string
    pass: boolean
    discardReason: string
    total: number
    novelty: number
    relevance: number
    utility: number
    reason: string
    tags: string[]
    otFlag: string | null
    aiBy: string
  }
  const scoredRows: ScoredRow[] = []
  for (let idx = 0; idx < fresh.length; idx++) {
    const f = fresh[idx]!
    const now = new Date().toISOString()
    const expiresAt = new Date(Date.now() + TTL_DAYS * 86_400_000).toISOString()
    const domainSeen = domainCount.get(source.domain) ?? 0
    const b = batchOut?.[idx]
    let row: ScoredRow
    if (b) {
      // AI 批量结果：pass=false=预筛拒绝；pass=true 直接带四维评分（云端 AI 分四维+source 本地补权）
      const total = b.pass ? Math.round(100 * (0.3 * source.weight + 0.25 * b.novelty + 0.25 * b.relevance + 0.2 * b.utility)) : 0
      row = {
        raw: f.raw, fp: f.fp, now, expiresAt,
        pass: b.pass, discardReason: b.reason,
        total, novelty: b.novelty, relevance: b.relevance, utility: b.utility,
        reason: b.reason, tags: b.tags, otFlag: b.otFlag, aiBy: ai.modelStrong,
      }
    } else {
      // AI 不可用/失败：整源回落规则预筛+规则评分（与逐条版兜底语义一致）
      const r = prefilterByRules(f.raw.title, f.raw.summary, ai.dislikes)
      const s = scoreByRules(source, f.raw.title, f.raw.summary, domainSeen, ai.interests)
      row = {
        raw: f.raw, fp: f.fp, now, expiresAt,
        pass: r.pass, discardReason: r.reason,
        total: s.total, novelty: s.novelty, relevance: s.relevance, utility: s.utility,
        reason: s.reason, tags: s.tags, otFlag: null, aiBy: 'rules',
      }
    }
    scoredRows.push(row)
  }

  // D1 batch 一次提交整源写入（此前逐条 INSERT，每条 1 次往返）
  const stmts = scoredRows.map((row) => {
    const id = `itm_${crypto.randomUUID().slice(0, 13)}`
    if (!row.pass) {
      return env.DB.prepare(
        `INSERT INTO items (id, source_id, source_name, url, title, summary, fingerprint, published_at, fetched_at, stage, score_total, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'discarded', 0, ?, ?)`,
      ).bind(id, source.id, source.name, row.raw.url, row.raw.title, row.raw.summary, row.fp, row.raw.publishedAt, row.now, row.expiresAt, row.now)
    }
    return env.DB.prepare(
      `INSERT INTO items (id, source_id, source_name, url, title, summary, fingerprint, published_at, fetched_at, stage, score_total, score_source, score_novelty, score_relevance, score_utility, score_reason, ai_by, tags, ot_flag, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'scored', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      id,
      source.id,
      source.name,
      row.raw.url,
      row.raw.title,
      row.raw.summary,
      row.fp,
      row.raw.publishedAt,
      row.now,
      row.total,
      source.weight,
      row.novelty,
      row.relevance,
      row.utility,
      row.reason,
      row.aiBy,
      JSON.stringify(row.tags),
      row.otFlag,
      // scored 层仍给 TTL（本地拉取后云端可清，04 §2 C2）；本地入库转 Curated
      row.expiresAt,
      row.now,
    )
  })
  if (stmts.length > 0) await env.DB.batch(stmts)
  for (const row of scoredRows) {
    if (row.pass) base.newCount++
    else base.discardedCount++
    const domainSeen = domainCount.get(source.domain) ?? 0
    domainCount.set(source.domain, domainSeen + 1)
  }
  base.ok = true
  // 抓取成功但整轮零新增：把"feed 内容未更新"记进 last_error，源列表可见，不再静默
  if (base.newCount === 0 && base.duplicateCount > 0 && base.discardedCount === 0) {
    await env.DB.prepare('UPDATE sources SET last_error = ? WHERE id = ?')
      .bind(`feed ${base.duplicateCount} 条全部重复（源内容未更新）`, source.id)
      .run()
  }
  void todayUtc
  return base
}

async function markFail(env: Env, source: WorkerSource, error: string): Promise<boolean> {
  const row = await env.DB.prepare('SELECT fail_streak, active FROM sources WHERE id = ?').bind(source.id).first<{ fail_streak: number; active: number }>()
  const streak = (row?.fail_streak ?? 0) + 1
  const autoStop = streak >= 3 && (row?.active ?? 0) === 1
  await env.DB.prepare('UPDATE sources SET fail_streak = ?, active = ?, last_error = ? WHERE id = ?')
    .bind(streak, autoStop ? 0 : (row?.active ?? 1), error.slice(0, 120), source.id)
    .run()
  return autoStop
}

/** 并发受限映射 */
async function mapLimited<T, R>(tasks: T[], limit: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const results: R[] = []
  let cursor = 0
  const workers = Array.from({ length: Math.min(limit, tasks.length) }, async () => {
    while (cursor < tasks.length) {
      const i = cursor++
      results[i] = await fn(tasks[i]!)
    }
  })
  await Promise.all(workers)
  return results
}

export interface RunSummary {
  ranAt: string
  results: SourceRunResult[]
  totalNew: number
}

/** cron / 手动触发入口：活跃源全量跑一轮 */
export async function runPipeline(env: Env, ai: AiConfig): Promise<RunSummary> {
  const { results: activeSources } = await env.DB.prepare('SELECT * FROM sources WHERE active = 1 ORDER BY tier').all<WorkerSource>()
  const todayUtc = new Date().toISOString().slice(0, 10)
  const domainCount = new Map<string, number>()
  // 单轮 24 源截断（对齐文件头注释的免费档子请求预算：4 批 × 并发 6——此截断此前缺失，
  // 活跃源全量跑导致子请求数超限被 Cloudflare 硬截断）；排序最久未成功的源优先，
  // 未轮到的源下一轮 cron 再跑
  const MAX_SOURCES_PER_RUN = 24
  const ranked = [...activeSources].sort((a, b) => {
    const ta = a.last_ok_at ?? ''
    const tb = b.last_ok_at ?? ''
    return ta < tb ? -1 : ta > tb ? 1 : 0
  })
  const sources = ranked.slice(0, MAX_SOURCES_PER_RUN)
  const skipped = ranked.length - sources.length
  for (const s of sources) domainCount.set(s.domain, 0)

  const results = await mapLimited(sources, CONCURRENCY, (s) => runSource(env, ai, s, domainCount, todayUtc))

  // 清理（B4，2026-10-26 安全审计：云端是暂存层，所有表都要有界）——
  // items 的 expires_at = 写入 + 14 天 TTL，到期后再留 7 天宽限（给本地拉取留窗口）后删除；
  // ingest_blocks 保 14 天；ingest_rate/usage 只留 90 天。D1 batch 一次往返
  const d7 = new Date(Date.now() - 7 * 86_400_000).toISOString()
  const d14 = new Date(Date.now() - 14 * 86_400_000).toISOString()
  const d90 = new Date(Date.now() - 90 * 86_400_000).toISOString()
  await env.DB.batch([
    env.DB.prepare('DELETE FROM items WHERE expires_at < ?').bind(d7),
    env.DB.prepare('DELETE FROM ingest_blocks WHERE created_at < ?').bind(d14),
    env.DB.prepare('DELETE FROM ingest_rate WHERE minute < ?').bind(d90),
    env.DB.prepare('DELETE FROM usage WHERE day < ?').bind(d90.slice(0, 10)),
  ])

  return {
    ranAt: new Date().toISOString(),
    results,
    totalNew: results.reduce((n, r) => n + r.newCount, 0),
  }
}
