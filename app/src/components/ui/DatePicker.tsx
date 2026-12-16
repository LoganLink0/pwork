import { useEffect, useRef, useState } from 'react'

/**
 * 自绘日期选择（0.1.29 统一组件批）：替换原生 <input type="date">——原生日历图标与
 * 弹出日历无法样式化，与整体视觉相背。触发器=按钮显示 YYYY/MM/DD；弹层=月历
 * （‹ › 翻月、周一起始、今天/清除快捷）。value 形态与原 date input 一致：'YYYY-MM-DD'，空串=未设。
 */

interface Props {
  value: string
  onChange: (v: string) => void
  /** 未设值时触发器显示的占位文案 */
  placeholder: string
  ariaLabel: string
  title?: string
  style?: React.CSSProperties
  /** 无值时也允许一键清除的语义保留（有值时才显示清除键） */
  clearable?: boolean
}

/** 本地当天的 YYYY-MM-DD */
function todayStr(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** 周一起始的月历格（null=前置空白） */
function monthGrid(year: number, month: number): (number | null)[] {
  const startWeekday = (new Date(year, month, 1).getDay() + 6) % 7
  const days = new Date(year, month + 1, 0).getDate()
  const cells: (number | null)[] = Array(startWeekday).fill(null)
  for (let d = 1; d <= days; d++) cells.push(d)
  while (cells.length % 7 !== 0) cells.push(null)
  return cells
}

const WEEK = ['一', '二', '三', '四', '五', '六', '日']

export function DatePicker({ value, onChange, placeholder, ariaLabel, title, style }: Props) {
  const [open, setOpen] = useState(false)
  const [view, setView] = useState(() => {
    const base = value ? new Date(`${value}T00:00:00`) : new Date()
    return { y: base.getFullYear(), m: base.getMonth() }
  })
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onDoc = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDoc)
    return () => document.removeEventListener('mousedown', onDoc)
  }, [open])

  const openWith = () => {
    const base = value ? new Date(`${value}T00:00:00`) : new Date()
    setView({ y: base.getFullYear(), m: base.getMonth() })
    setOpen((v) => !v)
  }

  const pick = (d: number) => {
    onChange(`${view.y}-${String(view.m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`)
    setOpen(false)
  }

  const cells = monthGrid(view.y, view.m)
  const today = todayStr()

  return (
    <div ref={rootRef} className="ui-select" style={style} onClick={(e) => e.stopPropagation()}>
      <button
        type="button"
        className={`ui-select-trigger${value ? '' : ' ui-select-empty'}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={ariaLabel}
        title={title}
        onClick={openWith}
      >
        <span className="ui-select-value">{value ? value.replace(/-/g, '/') : placeholder}</span>
        <svg className="ui-select-caret" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
          <rect x="3" y="5" width="18" height="16" rx="2" />
          <path d="M8 3v4M16 3v4M3 10h18" />
        </svg>
      </button>
      {open && (
        <div className="ui-date-pop" role="dialog" aria-label={ariaLabel}>
          <div className="ui-date-head">
            <button type="button" className="ui-date-nav" aria-label="上一月" onClick={() => setView((v) => (v.m === 0 ? { y: v.y - 1, m: 11 } : { y: v.y, m: v.m - 1 }))}>‹</button>
            <span className="ui-date-title">{view.y}年{view.m + 1}月</span>
            <button type="button" className="ui-date-nav" aria-label="下一月" onClick={() => setView((v) => (v.m === 11 ? { y: v.y + 1, m: 0 } : { y: v.y, m: v.m + 1 }))}>›</button>
          </div>
          <div className="ui-date-grid">
            {WEEK.map((w) => (
              <span key={w} className="ui-date-week">{w}</span>
            ))}
            {cells.map((d, i) =>
              d === null ? (
                <span key={`b${i}`} />
              ) : (
                <button
                  key={d}
                  type="button"
                  className={`ui-date-day${value === `${view.y}-${String(view.m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}` ? ' on' : ''}${today === `${view.y}-${String(view.m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}` ? ' today' : ''}`}
                  onClick={() => pick(d)}
                >
                  {d}
                </button>
              ),
            )}
          </div>
          <div className="ui-date-foot">
            <button type="button" className="ui-date-quick" onClick={() => { onChange(today); setOpen(false) }}>今天</button>
            {value && (
              <button type="button" className="ui-date-quick" onClick={() => { onChange(''); setOpen(false) }}>清除</button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
