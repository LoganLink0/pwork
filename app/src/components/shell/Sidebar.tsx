import { useEffect, useState } from 'react'
import { NavLink, useNavigate } from 'react-router-dom'
import { MODULE_NAV, WORKSPACE_NAV } from '../../content/nav'
import { Icon } from './icons'
import { useNotes } from '../../store/notes'
import { useCollect } from '../../store/collect'
import { useTasks } from '../../store/tasks'
import { useUi } from '../../store/ui'
import { useUpdateStore } from '../../store/update'
import type { ThemePref } from '../../engine/appearance'

const OPEN_KEY = 'pwork-nav-open'

/** 主题三态（分段控件展示顺序：暗色 / 跟随系统 / 明亮） */
const THEMES: { pref: ThemePref; icon: string; label: string }[] = [
  { pref: 'dark', icon: 'moon', label: '暗色' },
  { pref: 'auto', icon: 'appearance', label: '跟随系统' },
  { pref: 'light', icon: 'sun', label: '明亮' },
]

function loadOpen(): Record<string, boolean> {
  try {
    const v = localStorage.getItem(OPEN_KEY)
    // 没存过折叠状态 = 新档案：模块分组默认收起（新用户首屏只看工作区与固定入口，
    // 展开哪组自己点——渐进披露，2026-12-31 用户视角整改）；点开会写入本键并记忆
    return v ? (JSON.parse(v) as Record<string, boolean>) : { input: false, review: false }
  } catch {
    return {}
  }
}

/** 侧边栏（PRD §4.1）：工作区横切面 + 四模块分组；占位模块置灰可点开 */
export function Sidebar() {
  const noteCount = useNotes((s) => s.notes.length)
  const sourceCount = useCollect((s) => s.sources.filter((src) => src.active).length)
  const todayDue = useTasks((s) => s.stats.today)
  const theme = useUi((s) => s.theme)
  // 更新徽标（UX 批·P1）：有新版时版本号位变「可更新」按钮，点击弹更新层；无新版=普通版本号
  const navigate = useNavigate()
  const updState = useUpdateStore((s) => s.state)
  const setModalOpen = useUpdateStore((s) => s.setModalOpen)
  const updateAvailable = updState.phase === 'available'
  const version = updState.phase === 'available' ? updState.version : __APP_VERSION__
  const setTheme = useUi((s) => s.setTheme)
  const [open, setOpen] = useState<Record<string, boolean>>(() => loadOpen())

  const countOf = (from: 'notes' | 'sources' | undefined): number | null => {
    if (from === 'notes') return noteCount || null
    if (from === 'sources') return sourceCount || null
    return null
  }

  useEffect(() => {
    localStorage.setItem(OPEN_KEY, JSON.stringify(open))
  }, [open])

  const toggle = (key: string) =>
    setOpen((o) => ({ ...o, [key]: !(o[key] ?? true) }))

  return (
    <aside className="sidebar" aria-label="主导航">
      <NavLink to="/" className="logo">
        <img className="mark" src="/favicon.svg" alt="" width={22} height={22} />
        PWORK <span className="sub">个人工作台</span>
      </NavLink>

      <div className="nav-group">工作区</div>
      {WORKSPACE_NAV.map((item) => (
        <NavLink
          key={item.to}
          to={item.to}
          end={item.end}
          className={({ isActive }) => `nav-item ${item.mark}${isActive ? ' active' : ''}`}
        >
          <span className="ico" aria-hidden><Icon name={item.icon} /></span>
          {item.label}
          {item.to === '/tasks' && todayDue > 0 && <span className="cnt tnum">{todayDue}</span>}
        </NavLink>
      ))}

      <div className="nav-group">模块</div>
        {MODULE_NAV.map((mod) =>
          mod.children ? (
            <div key={mod.key}>
              <button
                type="button"
                className={`nav-item ${mod.mark}`}
                aria-expanded={open[mod.key] ?? true}
                onClick={() => toggle(mod.key)}
              >
                <span className="ico" aria-hidden><Icon name={mod.icon} /></span>
                <b style={{ fontWeight: 600 }}>{mod.label}</b>
                <span className="fold" aria-hidden><Icon name="chevronDown" size={14} /></span>
              </button>
            {(open[mod.key] ?? true) && (
              <nav className="nav-sub" aria-label={mod.label}>
                {mod.children.map((child) => (
                  <NavLink
                    key={child.to}
                    to={child.to}
                    end
                    className={({ isActive }) => `nav-item ${mod.mark}${isActive ? ' active' : ''}`}
                  >
                    <span className="ico" aria-hidden><Icon name={child.icon} /></span>
                    {child.label}
                    {child.countFrom && countOf(child.countFrom) !== null && (
                      <span className="cnt tnum">{countOf(child.countFrom)}</span>
                    )}
                  </NavLink>
                ))}
              </nav>
            )}
          </div>
        ) : (
          <NavLink
            key={mod.key}
            to={mod.to ?? '/'}
            className={`nav-item ${mod.mark}`}
          >
            <span className="ico" aria-hidden><Icon name={mod.icon} /></span>
            {mod.label}
          </NavLink>
        ),
      )}

      <div className="spacer" />
      <NavLink to="/help" className={({ isActive }) => `nav-item mark-workspace${isActive ? ' active' : ''}`}>
        <span className="ico" aria-hidden><Icon name="helpCircle" /></span>
        帮助
      </NavLink>
      <NavLink to="/settings" className={({ isActive }) => `nav-item mark-workspace${isActive ? ' active' : ''}`}>
        <span className="ico" aria-hidden><Icon name="settings" /></span>
        设置
      </NavLink>
      <div className="theme-seg" role="group" aria-label="视觉主题">
        {THEMES.map((t) => (
          <button
            key={t.pref}
            type="button"
            className={theme === t.pref ? 'on' : ''}
            aria-pressed={theme === t.pref}
            title={`主题：${t.label}`}
            aria-label={`主题：${t.label}`}
            onClick={() => setTheme(t.pref)}
          >
            <Icon name={t.icon} size={15} />
          </button>
        ))}
      </div>
      <div className="foot">
        <div className="foot-row">
          <button
            type="button"
            className="ver-btn"
            title={updateAvailable ? `新版本 v${version} 可更新——点击查看` : '检查更新在 设置 → 关于'}
            aria-label={updateAvailable ? `新版本 v${version} 可更新，点击查看` : `当前版本 v${__APP_VERSION__}`}
            onClick={() => {
              if (updateAvailable) setModalOpen(true)
              else navigate('/settings')
            }}
          >
            {updateAvailable ? <><b className="ver-new">v{version} 可更新</b><span className="arrow">→</span></> : <span>v{__APP_VERSION__} · 内测中</span>}
          </button>
          <a
            className="gh-foot"
            href="https://github.com/LoganLink0/pwork"
            target="_blank"
            rel="noreferrer noopener"
            title="GitHub 开源仓库"
            aria-label="GitHub 开源仓库"
          >
            <Icon name="github" size={14} />
          </a>
        </div>
      </div>
    </aside>
  )
}
