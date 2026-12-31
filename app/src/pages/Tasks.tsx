import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useTasks } from '../store/tasks'
import { useGoals } from '../store/goals'
import { todayLocal } from '../engine/datetime'
import { computeClosureRate } from '../engine/taskMetrics'
import { resolveLane } from '../engine/taskLane'
import { scheduleGroups, type ScheduleEntry } from '../engine/taskSchedule'
import { RECURRENCE_DAYS, RECURRENCE_LABEL, type RecurrenceInterval } from '../db/tasksRepo'
import { Icon } from '../components/shell/icons'
import { Select } from '../components/ui/Select'
import { DatePicker } from '../components/ui/DatePicker'
import { toast } from '../engine/toast'
import { confirmDialog } from '../engine/confirm'
import type { TaskItem, TaskLane, TaskOriginKind } from '../types/models'

const VIEW_KEY = 'pwork-tasks-view'

const ORIGIN_LABEL: Record<TaskOriginKind, string> = {
  review: '来源:复盘',
  note: '来源:速记',
  item: '来源:信息',
  manual: '来源:手动',
  'todo-file': '来源:项目',
}

/** 任务三分类（客观事实取代主观重要/紧急），命名沿用用户原话：一类/二类/三类 */
const LANE_META: Record<TaskLane, { name: string; rule: string }> = {
  1: { name: '一类 · 今天必须做', rule: '今天不完成，这件事的时间窗口直接消失（不可逆损失）' },
  2: { name: '二类 · 卡住别人的', rule: '缺我的输出，整件事卡住推进不了（非我不可）' },
  3: { name: '三类 · 可以绕开我', rule: '就算我不做，事情也能继续（可交人/可推迟/可删除）' },
}

/** 本地日期展示：相对词带具体日期（'看到截止日期'的主体——悬停 tooltip 没人会发现） */
function dueLabel(due: string | undefined, today: string): { text: string; over: boolean; soon: boolean } {  if (!due) return { text: '无期限', over: false, soon: false }
  const diff = Math.round((new Date(due + 'T12:00:00').getTime() - new Date(today + 'T12:00:00').getTime()) / 86_400_000)
  const d = new Date(due + 'T12:00:00')
  const date = `${d.getMonth() + 1}月${d.getDate()}日`
  if (diff === 0) return { text: `今天 · ${date}`, over: true, soon: false }
  if (diff === 1) return { text: `明天 · ${date}`, over: false, soon: true }
  if (diff < 0) return { text: `逾期 ${-diff} 天 · ${date}`, over: true, soon: false }
  return { text: `${date}`, over: false, soon: false }
}

/** 来源徽章 → 溯源跳转（时间视图按 origin 字段复用） */
function OriginBadge({ task }: { task: { origin?: TaskItem['origin'] } }) {
  const kind = task.origin?.kind ?? 'manual'
  const label = ORIGIN_LABEL[kind]
  // todo-file 的 refId 是文件路径（无处可跳）；手动来源没有 refId
  if (kind === 'manual' || kind === 'todo-file' || !task.origin?.refId) {
    return (
      <span className="origin" data-k={kind} title={kind === 'todo-file' ? '来自项目里的 TODO.md（从项目扫描待办）' : undefined}>
        {label}
      </span>
    )
  }
  const to =
    kind === 'review'
      ? `/review/archive/${task.origin.refId}`
      : kind === 'note'
        ? `/input/notes/${task.origin.refId}`
        : `/input/items?focus=${task.origin.refId}`
  return (
    <Link className="origin" data-k={kind} to={to} title="溯源">
      {label}
    </Link>
  )
}

