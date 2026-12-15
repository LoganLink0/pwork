import { useEffect, useRef, useState } from 'react'

/**
 * 自绘下拉（0.1.29 统一组件批）：替换原生 <select>——原生箭头与弹出菜单无法样式化，
 * 与整体视觉相背。触发器=按钮+自绘箭头；浮层=列表（Esc/点外关闭，上下键高亮，Enter 选）。
 * 全交互 stopPropagation（行内使用时不触发父级行为，如任务行的行点击）。
 */

export interface SelectOption {
  value: string
  label: string
}

interface Props {
  value: string
  onChange: (v: string) => void
  options: SelectOption[]
  ariaLabel: string
  title?: string
  className?: string
  style?: React.CSSProperties
  testId?: string
}

export function Select({ value, onChange, options, ariaLabel, title, className, style, testId }: Props) {
  const [open, setOpen] = useState(false)
  const [hi, setHi] = useState(-1)
  const rootRef = useRef<HTMLDivElement>(null)
  const idx = options.findIndex((o) => o.value === value)
  const current = options[idx]

  useEffect(() => {
    if (!open) return
    const onDoc = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDoc)
    return () => document.removeEventListener('mousedown', onDoc)
  }, [open])

  const commit = (v: string) => {
    onChange(v)
    setOpen(false)
  }

  return (
    <div ref={rootRef} className={`ui-select${className ? ` ${className}` : ''}`} style={style} onClick={(e) => e.stopPropagation()}>
      <button
        type="button"
        className="ui-select-trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        title={title}
        data-testid={testId}
        data-value={value}
        onClick={() => {
          setHi(idx)
          setOpen((v) => !v)
        }}
        onKeyDown={(e) => {
          if (!open && (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown')) {
            e.preventDefault()
            setHi(idx)
            setOpen(true)
            return
          }
          if (!open) return
          if (e.key === 'Escape') {
            e.preventDefault()
            setOpen(false)
          } else if (e.key === 'ArrowDown') {
            e.preventDefault()
            setHi((h) => Math.min(h + 1, options.length - 1))
          } else if (e.key === 'ArrowUp') {
            e.preventDefault()
            setHi((h) => Math.max(h - 1, 0))
          } else if (e.key === 'Enter' && hi >= 0) {
            e.preventDefault()
            commit(options[hi].value)
          }
        }}
      >
        <span className="ui-select-value">{current?.label ?? value}</span>
        <span className="ui-select-caret" aria-hidden />
      </button>
      {open && (
        <div className="ui-select-pop" role="listbox" aria-label={ariaLabel}>
          {options.map((o, i) => (
            <button
              key={o.value}
              type="button"
              role="option"
              aria-selected={o.value === value}
              className={`ui-select-opt${o.value === value ? ' on' : ''}${i === hi ? ' hi' : ''}`}
              onMouseEnter={() => setHi(i)}
              onClick={() => commit(o.value)}
            >
              {o.label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
