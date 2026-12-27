import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useCollect } from '../../../store/collect'
import { useTasks } from '../../../store/tasks'
import { ItemCard } from '../components/ItemCard'
import { Icon } from '../../../components/shell/icons'
import { todayLocal, nextCalendarDay, localDateOf } from '../../../engine/datetime'
import { alignmentStats } from '../engine/itemTier'
import { topicAnomalies } from '../engine/digestAnomaly'
import { obsidianDaily } from '../engine/obsidian'
import { summarizeDailyBackfill } from '../engine/aiDigest'
import { downloadFile } from '../../../db/repo'
import { cloudConfigured, syncFromCloud } from '../../../db/cloudSync'
import { confirmDialog } from '../../../engine/confirm'
import { recordError } from '../../../engine/errorLog'

// 进页拉云端：进本页时若配置了云端同步就拉一轮增量——应用开着不动也能在日报页看到云端新抓的
// 条目（打开应用自动同步只覆盖"刚打开"的场景）。5 分钟内不重复拉，往返切换不成反复请求。
let lastAutoFreshAt = 0

/** 信息日报页（04 §4 ⑤ 分发的 UI；Top N 硬顶、两分钟扫完、无未读数）。
 *  宽幅双栏（2026-11-17 页面利用率第一批）：主列日报列表 + 右栏「今日概览」
 *  （抓取状态/分层分布/快捷筛选/导出）——≥1440 显示，窄屏右栏隐藏、导出回页头。 */