export function Tasks() {
  const { tasks, stats, create, setStatus, postpone, remove, setLane, update, load, scanProjectTodos, loaded: tasksLoaded } = useTasks()
  const goals = useGoals((s) => s.goals)
  const [draft, setDraft] = useState('')
  const [scanBusy, setScanBusy] = useState(false)
  const [editingTaskId, setEditingTaskId] = useState<string | null>(null)
  const [editDraft, setEditDraft] = useState({ title: '', due: '', recurrence: '' })
  const [draftDue, setDraftDue] = useState('')
  const [draftRecurrence, setDraftRecurrence] = useState('')
  const [view, setView] = useState<'lanes' | 'schedule'>(() =>
    localStorage.getItem(VIEW_KEY) === 'schedule' ? 'schedule' : 'lanes',
  )
  const today = todayLocal()

  const startEdit = (t: TaskItem) => {
    setEditingTaskId(t.id)
    setEditDraft({ title: t.title, due: t.due ?? '', recurrence: t.recurrenceDays ? String(t.recurrenceDays) : '' })
  }

  const saveEdit = async (id: string) => {
    await update(id, {
      title: editDraft.title,
      due: editDraft.due,
      recurrenceDays: editDraft.recurrence ? (Number(editDraft.recurrence) as RecurrenceInterval) : null,
    })
    setEditingTaskId(null)
  }

  const switchView = (v: 'lanes' | 'schedule') => {
    setView(v)
    localStorage.setItem(VIEW_KEY, v)
  }

  // 手动扫描（首次会弹目录选择器——选你的项目根目录）
  const runScan = async () => {
    if (scanBusy) return
    setScanBusy(true)
    try {
      const r = await scanProjectTodos('manual')
      if (r.ok) {
        if (r.added > 0) {
          toast('ok', `扫描完成：从 ${r.projects} 个项目新进 ${r.added} 条待办${r.skipped ? `（跳过已存在的 ${r.skipped} 条）` : ''}`)
        } else {
          toast('info', `扫描完成：${r.projects} 个项目没有新的未完成项`)
        }
      } else if (r.reason === 'not-supported') {
        toast('error', '当前浏览器不支持目录授权——请用 Chrome/Edge 打开 http://127.0.0.1:5273 操作（局域网 IP 页面无此能力）')
      } else if (r.reason === 'no-root') {
        toast('info', '已取消选择目录')
      } else if (r.reason === 'invalid') {
        toast('error', '已保存的项目目录失效（被删除或浏览器收回授权）——再点一次重新选择')
      } else if (r.reason === 'denied') {
        toast('error', '目录授权被拒绝——浏览器地址栏左侧可重新允许，或再点一次重选')
      }
    } finally {
      setScanBusy(false)
    }
  }

  // 进入任务页即重载：归档/导入发生在其他模块，进场拿最新（跨模块无推送的兜底）；
  // 右栏「目标与节奏」需要目标列表，一并拉取
  useEffect(() => {
    void load()
    void useGoals.getState().load()
  }, [load])

  const laneLists = useMemo(() => {
    const byLane: Record<TaskLane, TaskItem[]> = { 1: [], 2: [], 3: [] }
    const closed: TaskItem[] = []
    for (const t of tasks) {
      const isClosed = t.status === 'done' || t.status === 'dropped'
      if (isClosed) {
        closed.push(t)
        continue
      }
      byLane[resolveLane(t, today)]!.push(t)
    }
    return { byLane, closed }
  }, [tasks, today])

  const submit = async () => {
    if (!draft.trim()) return
    await create({
      title: draft,
      due: draftDue || undefined,
      recurrenceDays: draftRecurrence ? (Number(draftRecurrence) as RecurrenceInterval) : undefined,
      origin: { kind: 'manual', refId: null },
    })
    setDraft('')
    setDraftDue('')
    setDraftRecurrence('')
  }

  const closedRate = computeClosureRate(stats.done, stats.total - stats.done)

  /**
   * 状态流转矩阵（待办/目标同一套规则）：
   *  - 复选框是唯一状态开关：进行中 → 勾选闭环；已结束（含搁置）→ 再点恢复为进行中
   *  - 分类下拉：手动选择后以手动为准，自动分诊不再覆盖
   *  - 搁置 = 这条不做了但留底（可恢复）；删除只在已结束区（软删除，备份可找回）
   */
  const renderRow = (t: TaskItem) => {
    const closed = t.status === 'done' || t.status === 'dropped'
    const d = dueLabel(t.due, today)
    const lane = resolveLane(t, today)

    /** 行内编辑态：标题 + 期限（创建后补填/改期的唯一入口） */
    if (editingTaskId === t.id) {
      return (
        <div key={t.id} className="task-row" data-testid="task-edit">
          <div className="task-row-body">
            <div className="task-row-top">
              <input
                className="input"
                style={{ flex: 1, minWidth: 0 }}
                value={editDraft.title}
                aria-label="任务标题"
                onChange={(e) => setEditDraft((s) => ({ ...s, title: e.target.value }))}
                onKeyDown={(e) => e.key === 'Enter' && void saveEdit(t.id)}
              />
              <DatePicker
                style={{ flex: 'none', width: 150 }}
                value={editDraft.due}
                placeholder="无期限"
                ariaLabel="任务期限"
                title="清空日期＝无期限"
                onChange={(v) => setEditDraft((s) => ({ ...s, due: v }))}
              />
              <Select
                style={{ flex: 'none' }}
                value={editDraft.recurrence}
                ariaLabel="任务重复间隔"
                title="重复间隔——完成后自动派生下一期（复盘行动项来源的任务不建议循环）"
                onChange={(v) => setEditDraft((s) => ({ ...s, recurrence: v }))}
                options={[{ value: '', label: '不重复' }, ...RECURRENCE_DAYS.map((d) => ({ value: String(d), label: RECURRENCE_LABEL[d] }))]}
              />
            </div>
            <div className="task-row-meta">
              <button type="button" className="mini-btn" onClick={() => void saveEdit(t.id)}>保存</button>
              <button type="button" className="mini-btn" onClick={() => setEditingTaskId(null)}>取消</button>
              <span className="sub" style={{ margin: 0 }}>清空日期＝无期限</span>
            </div>
          </div>
        </div>
      )
    }

    return (
      <div
        key={t.id}
        className="task-row task-row--editable"
        data-testid="task-row"
        data-status={t.status}
        role="button"
        tabIndex={0}
        aria-label={`编辑：${t.title}`}
        title="点击编辑标题与期限"
        onClick={() => startEdit(t)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            startEdit(t)
          }
        }}
      >
        <div
          className="checkbox"
          role="checkbox"
          tabIndex={0}
          aria-checked={t.status === 'done'}
          aria-label={closed ? `恢复为进行中：${t.title}` : `完成：${t.title}`}
          title={closed ? '恢复为进行中' : '标记完成'}
          onClick={(e) => {
            e.stopPropagation()
            void setStatus(t.id, closed ? 'todo' : 'done')
          }}
          onKeyDown={(e) => {
            if (e.key === ' ' || e.key === 'Enter') {
              e.preventDefault()
              e.stopPropagation()
              void setStatus(t.id, closed ? 'todo' : 'done')
            }
          }}
        >
          ✓
        </div>
        <div className="task-row-body">
          <div className="task-row-top">
            <div className="t-name">{t.title}</div>
            {closed ? (
              <span className={`status-badge${t.status === 'done' ? ' okb' : ' offb'}`}>
                {t.status === 'done' ? '已完成' : '已搁置'}
              </span>
            ) : (
              <span className={`t-due${d.over ? ' over' : d.soon ? ' soon' : ''}`} title={t.due ? `期限 ${t.due}` : undefined}>
                {d.text}
              </span>
            )}
          </div>
          <div className="task-row-meta">
            {/* 来源徽章贴标题下（元数据行）；已结束行复用同位置 */}
            {!closed && <OriginBadge task={t} />}
            {t.recurrenceDays && (
              <span
                className="tagchip"
                title={`每${RECURRENCE_LABEL[t.recurrenceDays]}循环：完成后自动派生下一期（从完成日算起）`}
              >
                <Icon name="repeat" size={12} /> {RECURRENCE_LABEL[t.recurrenceDays]}循环 · 已完成 {(t.doneDates ?? []).length} 次
              </span>
            )}
            {closed ? (
              <>
                <OriginBadge task={t} />
                <span className="meta-spacer" />
                <button
                  type="button"
                  className="mini-btn danger"
                  title="从列表移除（软删除，导出备份中仍可找回）"
                  onClick={(e) => {
                    e.stopPropagation()
                    void confirmDialog({ title: '从列表移除这条待办？', body: '可从备份找回。', danger: true, confirmLabel: '移除' }).then((ok) => { if (ok) void remove(t.id) })
                  }}
                >
                  删除
                </button>
              </>
            ) : (
              <>
                <Select
                  className="lane-select"
                  testId="lane-select"
                  value={String(lane)}
                  ariaLabel={`调整分类：${t.title}`}
                  title="调整分类（选定后以手动为准）"
                  onChange={(v) => void setLane(t.id, Number(v) as TaskLane)}
                  options={[
                    { value: '1', label: '一类 · 今天必须做' },
                    { value: '2', label: '二类 · 卡住别人的' },
                    { value: '3', label: '三类 · 可以绕开我' },
                  ]}
                />
                {/* 处理按钮一行两个；编辑入口=点击卡片任意空白处进入 */}
                <span className="ops-left" onClick={(e) => e.stopPropagation()}>
                  <button type="button" className="mini-btn" title="期限顺延 7 天" onClick={() => void postpone(t.id, 7)}>
                    推迟
                  </button>
                  <button
                    type="button"
                    className="mini-btn"
                    title="这条待办不做了——移入「已结束」留底，随时可恢复"
                    onClick={() => void setStatus(t.id, 'dropped')}
                  >
                    搁置
                  </button>
                </span>
              </>
            )}
          </div>
        </div>
      </div>
    )
  }

  const renderLaneSection = (lane: TaskLane) => {
    const meta = LANE_META[lane]
    const list = laneLists.byLane[lane]
    return (
      <div className="lane-col" data-lane={lane}>
        <h3 style={{ fontSize: 'var(--fs-md)', margin: '0 0 var(--sp-2)' }} title={meta.rule}>
          <span className="lane-dot" aria-hidden />
          {meta.name}
          <span className="lane-count">{list.length}</span>
        </h3>
        <div className="task-card">
          {list.length === 0 ? (
            <div style={{ padding: 'var(--sp-3) var(--sp-4)', color: 'var(--ink-faint)', fontSize: 'var(--fs-sm)' }}>
              {tasksLoaded ? '（无）' : '正在读取待办…'}
            </div>
          ) : (
            list.map((t) => renderRow(t))
          )}
        </div>
      </div>
    )
  }

  const doneClosed = laneLists.closed.filter((t) => t.status === 'done').length
  const droppedClosed = laneLists.closed.length - doneClosed

  /** 时间视图条目行：待办可勾选完成；目标带徽章跳目标页。改期/搁置回分诊视图操作 */
  const renderScheduleEntry = (e: ScheduleEntry) => {
    if (e.kind === 'goal') {
      const diff = Math.round(
        (new Date(e.due + 'T12:00:00').getTime() - new Date(today + 'T12:00:00').getTime()) / 86_400_000,
      )
      return (
        <Link key={e.id} to="/goals" className="task-row" style={{ textDecoration: 'none' }} data-testid="sched-goal">
          <span aria-hidden style={{ display: 'inline-flex', alignItems: 'center', color: 'var(--accent-text)', flex: 'none' }}>
            <Icon name="goals" size={18} />
          </span>
          <div className="task-row-body">
            <div className="task-row-top">
              <div className="t-name">{e.title}</div>
              <span className={`t-due${diff < 0 ? ' over' : diff <= 2 ? ' soon' : ''}`}>
                {diff < 0 ? `逾期 ${-diff} 天 · ${e.due.slice(5).replace('-', '月')}日` : diff === 0 ? `今天到期 · ${e.due}` : `${e.due} · ${diff} 天后`}
              </span>
            </div>
            <div className="task-row-meta">
              <span className="origin" data-k="goal">目标</span>
            </div>
          </div>
        </Link>
      )
    }
    return (
      <div key={e.id} className="task-row">
        <div
          className="checkbox"
          role="checkbox"
          tabIndex={0}
          aria-checked={false}
          aria-label={`完成：${e.title}`}
          title="标记完成"
          onClick={() => void setStatus(e.id, 'done')}
          onKeyDown={(ev) => {
            if (ev.key === ' ' || ev.key === 'Enter') {
              ev.preventDefault()
              void setStatus(e.id, 'done')
            }
          }}
        >
          ✓
        </div>
        <div className="task-row-body">
          <div className="task-row-top">
            <div className="t-name" title={e.title}>{e.title}</div>
            {e.overDays != null && <span className="t-due over">逾期 {e.overDays} 天</span>}
          </div>
          <div className="task-row-meta">
            <OriginBadge task={{ origin: e.origin }} />
          </div>
        </div>
      </div>
    )
  }

  const groups = useMemo(() => scheduleGroups(tasks, goals), [tasks, goals])

  // 右栏统计行点击定位（2026-12-25 用户拍板，与信源页异常定位同模式）：
  // 切视图等渲染完成后滚动到目标区——今天组（data-sched-key=日期）或已结束区（data-closed-section）
  const jumpToToday = () => {
    switchView('schedule')
    requestAnimationFrame(() => requestAnimationFrame(() => {
      document.querySelector(`[data-sched-key="${today}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    }))
  }
  const jumpToClosed = () => {
    switchView('lanes')
    requestAnimationFrame(() => requestAnimationFrame(() => {
      document.querySelector('[data-closed-section]')?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    }))
  }

  // 右栏「目标与节奏」：进行中目标（title+最近进度快照+期限）——目标是文本型进度，
  // 不造百分比条；到期节奏用 store 的 DueStats（今天/本周/进行中/已完成）
  const activeGoals = useMemo(() => goals.filter((g) => g.status === 'active'), [goals])

  return (
    <section className="content-wide">
      <div className="page-head">
        <h1>待办</h1>
        <span className="sub">勾选＝完成，再点＝恢复 · 分类在行内下拉里改 · 不做了点「搁置」留底，彻底清除在已结束区</span>
        {/* 窄屏右栏隐藏时的信息兜底（宽屏在右栏「到期节奏」卡，only-narrow 避免重复显示） */}
        <span className="sub only-narrow" style={{ color: 'var(--ink-faint)' }}>
          今天 {stats.today} · 本周 {stats.week} · 进行中 {stats.open}
        </span>
        <div className="right">
          <button type="button" className="btn-ghost" disabled={scanBusy} onClick={() => void runScan()} data-testid="scan-todos">
            {scanBusy ? '扫描中…' : '从项目扫描待办'}
          </button>
        </div>
      </div>

      <div className="quick-add" data-testid="quick-add">
        <span className="qa-plus" aria-hidden>＋</span>
        <input
          placeholder="想到什么要做的，一句话记下，回车添加"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && void submit()}
          aria-label="新任务标题"
        />
        <DatePicker
          style={{ flex: 'none', width: 140 }}
          value={draftDue}
          placeholder="期限"
          ariaLabel="新任务期限（可选）"
          title="期限（可选）——填了会进按日期视图"
          onChange={(v) => setDraftDue(v)}
        />
        <Select
          style={{ flex: 'none' }}
          value={draftRecurrence}
          ariaLabel="新任务重复间隔（可选）"
          title="重复间隔（可选）——完成后自动派生下一期，从完成日算起"
          onChange={(v) => setDraftRecurrence(v)}
          options={[{ value: '', label: '不重复' }, ...RECURRENCE_DAYS.map((d) => ({ value: String(d), label: RECURRENCE_LABEL[d] }))]}
        />
        <span className="qa-hint"><kbd>↵</kbd> 添加</span>
      </div>

      {/* 允许折行：窄屏（≤768px）下「按日期」的说明文字折到分段控件下一行，不再横向挤压 */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--sp-2)', rowGap: 'var(--sp-1)', flexWrap: 'wrap', marginBottom: 'var(--sp-3)' }}>
        <div className="radio" role="radiogroup" aria-label="查看方式">
          <button type="button" className={view === 'lanes' ? 'on' : ''} onClick={() => switchView('lanes')} aria-pressed={view === 'lanes'}>
            按分诊
          </button>
          <button type="button" className={view === 'schedule' ? 'on' : ''} onClick={() => switchView('schedule')} aria-pressed={view === 'schedule'} data-testid="view-schedule">
            按日期
          </button>
        </div>
        {view === 'schedule' && (
          <span className="sub" style={{ margin: 0 }}>到期待办与目标按日排布 · 勾选即完成 · 改期与搁置请切回按分诊</span>
        )}
      </div>

      {/* 宽幅双栏：主列 lanes/时间视图 + 右栏目标与节奏（≥1440；窄屏右栏整体隐藏） */}
      <div className="wide-grid">
        <div className="main-col" style={{ minWidth: 0 }}>
      {view === 'lanes' ? (
        <>
          <div className="lanes-grid">
            {renderLaneSection(1)}
            {renderLaneSection(2)}
            {renderLaneSection(3)}
          </div>

          {laneLists.closed.length > 0 && (
            <>
              <div data-closed-section style={{ display: 'flex', alignItems: 'baseline', gap: 'var(--sp-2)', margin: 'var(--sp-4) 0 var(--sp-2)' }}>
                <h3 style={{ fontSize: 'var(--fs-md)', margin: 0 }}>
                  已结束
                  <span className="lane-count">
                    {doneClosed} 完成 · {droppedClosed} 搁置
                  </span>
                </h3>
                <span className="sub">点复选框可恢复为进行中</span>
              </div>
              <div className="task-card">
                {laneLists.closed.map((t) => renderRow(t))}
              </div>
            </>
          )}
        </>
      ) : (
        <div data-testid="schedule-view">
          {groups.length === 0 ? (
            <div className="task-card" style={{ padding: 'var(--sp-5)', textAlign: 'center', color: 'var(--ink-faint)', fontSize: 'var(--fs-sm)' }}>
              没有带期限的待办或目标——在添加时填期限，或到目标页给目标设期限，就会出现在这里。
            </div>
          ) : (
            groups.map((g) => (
              <div key={g.key} className="sched-group" data-sched-key={g.key}>
                <div className={`sched-head${g.tone === 'over' ? ' over' : g.tone === 'today' ? ' today' : ''}`}>
                  {g.label}
                  <span className="lane-count">{g.entries.length}</span>
                </div>
                <div className="task-card">
                  {g.entries.map(renderScheduleEntry)}
                </div>
              </div>
            ))
          )}
        </div>
      )}
        </div>

        <aside className="wide-aside" aria-label="目标与节奏">
          {/* 待办概览（2026-12-25 用户拍板右栏点击定位批）：总完成率从主列底部孤行归位此处，
              与进行中/已完成同卡分层；点击定位=切视图+滚动到对应区 */}
          <div className="aside-card">
            <h3>待办概览</h3>
            <div className="kv click" role="button" tabIndex={0} aria-label={`查看已结束区（完成率 ${closedRate}%）`} onClick={jumpToClosed} onKeyDown={(e) => { if (e.key === 'Enter') jumpToClosed() }}>
              <span>总完成率</span><span><b>{closedRate}%（{stats.done}/{stats.total}）</b><span className="arrow"> →</span></span>
            </div>
            <div className="kv click" role="button" tabIndex={0} aria-label={`查看进行中 ${stats.open} 个`} onClick={() => switchView('lanes')} onKeyDown={(e) => { if (e.key === 'Enter') switchView('lanes') }}>
              <span>进行中</span><span><b>{stats.open} 个</b><span className="arrow"> →</span></span>
            </div>
            <div className="kv click" role="button" tabIndex={0} aria-label={`查看已完成 ${stats.done} 个`} onClick={jumpToClosed} onKeyDown={(e) => { if (e.key === 'Enter') jumpToClosed() }}>
              <span>已完成</span><span><b>{stats.done} 个</b><span className="arrow"> →</span></span>
            </div>
          </div>

          <div className="aside-card">
            <h3>进行中目标</h3>
            {activeGoals.length === 0 ? (
              <div className="kv"><span>还没有进行中的目标</span><Link to="/goals">去立一个 →</Link></div>
            ) : (
              activeGoals.map((g) => (
                <div key={g.id} style={{ padding: 'var(--sp-1) 0', borderBottom: '1px dashed var(--line)' }}>
                  <div style={{ fontSize: 'var(--fs-sm)', fontWeight: 600 }}>{g.title}</div>
                  {g.progressNote && <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--ink-soft)', marginTop: 2 }}>{g.progressNote}</div>}
                  {g.due && <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--ink-faint)', marginTop: 2 }}>期限 {g.due}</div>}
                </div>
              ))
            )}
          </div>

          <div className="aside-card">
            <h3>到期节奏</h3>
            <div className="kv click" role="button" tabIndex={0} aria-label={`按日期查看今天到期的 ${stats.today} 个`} onClick={jumpToToday} onKeyDown={(e) => { if (e.key === 'Enter') jumpToToday() }}>
              <span>今天到期</span><span><b>{stats.today} 个</b><span className="arrow"> →</span></span>
            </div>
            <div className="kv click" role="button" tabIndex={0} aria-label={`按日期查看本周内到期的 ${stats.week} 个`} onClick={() => switchView('schedule')} onKeyDown={(e) => { if (e.key === 'Enter') switchView('schedule') }}>
              <span>本周内</span><span><b>{stats.week} 个</b><span className="arrow"> →</span></span>
            </div>
          </div>
        </aside>
      </div>
    </section>
  )
}
