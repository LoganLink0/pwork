import { useMemo } from 'react'
import { localDateOf } from '../../engine/datetime'
import type { TaskItem } from '../../types/models'

/**
 * 完成热力条（1.5 批习惯追踪，0.1.29 抽共享组件供首页/待办两处复用）：
 * 近 12 周（84 天）逐日完成次数，格子按周排列、颜色深浅表示当天完成的次数。
 * 完成事件两类都计（0.1.29 扩大数据源：只算循环任务 doneDates 会让内测期
 * 热力图永远不出现——用户实测 2026-12-18）：循环任务的 doneDates、
 * 非循环任务完成时的 closedAt（ISO 按本地日换算）。无完成记录时：card 形态显示空态
 * 引导（两卡常显修订 2026-12-21），其余形态返回 null。
 * 悬停给日期与次数，纯展示。样式复用 shell-widgets.css 的 .heat-* 全局类。
 *
 * variant="card"（0.1.29 首页专用，用户指认小条塞全宽区块=没做设计 2026-12-18）：
 * 卡片化大形态——左侧大号统计（总次数大字+本周/连续天数），右侧 24px 大格热力图，
 * 撑满所在区块宽度。
 */
export function HeatStrip({ tasks, today, variant }: { tasks: TaskItem[]; today: string; variant?: 'card' }) {
  const { cells, total, weekTotal, streak } = useMemo(() => {
    const counts = new Map<string, number>()
    for (const t of tasks) {
      for (const d of t.doneDates ?? []) counts.set(d, (counts.get(d) ?? 0) + 1)
      // 非循环任务完成：closedAt（终态时间戳）按本地日计入
      if (t.status === 'done' && t.closedAt) {
        const day = localDateOf(t.closedAt)
        counts.set(day, (counts.get(day) ?? 0) + 1)
      }
    }
    const base = new Date(today + 'T12:00:00')
    const cells: { day: string; count: number }[] = []
    for (let i = 83; i >= 0; i--) {
      const dt = new Date(base)
      dt.setDate(base.getDate() - i)
      const p = (n: number) => String(n).padStart(2, '0')
      const day = `${dt.getFullYear()}-${p(dt.getMonth() + 1)}-${p(dt.getDate())}`
      cells.push({ day, count: counts.get(day) ?? 0 })
    }
    const total = [...counts.values()].reduce((a, b) => a + b, 0)
    // 本周（最近 7 天）完成次数
    const weekTotal = cells.slice(-7).reduce((a, c) => a + c.count, 0)
    // 连续天数：从今天往回数连续非零日（今天为零则从昨天起算）
    let streak = 0
    for (let i = cells.length - 1; i >= 0; i--) {
      if ((cells[i]?.count ?? 0) > 0) streak += 1
      else if (i !== cells.length - 1) break
    }
    return { cells, total, weekTotal, streak }
  }, [tasks, today])
  if (total === 0 && variant === 'card') {
    // 两卡常显修订（用户指认隐藏后右侧空洞 2026-12-21）：无完成记录时显示空态引导，
    // 与「今天的速记」空态同款样式（.home-side-empty），不再整卡隐藏
    return (
      <div className="heat-card" data-testid="habit-heat" aria-label="近 12 周循环完成记录">
        <div className="home-side-empty">还没有完成记录——去待办勾掉一件事，这里会长出你的节奏。</div>
      </div>
    )
  }
  if (total === 0) return null
  const max = Math.max(...cells.map((c) => c.count), 1)
  const level = (n: number) => (n === 0 ? 0 : n === 1 ? 1 : Math.ceil((n / max) * 3))

  if (variant === 'card') {
    return (
      <div className="heat-card" data-testid="habit-heat" aria-label="近 12 周循环完成记录">
        <div className="heat-card-stats">
          <div className="heat-big">
            {total}
            <span className="heat-big-unit">次完成</span>
          </div>
          <div className="heat-meta">近 12 周 · 本周 {weekTotal} 次 · 连续 {streak} 天</div>
        </div>
        {/* 容器用独立类 heat-card-strip（不叠加基础 .heat-strip——两个样式表的行高
            互相覆盖曾把格子压成纵向叠压）；格子的三级深浅色沿用 .heat-cell.heat-N 规则，
            尺寸由本容器作用域覆盖 */}
        <div className="heat-card-strip">
          {cells.map((c) => (
            <span
              key={c.day}
              className={`heat-cell heat-${level(c.count)}`}
              title={`${c.day}${c.count > 0 ? ` · 完成 ${c.count} 次` : ''}`}
            />
          ))}
        </div>
      </div>
    )
  }

  return (
    <div className="heat-wrap" data-testid="habit-heat" aria-label="近 12 周循环完成记录">
      <span className="heat-label">近 12 周完成 {total} 次</span>
      <div className="heat-strip">
        {cells.map((c) => (
          <span
            key={c.day}
            className={`heat-cell heat-${level(c.count)}`}
            title={`${c.day}${c.count > 0 ? ` · 完成 ${c.count} 次` : ''}`}
          />
        ))}
      </div>
    </div>
  )
}
