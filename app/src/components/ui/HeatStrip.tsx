import { useMemo } from 'react'
import { localDateOf } from '../../engine/datetime'
import type { TaskItem } from '../../types/models'

/**
 * 完成热力条（1.5 批习惯追踪，0.1.29 抽共享组件供首页/待办两处复用）：
 * 近 12 周（84 天）逐日完成次数，格子按周排列、颜色深浅表示当天完成的次数。
 * 完成事件两类都计（0.1.29 扩大数据源：只算循环任务 doneDates 会让内测期
 * 热力图永远不出现——用户实测 2026-12-18）：循环任务的 doneDates、
 * 非循环任务完成时的 closedAt（ISO 按本地日换算）。无任何完成记录返回 null。
 * 悬停给日期与次数，纯展示。样式复用 shell-widgets.css 的 .heat-* 全局类。
 */
export function HeatStrip({ tasks, today }: { tasks: TaskItem[]; today: string }) {
  const { cells, total } = useMemo(() => {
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
    return { cells, total: [...counts.values()].reduce((a, b) => a + b, 0) }
  }, [tasks, today])
  if (total === 0) return null
  const max = Math.max(...cells.map((c) => c.count), 1)
  const level = (n: number) => (n === 0 ? 0 : n === 1 ? 1 : Math.ceil((n / max) * 3))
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