export function Digest() {
  const {
    digest,
    digestDate,
    digestDateOptions,
    config,
    items,
    sources,
    fetch: fetchState,
    setDigestDate,
    runFetchAll,
    setVote,
    setNotes,
    toggleKeep,
    cycleOt,
    deleteItem,
  } = useCollect()
  const createTask = useTasks((s) => s.create)
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [converted, setConverted] = useState<Set<string>>(new Set())
  // 快捷筛选（右栏）：单选维度——全部 / 只看必看 / 未处理（还没投票的）/ 带音频
  const [quickFilter, setQuickFilter] = useState<'all' | 'must' | 'unprocessed' | 'audio'>('all')

  // 对齐可见性：你标「多推」的条目当时被分层的情况——可略占比越低，分层越贴近你的标准
  const align = useMemo(() => alignmentStats(items), [items])

  // 分层分布（右栏概览）：与列表徽章同一套推导（当日 Top2 必看、3–8 可看、其余可略）
  const tierDist = useMemo(() => {
    const dist = { must: 0, may: 0, skip: 0 }
    for (let idx = 0; idx < digest.length; idx++) {
      if (idx < 2) dist.must++
      else if (idx < 8) dist.may++
      else dist.skip++
    }
    return dist
  }, [digest])

  const activeSources = useMemo(() => sources.filter((s) => s.active).length, [sources])
  const failedSources = useMemo(
    () => (fetchState.summary ? fetchState.summary.results.filter((r) => !r.ok).map((r) => r.sourceName) : []),
    [fetchState.summary],
  )

  // 过滤后的渲染列表：分层徽章按当日排名（原始 idx）算，筛选不改变分层事实
  const visibleDigest = useMemo(() => {
    const withMeta = digest.map((item, idx) => ({
      item,
      idx,
      tier: (idx < 2 ? 'must' : idx < 8 ? 'may' : 'skip') as 'must' | 'may' | 'skip',
    }))
    if (quickFilter === 'must') return withMeta.filter((x) => x.tier === 'must')
    if (quickFilter === 'unprocessed') return withMeta.filter((x) => !x.item.annotation?.vote)
    if (quickFilter === 'audio') return withMeta.filter((x) => x.item.hasAudio)
    return withMeta
  }, [digest, quickFilter])

  const convert = (id: string, title: string) => {
    void createTask({ title, origin: { kind: 'item', refId: id } })
    setConverted((prev) => new Set(prev).add(id))
  }

  // 日期导航：▶ 按日历走（最多到今天，空的日子看空态——今天没数据不能把人卡在昨天）；
  // ◀ 跳到上一个有数据的日子（连续空日不折磨人）
  const prevDate = digestDateOptions.find((d) => d < digestDate)
  const nextDate = nextCalendarDay(digestDate) ?? undefined
  const isToday = digestDate === todayLocal()

  /** 保鲜链路：云端增量优先，没新货且本地今天为空则本地抓一轮 */
  const runAutoFresh = async () => {
    const runLocalFetchIfNeeded = async (cloudHadNew: boolean) => {
      if (cloudHadNew) return
      // 云端没新货且本地今天也空 → 本地抓一轮源站（有活跃源才抓）
      const active = useCollect.getState().sources.filter((s) => s.active)
      if (active.length === 0 || useCollect.getState().fetch.running) return
      if (useCollect.getState().digest.length > 0) return
      await useCollect.getState().runFetchAll()
    }

    if (cloudConfigured()) {
      void syncFromCloud().then(async (r) => {
        if (!r.ok) {
          // 与"打开应用自动同步"同一纪律：云端偶发不可达不打扰，只入错误日志
          void recordError({ where: '信息日报.进页拉云端', kind: 'app', message: r.error ?? '未知失败' }, { silent: true })
        }
        if (r.ok && r.newCount > 0) {
          await useCollect.getState().load()
          return
        }
        await runLocalFetchIfNeeded(false)
      })
    } else {
      void runLocalFetchIfNeeded(false)
    }
  }

  useEffect(() => {
    // 进页自动保鲜（2026-10-28 用户拍板）：今天没数据就自动抓一轮——
    // 配了云端先拉云端增量（快、省流量），云端没新货或没配云端则本地直接抓源站。
    // 10 分钟防抖：往返切页不反复抓；历史日期浏览不触发（只关心"今天"）。
    // 放进微任务：挂载帧不写状态（保鲜链路的状态更新都在数据返回后）
    if (!isToday) return
    if (Date.now() - lastAutoFreshAt < 10 * 60_000) return
    lastAutoFreshAt = Date.now()
    void Promise.resolve().then(() => runAutoFresh())
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 挂载一次；保鲜链路自身读 store 最新值
  }, [])

  // AI 摘要限量补挂（41 批）：打开日报页时对所查看日期缺摘要的条目补生成（引擎内部自带
  // AI 配置预检、限量与批量失败留痕——未配 Key 时什么都不发生）。按查看日期补挂而非
  // 固定今天：过午夜后回看昨日日报时（todayLocal 已翻日）补挂曾空转，摘要永远补不上
  useEffect(() => {
    void summarizeDailyBackfill(digestDate).catch(() => {})
    // eslint-disable-next-line react-hooks/exhaustive-deps -- digestDate 变化即补挂该日
  }, [digestDate])

  return (
    <section className="content-wide">
      <div className="page-head">
        <h1>信息日报</h1>
        <div className="right">
          <div className="date-nav" data-testid="date-nav">
            <button type="button" disabled={!prevDate} onClick={() => prevDate && void setDigestDate(prevDate)} aria-label="前一天">◀</button>
            <span className="cur">{digestDate}</span>
            <button type="button" disabled={!nextDate} onClick={() => nextDate && void setDigestDate(nextDate)} aria-label="后一天">▶</button>
          </div>
          <button
            type="button"
            className="btn-primary"
            disabled={fetchState.running}
            onClick={() => void runFetchAll()}
            data-testid="fetch-all"
          >
            {fetchState.running ? '抓取中…' : '立即抓取'}
          </button>
          {/* 导出双落点：宽屏在右栏（唯一），窄屏右栏隐藏时这里兜底显示——同一时刻只看到一个 */}
          <button
            type="button"
            className="btn-ghost only-narrow"
            disabled={digest.length === 0}
            onClick={() =>
              downloadFile(`信息日报-${digestDate}.md`, obsidianDaily(digest, digestDate), 'text/markdown')
            }
            title="导出为 Obsidian 日报文件"
          >
            导出 Obsidian 日报
          </button>
        </div>
      </div>
      <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--ink-soft)', marginBottom: 'var(--sp-4)' }}>
        每天最多精选 {config.topN} 条 ｜ 约 2 分钟扫完 ｜ <span style={{ color: 'var(--ink-faint)' }}>没有未读数和红点提醒——看完就处理或归档，不积攒</span>
      </div>

      {fetchState.summary && (
        <div className="run-banner" data-testid="run-summary">
          上次抓取（{(fetchState.summary.elapsedMs / 1000).toFixed(1)} 秒）：新 <b className="tnum">{fetchState.summary.totalNew}</b> 条 · 筛除 <b className="tnum">{fetchState.summary.totalDiscarded}</b> 条 ·{' '}
          {fetchState.summary.results.filter((r) => r.ok).length}/{fetchState.summary.results.length} 源成功
          {fetchState.summary.results.filter((r) => !r.ok).length > 0 && (
            <>；失败：{fetchState.summary.results.filter((r) => !r.ok).map((r) => r.sourceName).join('、')}</>
          )}
          {fetchState.summary.totalNew > 0 && <> · <Link to="/input/items">去条目库看全部 →</Link></>}
        </div>
      )}
      {fetchState.error && (
        <div className="run-banner warn" data-testid="run-error" role="alert">
          抓取中断：{fetchState.error}。按钮已恢复，可重试；<Link to="/settings">错误日志</Link>里有详情。
        </div>
      )}

      {/* 主题异动（信源主动识别·第三层）：当日命中 ≥ 平时 3 倍才点名——从"什么最多"到"什么反常" */}
      {(() => {
        const anomalies = topicAnomalies(items, config.interests, digestDate, localDateOf)
        if (anomalies.length === 0) return null
        return (
          <div className="run-banner" data-testid="topic-anomaly" role="status">
            <Icon name="alert" size={13} /> <b>主题异动</b>：
            {anomalies
              .map((a) => `「${a.topic}」今天 ${a.today} 条（平时约 ${a.baseline.toFixed(1)} 条/天，${a.ratio.toFixed(0)} 倍）`)
              .join('；')}
            ——这几个话题今天的声量明显反常，值得留意。
          </div>
        )
      })()}

      {/* 宽幅双栏：主列列表 + 右栏今日概览（≥1440；窄屏右栏整体隐藏） */}
      <div className="wide-grid">
        <div className="main-col" style={{ minWidth: 0 }}>
          {digest.length === 0 ? (
            <div className="empty">
              <div className="e-ico" aria-hidden><Icon name="fileText" size={32} /></div>
              <p>
                {isToday ? '今日还没有条目——点上方「立即抓取」，或等云端定时抓取后自动出现。' : `${digestDate} 没有条目。`}
              </p>
              <div style={{ display: 'flex', gap: 'var(--sp-3)', justifyContent: 'center' }}>
                <Link to="/input/sources?catalog=1" className="btn-ghost">去推荐信源目录挑几个 →</Link>
              </div>
            </div>
          ) : (
            <>
              {visibleDigest.length === 0 && (
                <div className="notice" data-testid="filter-empty">这个筛选下没有条目——换一个维度看看。</div>
              )}
              {visibleDigest.map(({ item, tier }) => (
                <div key={item.id} className={item.annotation?.vote ? 'digest-item-done' : ''}>
                  <ItemCard
                    item={item}
                    expanded={expandedId === item.id}
                    onToggle={() => setExpandedId(expandedId === item.id ? null : item.id)}
                    onVote={(v) => void setVote(item.id, v)}
                    tier={tier}
                    onNotes={(t) => void setNotes(item.id, t)}
                    onKeep={() => void toggleKeep(item.id)}
                    onCycleOt={() => void cycleOt(item.id)}
                    onConvert={() => convert(item.id, item.title)}
                    converted={converted.has(item.id)}
                    onDelete={() => {
                      void confirmDialog({ title: `删除「${item.title.slice(0, 24)}」？`, body: '软删除：从日报/条目库移除，备份中 14 天内可找回。', danger: true, confirmLabel: '删除' }).then((ok) => { if (ok) void deleteItem(item.id) })
                    }}
                  />
                </div>
              ))}
              {align && (
                <div className="notice" style={{ marginTop: 'var(--sp-2)' }}>
                  徽章准不准，看这行：最近 30 天你标「多推」的 {align.want} 条，当时分层为 必看 {align.must} · 可看 {align.may} · 可略 {align.skip}——落在「可略」里的就是系统还没学会的主题，你的投票会让它们越来越少。
                </div>
              )}
              <div style={{ textAlign: 'center', marginTop: 'var(--sp-4)' }}>
                <Link to="/input/items" className="btn-ghost">查看条目库（全部状态）→</Link>
              </div>
            </>
          )}
        </div>

        <aside className="wide-aside" aria-label="今日概览">
          <div className="aside-card">
            <h3>今日抓取</h3>
            <div className="kv"><span>启用信源</span><b>{activeSources} 个</b></div>
            {fetchState.running && <div className="kv"><span>状态</span><b>抓取中…</b></div>}
            {fetchState.summary && !fetchState.running && (
              <>
                <div className="kv"><span>上次抓取</span><b>{(fetchState.summary.elapsedMs / 1000).toFixed(1)} 秒</b></div>
                <div className="kv"><span>源成功</span><b>{fetchState.summary.results.filter((r) => r.ok).length}/{fetchState.summary.results.length}</b></div>
                <div className="kv"><span>新入库 / 筛除</span><b>{fetchState.summary.totalNew} / {fetchState.summary.totalDiscarded}</b></div>
                {failedSources.length > 0 && <div className="kv"><span>失败</span><b>{failedSources.join('、')}</b></div>}
              </>
            )}
            {!fetchState.running && !fetchState.summary && <div className="kv"><span>状态</span><b>本轮还没抓——点「立即抓取」</b></div>}
          </div>

          <div className="aside-card">
            <h3>分层分布（{digest.length} 条）</h3>
            <div className="dist-bar"><span className="lbl">必看</span><div className="bar"><i style={{ width: `${digest.length ? (tierDist.must / digest.length) * 100 : 0}%`, background: 'var(--accent)' }} /></div><b>{tierDist.must}</b></div>
            <div className="dist-bar"><span className="lbl">可看</span><div className="bar"><i style={{ width: `${digest.length ? (tierDist.may / digest.length) * 100 : 0}%`, background: 'var(--line-strong)' }} /></div><b>{tierDist.may}</b></div>
            <div className="dist-bar"><span className="lbl">可略</span><div className="bar"><i style={{ width: `${digest.length ? (tierDist.skip / digest.length) * 100 : 0}%`, background: 'var(--surface-2)', outline: '1px solid var(--line)' }} /></div><b>{tierDist.skip}</b></div>
          </div>

          {digest.length > 0 && (
            <div className="aside-card">
              <h3>快捷筛选</h3>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                <button type="button" className={`chip${quickFilter === 'all' ? ' on' : ''}`} onClick={() => setQuickFilter('all')}>全部</button>
                <button type="button" className={`chip${quickFilter === 'must' ? ' on' : ''}`} onClick={() => setQuickFilter('must')}>只看必看</button>
                <button type="button" className={`chip${quickFilter === 'unprocessed' ? ' on' : ''}`} onClick={() => setQuickFilter('unprocessed')}>未处理</button>
                <button type="button" className={`chip${quickFilter === 'audio' ? ' on' : ''}`} onClick={() => setQuickFilter('audio')}>带音频</button>
              </div>
            </div>
          )}

          <div className="aside-card only-wide">
            <h3>导出</h3>
            <button
              type="button"
              className="btn-ghost"
              style={{ width: '100%' }}
              disabled={digest.length === 0}
              onClick={() =>
                downloadFile(`信息日报-${digestDate}.md`, obsidianDaily(digest, digestDate), 'text/markdown')
              }
              title="导出为 Obsidian 日报文件"
            >
              Obsidian 日报（Markdown）
            </button>
          </div>
        </aside>
      </div>
    </section>
  )
}
