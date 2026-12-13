/**
 * RSS/Atom 解析（纯函数，DOMParser 零依赖）。
 * C1 范围：RSS 2.0 与 Atom 0.3/1.0；解析失败返回空数组并带原因（进 health.lastError）。
 */

export interface RawFeedItem {
  title: string
  url: string
  summary: string
  publishedAt: string | null
  /** 播客附件（1.3 批）：条目带音频附件时存在；seconds 为时长（itunes:duration 提供，解析不出为 null） */
  audio?: { seconds: number | null }
}

export interface ParseResult {
  ok: boolean
  items: RawFeedItem[]
  error: string | null
}

const MAX_SUMMARY = 200

function textOf(el: Element | null): string {
  return (el?.textContent ?? '').trim()
}

/** 提取条目链接：RSS 的 link 文本；Atom 的 link[href]（优先 alternate） */
function linkOf(item: Element, atom: boolean): string {
  if (!atom) return textOf(item.querySelector('link'))
  const links = [...item.querySelectorAll('link')]
  const alt = links.find((l) => l.getAttribute('rel') === 'alternate') ?? links[0]
  return alt?.getAttribute('href')?.trim() ?? ''
}

function summaryOf(item: Element, atom: boolean): string {
  const raw = atom
    ? textOf(item.querySelector('summary')) || textOf(item.querySelector('content'))
    : textOf(item.querySelector('description')) || textOf(item.querySelector('encoded')) ||
      textOf(item.querySelector('content'))
  // 去内联标签与转义空白，截断到 MAX_SUMMARY
  const clean = raw
    .replace(/<[^>]+>/g, ' ')
    .replace(/&[a-z]+;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return clean.length > MAX_SUMMARY ? `${clean.slice(0, MAX_SUMMARY)}…` : clean
}

function dateOf(item: Element, atom: boolean): string | null {
  const raw = atom
    ? textOf(item.querySelector('published')) || textOf(item.querySelector('updated'))
    : textOf(item.querySelector('pubDate')) || textOf(item.querySelector('date'))
  if (!raw) return null
  const d = new Date(raw)
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}

/* ------------------------- 播客附件识别（1.3 批） ------------------------- */

/** 音频扩展名：MIME 缺失/不规范时的第二判据（实测部分播客源 enclosure 不带 type） */
const AUDIO_EXT = /\.(mp3|m4a|m4b|aac|ogg|oga|opus|wav|flac)(\?|#|$)/i

/**
 * 条目是否带音频附件 + 时长（纯函数）：RSS 看 <enclosure>、Atom 看 <link rel="enclosure">；
 * MIME audio/* 或音频扩展名双判据。时长取 <itunes:duration>（秒数或 HH:MM:SS/MM:SS），
 * 缺失或无法解析返回 null——只做发现与记录，不做播放器。
 */
export function audioInfoOf(item: Element, atom: boolean): { seconds: number | null } | null {
  let url: string | null = null
  let mime: string | null = null
  if (atom) {
    const link = [...item.querySelectorAll('link')].find((l) => l.getAttribute('rel') === 'enclosure')
    if (link) {
      url = link.getAttribute('href')
      mime = link.getAttribute('type')
    }
  } else {
    const enc = item.querySelector('enclosure')
    if (enc) {
      url = enc.getAttribute('url')
      mime = enc.getAttribute('type')
    }
  }
  if (!url) return null
  const isAudio = (mime ?? '').startsWith('audio/') || AUDIO_EXT.test(url)
  if (!isAudio) return null
  const raw = textOf(item.getElementsByTagName('itunes:duration')[0] ?? null) ||
    textOf(item.getElementsByTagName('duration')[0] ?? null)
  return { seconds: parseDurationSeconds(raw) }
}

/** itunes:duration 解析：纯数字按秒；HH:MM:SS / MM:SS 按位求和；垃圾值返回 null */
export function parseDurationSeconds(raw: string): number | null {
  const t = raw.trim()
  if (!t) return null
  if (/^\d+$/.test(t)) return Number(t)
  const parts = t.split(':').map((p) => Number(p))
  if (parts.length < 2 || parts.length > 3 || parts.some((p) => !Number.isInteger(p) || p < 0)) return null
  return parts.reduce((acc, p) => acc * 60 + p, 0)
}

/** 秒数 → 人话时长：无时长只说「含音频」；展示用，不进存储 */
export function formatAudioDuration(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds <= 0) return '含音频'
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  if (h > 0) return m > 0 ? `含音频 ${h} 小时 ${m} 分钟` : `含音频 ${h} 小时`
  if (m > 0) return `含音频 ${m} 分钟`
  return '含音频不到 1 分钟'
}

/** 关键词监控地址（1.4 批）：必应搜索的原生 RSS 输出（cn.bing.com/search?format=rss）。
 *  不经第三方桥接——官方文档查证 Google News 路由已从 RSSHub 移除，公共实例对 bing/search
 *  路由实测返回空；原生输出大陆直连可达、无中间层。关键词 URL 编码（空格/#/&/引号等）。 */
export function keywordFeedUrl(keyword: string): string {
  return `https://cn.bing.com/search?format=rss&q=${encodeURIComponent(keyword.trim())}`
}

/** 解析 RSS/Atom 文本；非 XML 或无条目 → ok:false */
export function parseFeed(xml: string): ParseResult {
  const doc = new DOMParser().parseFromString(xml, 'text/xml')
  if (doc.querySelector('parsererror')) {
    return { ok: false, items: [], error: 'XML 解析失败（可能不是 RSS/Atom）' }
  }
  const atomItems = [...doc.querySelectorAll('feed > entry')]
  const rssItems = [...doc.querySelectorAll('channel > item')]
  const isAtom = atomItems.length > 0
  const entries = isAtom ? atomItems : rssItems
  if (entries.length === 0) {
    return { ok: false, items: [], error: '没有找到条目（channel>item 或 feed>entry）' }
  }
  const items: RawFeedItem[] = []
  for (const el of entries) {
    const title = textOf(el.querySelector('title'))
    const url = linkOf(el, isAtom)
    if (!title || !url) continue
    const audio = audioInfoOf(el, isAtom)
    items.push({ title, url, summary: summaryOf(el, isAtom), publishedAt: dateOf(el, isAtom), ...(audio ? { audio } : {}) })
  }
  if (items.length === 0) {
    return { ok: false, items: [], error: '条目缺少标题或链接' }
  }
  return { ok: true, items, error: null }
}

/**
 * 抓取单个信源，候选通路并行竞速（性能批 P0-3 收尾，2026-12-12）：
 * ⓪ 本地网关代理（2026-10-27 起第一通路）——桌面版网关随应用起、浏览器版随 dev/serve 起，
 *    服务端直抓源站，无 CORS 与浏览器指纹限制；网关不在时本机连接立即被拒，毫秒级失败。
 * ① 直连——仅当源自带 CORS 头（access-control-allow-origin: *）时浏览器可用；
 * ② rsshub.app 源自动换 rssforever 公共镜像（该实例可达但 CORS 锁自身域名，浏览器直抓仍被拦，
 *    主要为无网关场景预留）；
 * ③ RSS 转接服务——服务端抓取 + 开放 CORS，无网关时的兜底（免费公共服务不保证可用，可在设置换自建地址）。
 *
 * 此前为按序串行尝试：失效源逐条试完全部通路最坏 40-50s，占用一个抓取 worker 拖慢整轮。
 * 现改为全部通路同时发起、第一个成功的胜出并中止其余（胜出即 abort 输家——健康源第一
 * 通路命中后其余三路立刻停止，无重复下载）；全部失败时按通路优先级聚合错误
 * （网关业务错误 > 直连/镜像 > 转接），与原串行返回语义等价。最坏时延从 50s 降到 20s。
 * data: URL 用于本地测试/离线演示，fetch 原生支持。
 */
interface FeedRoute {
  id: 'gateway' | 'direct' | 'mirror' | 'relay'
  run: (signal: AbortSignal) => Promise<ParseResult>
}

/** 并行竞速：第一个 ok 的通路胜出（abort 其余），全部失败按优先级聚合错误。
 *  initialError=前段（网关单发）的业务错误，优先级最高（源站错误比 CORS 泛错有信息量） */
async function raceRoutes(routes: FeedRoute[], initialError?: string): Promise<ParseResult> {
  return new Promise((resolve) => {
    const controller = new AbortController()
    const errors: { id: FeedRoute['id']; error: string }[] = []
    let settled = false
    const onResult = (id: FeedRoute['id'], r: ParseResult) => {
      if (settled) return
      if (r.ok) {
        settled = true
        controller.abort()
        resolve(r)
        return
      }
      errors.push({ id, error: r.error ?? '' })
      if (errors.length === routes.length) {
        settled = true
        const pick =
          (initialError && initialError) ||
          errors.find((e) => e.id === 'gateway' && e.error)?.error ||
          errors.find((e) => (e.id === 'direct' || e.id === 'mirror') && e.error)?.error ||
          errors.find((e) => e.error)?.error ||
          '抓取失败'
        resolve({ ok: false, items: [], error: pick })
      }
    }
    for (const route of routes) {
      route.run(controller.signal).then(
        (r) => onResult(route.id, r),
        () => onResult(route.id, { ok: false, items: [], error: '网络失败' }),
      )
    }
  })
}

export async function fetchFeed(url: string, timeoutMs = 10_000, relayBase = ''): Promise<ParseResult> {
  // 第一段：网关单发（桌面版主通路，服务端抓取质量最好）。健康源在此即成功、零冗余请求；
  // 失效源最多等一个网关超时，随后第二段三通路并行竞速（总时延≈20s，vs 串行 50s）。
  // 网关业务错误保留传给竞速聚合（源站错误比 CORS 泛错有信息量）
  let gatewayError: string | null = null
  if (/^https?:\/\//i.test(url)) {
    const viaGateway = await tryViaGateway(url, timeoutMs + 10_000)
    if (viaGateway.ok) return viaGateway
    if (viaGateway.error) gatewayError = viaGateway.error
  }
  const candidates: { url: string; id: 'direct' | 'mirror' }[] = [{ url, id: 'direct' }]
  if (url.includes('rsshub.app')) {
    candidates.push({ url: url.replace('//rsshub.app', '//rsshub.rssforever.com'), id: 'mirror' })
  }
  const relay = (relayBase.trim() || 'https://api.rss2json.com').replace(/\/+$/, '')
  const routes: FeedRoute[] = candidates.map((candidate) => ({
    id: candidate.id,
    run: (s) => tryFetch(candidate.url, timeoutMs, false, s),
  }))
  routes.push({ id: 'relay', run: (s) => tryFetch(`${relay}/v1/api.json?rss_url=${encodeURIComponent(url)}`, timeoutMs, true, s) })
  return raceRoutes(routes, gatewayError ?? undefined)
}

/** 本地网关（127.0.0.1:8788）的 RSS 代理：网关服务端抓原文返回，前端解析。
 *  网关侧自带 URL 守卫（拒绝内网/保留地址）与 4MB/15s 上限。 */
const LOCAL_GATEWAY = 'http://127.0.0.1:8788'

async function tryViaGateway(feedUrl: string, timeoutMs: number, signal?: AbortSignal): Promise<ParseResult> {
  let resp: Response
  try {
    resp = await fetch(`${LOCAL_GATEWAY}/rss?url=${encodeURIComponent(feedUrl)}`, {
      signal: signal ? AbortSignal.any([AbortSignal.timeout(timeoutMs), signal]) : AbortSignal.timeout(timeoutMs),
    })
  } catch {
    // 连接被拒/超时=网关不在这台机器上（纯静态托管场景），通路缺席而非源站错误——error 置空不抢占
    return { ok: false, items: [], error: null }
  }
  if (!resp.ok) {
    let msg = `网关 HTTP ${resp.status}`
    try {
      const v = JSON.parse(await resp.text()) as { error?: string }
      if (v.error) msg = v.error
    } catch {
      /* 错误体非 JSON 时保留状态码信息 */
    }
    return { ok: false, items: [], error: msg }
  }
  let data: { ok?: boolean; body?: string; error?: string }
  try {
    data = JSON.parse(await resp.text()) as typeof data
  } catch {
    return { ok: false, items: [], error: '网关响应解析失败' }
  }
  if (!data.ok || !data.body) return { ok: false, items: [], error: data.error ?? '网关返回空' }
  return parseFeed(data.body)
}

async function tryFetch(url: string, timeoutMs: number, isRelay = false, signal?: AbortSignal): Promise<ParseResult> {
  let resp: Response
  try {
    resp = await fetch(url, { signal: signal ? AbortSignal.any([AbortSignal.timeout(timeoutMs), signal]) : AbortSignal.timeout(timeoutMs) })
  } catch (e) {
    const msg = e instanceof DOMException && e.name === 'TimeoutError' ? '超时（>10s）' : '网络/CORS 失败'
    return { ok: false, items: [], error: msg }
  }
  if (!resp.ok) return { ok: false, items: [], error: `HTTP ${resp.status}` }
  // 读取响应体同样受 AbortSignal.timeout 控制：响应头到了但体没读完，中止错误会从 text() 抛出。
  // 不捕获会炸穿 runCollect → runFetchAll，按钮永久停在「抓取中」（2026-10 真实事故）。
  let text: string
  try {
    text = await resp.text()
  } catch {
    return { ok: false, items: [], error: '读取响应超时（>10s）' }
  }
  // 转接服务返回 JSON：{ status:'ok', items:[{title,link,pubDate,description}] }
  if (isRelay) return parseRss2Json(text)
  return parseFeed(text)
}

function parseRss2Json(text: string): ParseResult {
  try {
    const data = JSON.parse(text) as {
      status?: string
      items?: { title?: string; link?: string; pubDate?: string; description?: string }[]
    }
    if (data.status !== 'ok' || !Array.isArray(data.items)) {
      return { ok: false, items: [], error: 'rss2json 转接失败' }
    }
    const items: RawFeedItem[] = []
    for (const it of data.items) {
      if (!it.title || !it.link) continue
      const clean = (it.description ?? '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
      // 非法 pubDate 防护（与 XML 路径 dateOf 同口径）：一条坏日期只丢时间戳，不毒整批
      const pd = it.pubDate ? new Date(it.pubDate) : null
      items.push({
        title: it.title.trim(),
        url: it.link.trim(),
        summary: clean.length > MAX_SUMMARY ? `${clean.slice(0, MAX_SUMMARY)}…` : clean,
        publishedAt: pd && !Number.isNaN(pd.getTime()) ? pd.toISOString() : null,
      })
    }
    return items.length ? { ok: true, items, error: null } : { ok: false, items: [], error: '转接结果为空' }
  } catch {
    return { ok: false, items: [], error: 'rss2json 响应解析失败' }
  }
}
