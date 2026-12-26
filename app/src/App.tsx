import { Suspense, lazy, useEffect, useRef, useState, type ReactNode } from 'react'
import { HashRouter, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { Sidebar } from './components/shell/Sidebar'
import { Topbar } from './components/shell/Topbar'
import { BottomNav } from './components/shell/BottomNav'
import { MobileSubTabs } from './components/shell/MobileSubTabs'
import { CommandPalette } from './components/shell/CommandPalette'
import { QuickNote } from './components/shell/QuickNote'
import { isDesktopApp } from './engine/platform'
import { invoke as tauriInvoke } from '@tauri-apps/api/core'
import { listen as tauriListen } from '@tauri-apps/api/event'
import { pushFromEvent, clipHistoryEnabled } from './engine/clipHistory'
import { ClipHistoryWindow } from './components/shell/ClipHistoryWindow'
import { useUi } from './store/ui'
import { useUpdateStore } from './store/update'
import { UpdateModal } from './components/shell/UpdateModal'
import { readText } from '@tauri-apps/plugin-clipboard-manager'
import { GlobalShortcuts } from './components/shell/GlobalShortcuts'
import { PAGE_REGISTRY } from './registry'
import { useNotes } from './store/notes'
import { useCollect } from './store/collect'
import { useTasks } from './store/tasks'
import { useGoals } from './store/goals'
import { track, recordError } from './engine/errorLog'
import { runAutoBackupIfDue } from './engine/autoBackup'
import { applySourceCredit } from './modules/input/engine/sourceCredit'
import { autoRefreshInterestProfile } from './modules/input/engine/interestProfile'
import { requestPersistence } from './engine/storageHealth'
import { runStartupHealthCheck, recoveryGuidance } from './engine/dbHealth'
import { runMutationGuard, holdUntilGuardSettled, type GuardResult } from './engine/dbGuard'
import type { RecurrenceInterval } from './db/tasksRepo'
import { runStartupNotifiesFromDb, notifyDigestReady, sendSystemNotify } from './engine/notify'
import { loadKeybinds } from './engine/keybinds'
import { MigrationModal } from './components/shell/MigrationModal'
import { DbGuardModal } from './components/shell/DbGuardModal'
import { storageReady } from './db/schema'
import { cloudConfigured, syncFromCloud } from './db/cloudSync'
import { loadSyncConfig, saveSyncConfig, syncNow } from './db/syncRecords'
import { toast } from './engine/toast'
import { useNotifyHub } from './engine/notifyCenter'
import { actionById, wheelActionForKind } from './engine/actions'
import { ErrorBoundary, ErrorBar } from './components/shell/ErrorReport'
import { DemoBanner } from './components/shell/DemoBanner'
import { Toaster } from './components/shell/Toast'
import { ConfirmDialog } from './components/shell/ConfirmDialog'
import { CornerToasts } from './components/shell/CornerToasts'
// 页面注册表（0.4-5）：路由/导航/面包屑/命令面板的单点数据源，见 registry.tsx

function PageFallback() {
  return <div className="empty"><p>加载中…</p></div>
}

/** 从注册表递归生成路由树：redirect → <Navigate>；children → 嵌套布局（layoutElement 或懒加载父组件）。
 *  返回数组由 <Routes> 直接展开（Routes 的直接子元素必须是 Route，组件包装会被 react-router 拒绝）。 */
/** 懒组件按路由键缓存（必须模块级稳定）：lazy 若在每次渲染的 registryRoutes() 内新建，
 *  React 视为不同组件类型 → 全部路由组件随任意状态更新反复卸载重挂——设置页白屏、
 *  速记编辑器重挂竞态（R2 批）等历史偶发的共同根因。缓存后组件类型恒定，重渲染只做更新。 */
const lazyCache = new Map<string, React.ComponentType>()

function lazyPage(key: string, loader: () => Promise<{ default: React.ComponentType }>): React.ComponentType {
  let C = lazyCache.get(key)
  if (!C) {
    C = lazy(loader)
    lazyCache.set(key, C)
  }
  return C
}

function registryRoutes(): ReactNode[] {
  return PAGE_REGISTRY.map((p) => {
    if (p.redirect) {
      return <Route key={p.path} path={p.path} element={<Navigate to={p.redirect} replace />} />
    }
    if (p.children?.length) {
      if (p.layoutElement) {
        return (
          <Route key={p.path} path={p.path} element={p.layoutElement}>
            {p.children.map((c) => {
              if (!c.loader) return null
              const C = lazyPage(`${p.path}/${c.path || 'index'}`, c.loader)
              return <Route key={c.path || 'index'} index={c.index} path={c.index ? undefined : c.path} element={<C />} />
            })}
          </Route>
        )
      }
      if (!p.loader) return null
      const Layout = lazyPage(p.path, p.loader)
      return (
        <Route key={p.path} path={p.path} element={<Layout />}>
          {p.children.map((c) => {
            if (!c.loader) return null
            const C = lazyPage(`${p.path}/${c.path || 'index'}`, c.loader)
            return <Route key={c.path || 'index'} index={c.index} path={c.index ? undefined : c.path} element={<C />} />
          })}
        </Route>
      )
    }
    if (!p.loader) return null
    const C = lazyPage(p.path, p.loader)
    return <Route key={p.path} path={p.path} element={<C />} />
  })
}

/** 宽幅路由宿主（2026-11-17 三轮「回路四页没变化」的最终根治）：这些路由的页面根容器
 *  自带 content-wide（1560 宽幅形态），content-inner 显式放宽承接；其余页面维持 --content-w。
 *  路由清单而非 :has 选择器——:has 在部分 WebView2 环境不生效（CSS 在产物里、页面仍 1200），
 *  环境能力不可控的动效一律换确定性实现 */
const WIDE_PATHS = ['/', '/tasks', '/goals', '/input', '/process', '/output', '/review', '/settings', '/help']

function WideContent({ children }: { children: ReactNode }) {
  const { pathname } = useLocation()
  const wide = WIDE_PATHS.some((p) => (p === '/' ? pathname === '/' : pathname === p || pathname.startsWith(`${p}/`)))
  return <div className={`content-inner${wide ? ' wide-host' : ''}`}>{children}</div>
}

/** 首访引导：只发生一次（本地标记），且仅在打开首页时。须在 Router 上下文内（useNavigate）。 */
function FirstRunRedirect() {
  const navigate = useNavigate()
  useEffect(() => {
    if (!localStorage.getItem('pwork-welcomed')) {
      localStorage.setItem('pwork-welcomed', '1')
      const hash = window.location.hash
      if (hash === '' || hash === '#/' || hash === '#') navigate('/welcome', { replace: true })
    }
  }, [navigate])
  return null
}

/** 演示版横幅开关：demo 构建渲染；首访引导页不渲染（横幅固定在底部，
 *  会盖住引导的「下一步」按钮——引导是全屏独占时刻，完成后再出现横幅） */
function DemoBannerGate() {
  const location = useLocation()
  if (import.meta.env.MODE !== 'demo' || location.pathname === '/welcome') return null
  return <DemoBanner />
}

/** 桌面版外链统一走系统浏览器：WebView 不处理 target=_blank，
 *  全站所有外链（GitHub 入口、拿 Key、注册引导等）在这里一次接管。
 *  invoke 用静态 import（动态 import 的依赖预加载在 tauri.localhost 下挂起，点击无响应）。 */
function ExternalLinks() {
  useEffect(() => {
    if (!isDesktopApp()) return
    const onClick = (e: MouseEvent) => {
      const anchor = (e.target as HTMLElement | null)?.closest?.('a[target="_blank"]')
      if (!(anchor instanceof HTMLAnchorElement)) return
      const href = anchor.getAttribute('href') ?? ''
      if (!/^https?:\/\//i.test(href)) return
      e.preventDefault()
      tauriInvoke('open_external_url', { url: href }).catch((err) => {
        void recordError({ where: 'ExternalLinks', kind: 'app', message: `外链打开失败 ${href}: ${err instanceof Error ? err.message : String(err)}` })
        toast('error', '链接打开失败——已记录，可复制地址到浏览器手动打开')
      })
    }
    document.addEventListener('click', onClick, true)
    return () => document.removeEventListener('click', onClick, true)
  }, [])
  return null
}

/** 自动同步只跑一次（StrictMode 开发期双挂载 / HMR 重挂载都不重复拉云端） */
let autoSyncRan = false

/** 轮盘独立窗的应用类动作回落主窗执行（ExternalLinks 同款路由内组件模式）：
 *  轮盘窗经 wheel_dispatch_action 唤醒主窗后发 wheel-action；置顶/网址类系统动作在轮盘窗侧就地完成，不经此 */
function WheelActionSink() {
  const navigate = useNavigate()
  const openQuick = useUi((s) => s.openQuick)
  useEffect(() => {
    if (!isDesktopApp()) return
    const un = tauriListen<{ kind: string; target: string }>('wheel-action', (e) => {
      const { kind, target } = e.payload
      if (kind === 'route' && target) {
        navigate(target)
        return
      }
      // quick/fetch 两类格位经动作注册表执行（2.3 收敛：行为只在注册表定义一处）
      if (kind === 'quick' || kind === 'fetch') {
        const action = actionById(wheelActionForKind(kind))
        action?.run({ navigate, openQuickNote: openQuick })
      }
    })
    return () => {
      void un.then((f) => f())
    }
  }, [navigate, openQuick])
  return null
}

/** 窗口重新可见时的拉新节流（页面长开跨小时：cron 抓的新数据不该等刷新才看见） */
let lastFocusPullAt = 0

/** 拉一轮云端增量（静默失败；有新条目才出声）。触发源两个：窗口聚焦事件 + 15 分钟定时——
 *  只挂事件有漏洞：窗口一直可见就一直等不到事件（2026-10-21 用户实测踩中） */
function pullCloudIncremental() {
  if (!cloudConfigured()) return
  if (Date.now() - lastFocusPullAt < 5 * 60_000) return
  lastFocusPullAt = Date.now()
  void syncFromCloud().then(async (r) => {
    if (!r.ok) {
      void recordError(
        { where: '云端同步.定时拉新', kind: 'app', message: r.error ?? '未知失败' },
        { silent: true },
      )
      return
    }
    if (r.newCount > 0) {
      await useCollect.getState().load()
      toast('ok', `已拉取云端新条目 ${r.newCount} 条`)
    }
  })
}

/** 边界包装：随路由重置错误态（崩溃后点链接可恢复），并把壳层（侧栏/顶栏/浮层）一起纳入保护 */
function RoutedBoundary({ children }: { children: ReactNode }) {
  const location = useLocation()
  return <ErrorBoundary key={location.pathname}>{children}</ErrorBoundary>
}

export default function App() {
  const load = useNotes((s) => s.load)
  const loadCollect = useCollect((s) => s.load)
  const loadTasks = useTasks((s) => s.load)
  // 数据存储升级窗口（08 S2）：桌面版检测到旧数据待迁移时展示；完成自动重开 / 暂不则本会话继续旧存储
  const [migrationPending, setMigrationPending] = useState(false)
  // 主库突变守卫（2026-11-10）：启动比对发现数据骤减时全屏弹出，回答前不进主界面动作
  const [guardAlert, setGuardAlert] = useState<GuardResult | null>(null)
  const startServicesRef = useRef<() => void>(() => {})

  useEffect(() => {
    // 更新静默检查（UX 批·P1）：启动 15 秒后查一次（错开启动高峰），有新版时侧栏版本号位
    // 亮「可更新」徽标——失败完全静默（网络波动是常态）；手动检查在 设置 → 关于
    let updateTimer: number | undefined
    const startServices = () => {
    // 数据不丢第三道闸 + 主库突变守卫（第四道闸，2026-11-10）：比对基准落定后才放行例行
    // TTL 物理清理（maintenance 等闸）——大批量过期清理若与比对并发/后置，守卫会拿错基准
    // 把例行清理误判成数据灾难（自查修正）。守卫触发即弹恢复窗口并拦下本轮自动备份。
    const guardChain = (async () => {
      const h = await runStartupHealthCheck()
      if (!h.ok) {
        void recordError({
          where: 'App.启动健康检查', kind: 'app',
          message: `数据库打开失败，数据可能损坏：${h.error}。${recoveryGuidance(isDesktopApp())}`,
        })
        return 'skip'
      }
      const g = await runMutationGuard()
      if (g.triggered) {
        setGuardAlert(g)
        return 'skip'
      }
      return 'ok'
    })()
    holdUntilGuardSettled(guardChain.then(() => {}))
    track(load(), '应用启动加载速记库')
    track(loadCollect(), '应用启动加载采集库')
    track(loadTasks(), '应用启动加载任务库')
    track(useGoals.getState().load(), '应用启动加载目标库')
    // 存储耐久第一道闸（0.3a）：启动即静默申请持久化保护；结果不弹通知（设置 → 数据管理 可查状态）
    track(requestPersistence(), '申请持久化存储')
    // 系统通知（0.4-1）：待办到期与复盘节奏，启动查一次、每类每日最多一条（设置 → 通知设置 可关）
    track(runStartupNotifiesFromDb(), '启动通知检查')
    // 更新静默检查（UX 批·P1）：错开启动高峰 15 秒
    updateTimer = window.setTimeout(() => { void useUpdateStore.getState().silentCheck() }, 15_000)
    // 自动备份：守卫未触发才跑——不给「变少后的库」写进备份链把好备份轮换掉。
    // 完成后告知落点；发生降级（目录权限失效改走下载）要明说——按旧路径找备份会扑空
    track(
      guardChain.then(async (verdict) => {
        if (verdict !== 'ok') return
        const r = await runAutoBackupIfDue()
        if (r.downloaded) {
          const where = r.location === 'dir' ? '备份文件夹' : r.location === 'disk' ? 'AppData 备份目录' : '下载文件夹'
          toast('ok', `自动备份完成（${where}${r.fileName ? `：${r.fileName}` : ''}）`)
        }
        if (r.error) {
          void recordError({ where: 'App.自动备份', kind: 'app', message: `自动备份失败：${r.error}` }, { silent: true })
        }
        if (r.rotateError) {
          void recordError({ where: 'App.自动备份', kind: 'app', message: r.rotateError }, { silent: true })
        }
      }),
      '启动自动备份',
    )
    // 键位中心（0.4-3）：轮盘全局键按用户配置重注册（默认键 Rust 侧已注册；改动/占用失败会弹错误条）
    if (isDesktopApp()) {
      const kb = loadKeybinds()
      track(
        tauriInvoke<Record<string, string>>('register_global_hotkeys', { wheel: kb.wheel, topmost: kb.topmost, clipboard: kb.clipboard, clipHistory: kb.clipHistory }).then((labels) => {
          if (labels.wheel && labels.wheel.toUpperCase() !== 'CTRL+ALT+Q') toast('ok', `工具轮盘全局键已设为 ${labels.wheel}`)
        }),
        '注册全局热键',
      )
    }
    // 打开应用自动同步云端（2026-10-12 用户拍板，04 设计"无定时，打开时同步"的补课）：
    // 已配置才拉；失败只入错误日志不弹条（云端偶发不可达不该每次打开都红条），成功拉到新条目则刷新采集库
    if (!autoSyncRan) {
      autoSyncRan = true
      if (cloudConfigured()) {
        void syncFromCloud().then(async (r) => {
          if (!r.ok) {
            void recordError(
              { where: '云端同步.打开应用自动同步', kind: 'app', message: r.error ?? '未知失败' },
              { silent: true },
            )
            return
          }
          if (r.newCount > 0) {
            await useCollect.getState().load()
            void notifyDigestReady(r.newCount)
          }
        })
      }
      // 项目待办静默扫描（2026-10-14）：授权还在就自动拉新行；需要重新授权时不打扰，等用户点待办页按钮
      void useTasks.getState().scanProjectTodos('open').then((r) => {
        if (r.ok && r.added > 0) {
          toast('ok', `项目待办：${r.projects} 个项目新进 ${r.added} 条`)
          void useTasks.getState().load()
        }
      })
      // 设备同步（2026-10-19 记录级增量，替换镜像档 1）：开启即"先拉后推"，只传增量；
      // 拉到变化刷新各库并提示；失败静默入错误日志不打扰
      const deviceSync = loadSyncConfig()
      if (deviceSync.enabled) {
        void syncNow()
          .then(async ({ pull, push }) => {
            const changed = pull.merged ?? 0
            if (changed > 0 || pull.configApplied) {
              await Promise.all([
                useNotes.getState().load(),
                useCollect.getState().load(),
                useTasks.getState().load(),
                useGoals.getState().load(),
              ])
              toast('ok', `设备同步：合并 ${changed} 条${pull.configApplied ? '（含采集配置）' : ''}`)
            }
            saveSyncConfig({ ...loadSyncConfig(), lastSyncAt: new Date().toISOString(), lastPushed: push.pushed, lastPulled: pull.pulled })
          })
          .catch((e) => {
            void recordError(
              { where: '设备同步.打开应用', kind: 'app', message: e instanceof Error ? e.message : String(e) },
              { silent: true },
            )
          })
      }
      // 信源信用（2026-10-20 第一性重设计）：「多推」投票自动升降信源档位，变化才通知
      void applySourceCredit()
        .then((changes) => {
          if (changes.length > 0) {
            const label = (c: { name: string; fromTier: number; toTier: number }) =>
              `「${c.name}」${c.toTier < c.fromTier ? '升' : '降'}为 T${c.toTier}`
            toast('info', `信源信用（按你的投票）：${changes.map(label).join('、')}`)
            void useCollect.getState().load()
          }
        })
        .catch((e) => {
          void recordError(
            { where: '信源信用.自动升降', kind: 'app', message: e instanceof Error ? e.message : String(e) },
            { silent: true },
          )
        })
      // AI 兴趣画像：攒够「多推」投票自动归纳（阈值与防重见 engine/interestProfile.ts）
      void autoRefreshInterestProfile()
    }
    }
    startServicesRef.current = startServices

    // 存储后端选择就绪后才启动服务（08 S2：桌面版等 SQLite/迁移决策，网页版等存储探针）
    void storageReady.then((choice) => {
      if (choice.choice === 'needs-migration') {
        setMigrationPending(true)
        return
      }
      startServices()
    })
    return () => { window.clearTimeout(updateTimer) }
  }, [load, loadCollect, loadTasks])

  // 窗口重新可见/聚焦 + 每 15 分钟定时：拉一轮云端增量
  // （页面长开跨小时，cron 抓的新数据不等刷新；持续可见的窗口等不到事件，靠定时兜底）
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') pullCloudIncremental()
    }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', pullCloudIncremental)
    const timer = window.setInterval(pullCloudIncremental, 15 * 60_000)
    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('focus', pullCloudIncremental)
      window.clearInterval(timer)
    }
  }, [])

  // 桌面版：首帧已渲染，此刻显示主窗（2026-11-16 白屏修复）——主窗 visible:false 创建，
  // 此前 WebView 加载期露出的是系统白底窗（用户看到「白屏一下再填充全屏」）；
  // effect 即挂载后首帧渲染完成时点，show 后用户看到的就是带内容的界面
  useEffect(() => {
    if (!isDesktopApp()) return
    tauriInvoke('show_main_window').catch(() => {})
  }, [])

  // 桌面版：问小 P 独立窗的跳转桥（palette 窗发事件）——主窗为 HashRouter，
  // 直接赋 hash 即路由（App 主体在 Router 上下文外，useNavigate 不可用）
  useEffect(() => {
    if (!isDesktopApp()) return
    const un = import('@tauri-apps/api/event')
      .then(({ listen }) => listen<string>('isle-goto', (e) => {
        const p = e.payload
        window.location.hash = p.startsWith('#') ? p : '#' + p
      }))
      .catch(() => () => {})
    return () => {
      void un.then((fn) => fn())
    }
  }, [])

  // 桌面版：独立窗写库广播（问小 P 记速记/撤销上一步）——主窗重载 store 保持界面与库一致
  useEffect(() => {
    if (!isDesktopApp()) return
    const un = import('@tauri-apps/api/event')
      .then(({ listen }) => listen('pwork-library-changed', () => {
        void useNotes.getState().load()
        void useCollect.getState().load()
        void useTasks.getState().load()
      }))
      .catch(() => () => {})
    return () => {
      void un.then((fn) => fn())
    }
  }, [])

  // Ctrl+Z 操作级撤销（用户拍板的通用形态）：输入框/编辑器聚焦时是文本级撤销不拦；
  // 其余场景撤撤销栈顶（当前入栈范围：删除类操作——速记/条目软删除）。
  // 栈空静默不提示（避免「按了没反应」的负反馈；面板「撤销上一步」同栈）。
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 'z' || e.shiftKey) return
      const t = e.target as HTMLElement | null
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return
      void (async () => {
        const undoMod = await import('./db/undo')
        const toastMod = await import('./engine/toast')
        const s = await undoMod.loadUndo()
        if (s.entries.length === 0) return
        const r = await undoMod.undoLast(new Date())
        await Promise.all([useNotes.getState().load(), useCollect.getState().load(), useTasks.getState().load()])
        toastMod.toast('ok', `已撤销「${r.label}」（${r.applied} 处${r.skipped ? `，${r.skipped} 处跳过` : ''}）`)
      })().catch(() => {})
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [])

  // 桌面版：网关端口被占（Rust 侧让位并发出事件）——可能是开发版网关，也可能是
  // 冒名进程截获对话内容，必须让用户看见而不是静默降级（安全审计 F12）
  useEffect(() => {
    if (!isDesktopApp()) return
    const un = import('@tauri-apps/api/event')
      .then(({ listen }) => listen('gateway-conflict', () => {
        window.alert('端口 8788 已被其他进程占用，应用内嵌 AI 网关没有启动。\n若不是你自己起的开发版网关，请检查占用 8788 的进程（可能截获对话内容）。')
        void recordError({ where: 'App.网关冲突', kind: 'app', message: '端口 8788 被其他进程占用，内嵌网关未启动——AI 与抓取网关通路不可用' })
      }))
      .catch(() => () => {})
    return () => {
      void un.then((fn) => fn())
    }
  }, [])

  // 桌面版：置顶热键切换结果 → toast（系统工具台第一批，08 后增）
  useEffect(() => {
    if (!isDesktopApp()) return
    const un = tauriListen<string>('topmost-toggled', (e) => {
      const msg = e.payload
      toast(msg.startsWith('失败') ? 'error' : 'ok', msg)
    }).catch(() => () => {})
    return () => {
      void un.then((fn) => fn())
    }
  }, [])

  // 桌面版：剪贴板速记热键（系统工具台第二批）——读剪贴板入速记库，不唤窗口不打断当前应用。
  // 超长内容截断保存（速记是随手摘录，整本书量级的内容不该静默进库）；空剪贴板给出提示
  useEffect(() => {
    if (!isDesktopApp()) return
    // 注册即挂注销链（StrictMode 双挂载下先注册的监听器不泄漏——泄漏会让剪贴板速记双份落库）
    const un = tauriListen('clipboard-capture', (e) => {
      void (async () => {
        const from = ((e.payload as { from?: string } | undefined)?.from ?? '').trim()
        let text = ''
        try {
          text = await readText()
        } catch (err) {
          toast('error', '读取剪贴板失败——系统没有允许访问')
          void recordError({ where: '剪贴板速记', kind: 'app', message: err instanceof Error ? err.message : String(err) })
          return
        }
        text = text.trim()
        if (!text) {
          toast('info', '剪贴板里没有文本——先复制一段文字再按')
          return
        }
        const truncated = text.length > 50_000 ? `${text.slice(0, 50_000)}\n\n…（剪贴板内容超过 5 万字，已截断保存）` : text
        // 来源行 + 剪贴板标签（2026-11-10 用户反馈：剪贴板速记看不出从哪复制来的）
        const body = from ? `${truncated}\n\n—— 来自 ${from}` : truncated
        try {
          await useNotes.getState().create({ body, source: 'quick', tags: ['剪贴板'] })
        } catch (err) {
          toast('error', '速记保存失败——请到速记页确认数据状态')
          void recordError({ where: '剪贴板速记', kind: 'app', message: err instanceof Error ? err.message : String(err) })
          return
        }
        const flat = body.replace(/\s+/g, ' ')
        const preview = flat.length > 40 ? `${flat.slice(0, 40)}…` : flat
        toast('ok', `已存入速记：${preview}`)
        // 应用在后台时 toast 看不见——回执进通知中心，切回应用铃铛有未读（系统通知在权限可用时照发）
        useNotifyHub.getState().push({ kind: 'done', title: '剪贴板已存入速记', desc: preview, to: '/input/notes' })
        void sendSystemNotify('已存入速记', preview)
      })()
    }).catch(() => () => {})
    return () => {
      void un.then((fn) => fn())
    }
  }, [])

  // 桌面版：剪贴板历史入库（0.1.29 项 49，Windows 专属）——前端轮询形态（2026-12-14 定案，
  // 后台监听线程会导致主窗挂起，见复盘 3.86）：每 1.5s 读一次系统剪贴板序号（一个 DWORD，
  // 零成本），序号变化才走 clip_read_current 深读入库；开关关闭时只同步序号不入库
  useEffect(() => {
    if (!isDesktopApp()) return
    let stopped = false
    let lastSeq: number | null = null
    const tick = async () => {
      if (stopped) return
      try {
        const seq = await tauriInvoke<number>('clip_peek')
        if (stopped) return
        if (!clipHistoryEnabled()) {
          lastSeq = seq
          return
        }
        if (lastSeq !== null && seq !== lastSeq) {
          const payload = await tauriInvoke<Record<string, unknown> | null>('clip_read_current')
          if (stopped) return
          if (payload) {
            await pushFromEvent(payload as { kind?: string; text?: string; files?: unknown; path?: string; width?: number; height?: number; bytes?: number })
          }
        }
        lastSeq = seq
      } catch {
        // 剪贴板被其他程序锁定等场景下一轮重试；实例未就绪时静默
      }
    }
    void tick()
    const timer = setInterval(() => void tick(), 1500)
    return () => {
      stopped = true
      clearInterval(timer)
    }
  }, [])

  // 桌面版：热键呼出剪贴板历史浮层（Rust toggle 发 clip-open）与收起（clip-close）
  useEffect(() => {
    if (!isDesktopApp()) return
    const unOpen = tauriListen('clip-open', () => {
      useUi.getState().openClip()
    }).catch(() => () => {})
    const unClose = tauriListen('clip-close', () => {
      useUi.getState().closeClip()
    }).catch(() => () => {})
    return () => {
      void unOpen.then((fn) => fn())
      void unClose.then((fn) => fn())
    }
  }, [])

  // 桌面版：外部接入写库（2.1 批）——其他项目 / 外部 AI 客户端经网关 /api/v1/library/* 提交写入，
  // 网关校验令牌与字段后发 library-write 事件，这里走既有 normalize/store 落库（与剪贴板速记同款通路）
  useEffect(() => {
    if (!isDesktopApp()) return
    // 注册即挂注销链（StrictMode 双挂载下先注册的监听器不泄漏——泄漏会双重落库，2.1 批走查抓出）
    const un = tauriListen<{ kind: string; title?: string; body?: string; tags?: string[]; due?: string | null; recurrenceDays?: number | null; url?: string; author?: string; description?: string; content?: string }>('library-write', (e) => {
      const { kind } = e.payload
      if (kind === 'note') {
        const body = String(e.payload.body ?? '')
        const tags = Array.isArray(e.payload.tags) ? e.payload.tags.map(String) : []
        void useNotes
          .getState()
          .create({ body, tags, source: 'manual' })
          .then(() => {
            const preview = body.replace(/\s+/g, ' ').slice(0, 40)
            toast('ok', `外部接入：已存入速记（${preview}${preview.length >= 40 ? '…' : ''}）`)
            useNotifyHub.getState().push({ kind: 'done', title: '外部接入已存入速记', desc: preview, to: '/input/notes' })
          })
          .catch((err: unknown) => {
            toast('error', '外部接入写入速记失败——详见错误日志')
            void recordError({ where: '外部接入.速记', kind: 'app', message: err instanceof Error ? err.message : String(err) })
          })
      } else if (kind === 'task') {
        const title = String(e.payload.title ?? '')
        void useTasks
          .getState()
          .create({
            title,
            due: typeof e.payload.due === 'string' && e.payload.due ? e.payload.due : undefined,
            recurrenceDays: typeof e.payload.recurrenceDays === 'number' ? (e.payload.recurrenceDays as RecurrenceInterval) : undefined,
            origin: { kind: 'manual', refId: null },
          })
          .then(() => {
            toast('ok', `外部接入：已创建待办「${title.slice(0, 30)}」`)
            useNotifyHub.getState().push({ kind: 'done', title: '外部接入已创建待办', desc: title, to: '/tasks' })
          })
          .catch((err: unknown) => {
            toast('error', '外部接入创建待办失败——详见错误日志')
            void recordError({ where: '外部接入.待办', kind: 'app', message: err instanceof Error ? err.message : String(err) })
          })
      } else if (kind === 'item') {
        // 浏览器剪藏（0.1.29 项⑤）：书签脚本/MCP 经网关 items 接口写入条目库，
        // 走链接捕获既有管线（指纹去重 + 规则评分 + 虚拟信源「链接捕获」）
        const url = String(e.payload.url ?? '')
        const title = String(e.payload.title ?? '')
        void useCollect
          .getState()
          .captureLink({
            url,
            title,
            author: String(e.payload.author ?? ''),
            description: String(e.payload.description ?? ''),
            content: typeof e.payload.content === 'string' && e.payload.content ? e.payload.content : undefined,
          })
          .then((r) => {
            if (r.duplicated) {
              toast('ok', `外部接入：链接已在条目库，跳过重复（${title.slice(0, 30)}）`)
              return
            }
            toast('ok', `外部接入：已剪藏「${title.slice(0, 30)}」`)
            useNotifyHub.getState().push({ kind: 'done', title: '外部接入已剪藏网页', desc: title, to: '/input/items' })
          })
          .catch((err: unknown) => {
            toast('error', '外部接入剪藏失败——详见错误日志')
            void recordError({ where: '外部接入.剪藏', kind: 'app', message: err instanceof Error ? err.message : String(err) })
          })
      }
    }).catch(() => () => {})
    return () => {
      void un.then((fn) => fn())
    }
  }, [])

  // 桌面版：Shell 通知桥（系统工具台第二批）——外部命令经网关 /notify 弹通知（构建/安装/长任务结束叫人回来）
  useEffect(() => {
    if (!isDesktopApp()) return
    const un = tauriListen<{ title: string; body: string }>('shell-notify', (e) => {
      const { title, body } = e.payload
      toast('info', body ? `${title}：${body}` : title)
      void sendSystemNotify(title, body)
    }).catch(() => () => {})
    return () => {
      void un.then((fn) => fn())
    }
  }, [])

  return (
    <HashRouter>
      <DemoBannerGate />
      <RoutedBoundary>
        <FirstRunRedirect />
        <ExternalLinks />
        <GlobalShortcuts />
        <div className="app">
          <Sidebar />
          <div className="main">
            <ErrorBar />
            <Toaster />
            <ConfirmDialog />
            <CornerToasts />
            <UpdateModal />
            <Topbar />
            <MobileSubTabs />
            <div className="content">
              <WideContent>
                <Suspense fallback={<PageFallback />}>
                  <Routes>
                    {registryRoutes()}
                    {/* 未知路径回首页 */}
                    <Route path="*" element={<Navigate to="/" replace />} />
                  </Routes>
                </Suspense>
              </WideContent>
            </div>
          </div>
        </div>
      <BottomNav />
      <CommandPalette />
      <QuickNote />
      {isDesktopApp() && <ClipHistoryWindow />}
      {isDesktopApp() && <WheelActionSink />}
      {migrationPending && (
        <MigrationModal
          onSkip={() => {
            setMigrationPending(false)
            startServicesRef.current()
          }}
        />
      )}
      {guardAlert && <DbGuardModal result={guardAlert} onKeep={() => setGuardAlert(null)} />}
      </RoutedBoundary>
    </HashRouter>
  )
}
