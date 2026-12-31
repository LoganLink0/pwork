import { useEffect, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { TEMPLATES } from '../content/templates'
import { StickyCard } from '../components/ui/StickyCard'
import { listReviews } from '../db/repo'
import { useTasks } from '../../../store/tasks'
import { useGoals } from '../../../store/goals'
import { useCollect } from '../../../store/collect'
import { gatherSignals, type Signal } from '../../../engine/signals'

const KIND_BY_TYPE = { personal: 'good', team: 'need', org: 'insight' } as const

/** 本周素材卡（复盘预填，05 W5 / 03 §4 第 4 项）：任务闭环/逾期、目标、高分条目、信号——
 *  自动汇总呈现在创建时刻；CLAP 字段级回填随 C-4 统一接口演进。数据全部来自各模块 store，零拷贝。 */
function MaterialCard() {
  const tasks = useTasks((s) => s.tasks)
  const stats = useTasks((s) => s.stats)
  const goals = useGoals((s) => s.goals)
  const items = useCollect((s) => s.items)
  const digest = useCollect((s) => s.digest)
  const [signals, setSignals] = useState<Signal[]>([])
  useEffect(() => {
    void gatherSignals().then(setSignals)
  }, [])
  const activeGoals = goals.filter((g) => g.status === 'active')
  const topItems = (digest.length ? digest : items).slice(0, 3)
  if (tasks.length === 0 && activeGoals.length === 0 && items.length === 0) return null
  return (
    <div className="set-card material-card" style={{ marginBottom: 'var(--sp-5)' }} data-testid="material-card">
      <h2>本周素材（自动汇总）</h2>
      <div className="desc">复盘预填：数据来自任务库 / 目标库 / 信息日报，ID 引用零拷贝</div>
      <div className="set-body">
        <div className="set-row">
          <label>任务</label>
          <span className="val tnum">已闭环 {stats.done} · 未闭环 {stats.open} · 今天到期 {stats.today}</span>
        </div>
        {activeGoals.length > 0 && (
          <div className="set-row">
            <label>进行中目标</label>
            <span className="val">{activeGoals.map((g) => g.title).join('；')}</span>
          </div>
        )}
        {topItems.length > 0 && (
          <div className="set-row" style={{ alignItems: 'flex-start' }}>
            <label title="来自信源评分的高分条目（外部环境信号）">高分条目</label>
            <span className="val" style={{ color: 'var(--ink-soft)' }}>
              {topItems.map((i) => `· ${i.title.slice(0, 24)}（${i.score.total} 分）`).join('；')}
            </span>
          </div>
        )}
        {signals.length > 0 && (
          <div className="notice" style={{ marginTop: 'var(--sp-2)' }} role="status">
            <b>信号</b>：{signals.map((x) => x.message).join('；')}
          </div>
        )}
      </div>
    </div>
  )
}

/** ② 新建复盘：模板选择（M2 增加症状问诊路由器）；按历史使用频次排序，常用靠前 */
export function NewReview() {
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  // 历史频次：用过最多的模板排前面（稳定排序，未用过的保持定义顺序）
  const [usage, setUsage] = useState<Map<string, number>>(new Map())
  useEffect(() => {
    let live = true
    void listReviews().then((rs) => {
      if (!live) return
      const count = new Map<string, number>()
      for (const r of rs) count.set(r.templateId, (count.get(r.templateId) ?? 0) + 1)
      setUsage(count)
    })
    return () => {
      live = false
    }
  }, [])
  const sorted = [...TEMPLATES].sort(
    (a, b) => (usage.get(b.id) ?? 0) - (usage.get(a.id) ?? 0),
  )
  return (
    <div className="container content-wide">
      <header className="page-head">
        <div className="kicker">新建复盘</div>
        <h1>从哪一个场景开始？</h1>
        <p className="coach-say">
          选一张便利贴。个人模板现在就能用，团队与组织模板按里程碑逐步开放。
        </p>
      </header>

      <MaterialCard />

      {/* 宽幅双栏（回路覆盖）：主列场景引子与模板网格 + 右栏回路概览与流程 */}
      <div className="wide-grid">
        <div className="main-col" style={{ minWidth: 0 }}>

      {/* 场景故事引子（2026-11-10 用户反馈：缺场景与故事感，用户不知道什么时候用）——
          真实生活里的三个高频时刻，点了直达对应复盘 */}
      <div className="set-card" style={{ marginBottom: 'var(--sp-5)' }}>
        <h2>对号入座——哪个瞬间像你现在的样子？</h2>
        <div className="desc">复盘不是仪式。它是这些时刻里，顺手做的一件小事。</div>
        <div className="set-body" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--sp-2)' }}>
          {[
            {
              story: '这周过得稀里糊涂，会议、任务、琐事在脑子里搅成一团。周五晚上花 10 分钟，把它们理成「继续做 / 停止做 / 换个做法」。',
              label: '来一次周复盘 →',
              templateId: 'personal-weekly',
            },
            {
              story: '今天有件事卡在心里过不去。睡前 3 分钟写下来：发生了什么、为什么、明天改变哪一件小事。',
              label: '来一次日复盘 →',
              templateId: 'personal-daily',
            },
            {
              story: '项目刚收尾，团队气氛微妙。一场备好角色和议程的回顾会，不跑题、不追责，只找下次能改进的一件事。',
              label: '开一场团队回顾会 →',
              templateId: 'team-project',
            },
          ].map((s) => (
            <div key={s.templateId} style={{ display: 'flex', gap: 'var(--sp-3)', alignItems: 'center' }}>
              <span className="val" style={{ flex: 1, color: 'var(--ink-soft)', lineHeight: 1.7 }}>{s.story}</span>
              <button
                type="button"
                className="btn-ghost"
                style={{ flex: 'none', whiteSpace: 'nowrap' }}
                onClick={() => navigate(`/review/wizard?template=${s.templateId}`)}
              >
                {s.label}
              </button>
            </div>
          ))}
        </div>
      </div>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fill, minmax(250px, 1fr))',
          gap: 'var(--sp-4)',
        }}
      >
        {sorted.map((t) => (
          <StickyCard
            key={t.id}
            kind={KIND_BY_TYPE[t.type]}
            title={t.name}
            when={t.when}
            tagline={usage.get(t.id) ? `用过 ${usage.get(t.id)} 次 · ${t.tagline}` : t.tagline}
            onClick={() => {
              const note = searchParams.get('note') ?? ''
              const tail = note ? `&note=${encodeURIComponent(note)}` : ''
              navigate(t.mode === 'meeting' ? `/review/meeting?template=${t.id}` : `/review/wizard?template=${t.id}${tail}`)
            }}
          />
        ))}
      </div>
        </div>

        <aside className="wide-aside" aria-label="回顾概览">
          <div className="aside-card">
            <h3>怎么选</h3>
            <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--ink-soft)', lineHeight: 1.8 }}>
              日复盘/周复盘适合个人随手记；团队复盘适合有议程的回顾会；
              AAR/决策/目标复盘对应专项场景。不确定就从「日复盘」开始。
            </div>
          </div>
          <div className="aside-card">
            <h3>回路入口</h3>
            <div className="kv"><span>复盘档案</span><Link to="/review" style={{ fontSize: 'var(--fs-xs)', color: 'var(--accent-text)' }}>全部档案 →</Link></div>
            <div className="kv"><span>认知资产</span><Link to="/review/assets" style={{ fontSize: 'var(--fs-xs)', color: 'var(--accent-text)' }}>前往 →</Link></div>
            <div className="kv"><span>聚合分析</span><Link to="/review/analytics" style={{ fontSize: 'var(--fs-xs)', color: 'var(--accent-text)' }}>前往 →</Link></div>
          </div>
        </aside>
      </div>
    </div>
  )
}
