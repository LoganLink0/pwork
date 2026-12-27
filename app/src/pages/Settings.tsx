import { Link, useSearchParams } from 'react-router-dom'
import { useEffect, useState } from 'react'
import { downloadFile } from '../db/repo'
import { importBundle, savePreImportSnapshot, getPreImportSnapshot, restorePreImportSnapshot } from '../db/backup'
import { getQuarantine, readQuarantineBundle, clearQuarantine, refreshReferenceAfterRestore, type QuarantineInfo } from '../engine/dbGuard'
import { toast } from '../engine/toast'
import { pushCloudPrefs } from '../db/cloudSync'
import { useNotes } from '../store/notes'
import { useCollect, buildBackupBundle } from '../store/collect'
import { useTasks } from '../store/tasks'
import { useGoals } from '../store/goals'
import { useUi } from '../store/ui'
import { DEFAULT_PREFS, FONT_FAMILY_OPTIONS, FONT_SCALE_OPTIONS, READING_WIDTH_OPTIONS } from '../engine/prefs'
import { confirmDialog } from '../engine/confirm'
import { useActivity } from '../store/activity'
import { InfoTip } from '../components/shell/InfoTip'
import { loadCoachConfig, saveCoachConfig, llmConfigFrom, AI_VENDORS, PROVIDER_PRESETS, type CoachConfig, type CoachProvider } from '../modules/review/engine/coach'
import { chatCompletion } from '../modules/review/engine/llm'
import { saveGatewayKeyAndTest } from '../engine/gatewayKey'
import { fmtLocal, monthLocal } from '../engine/datetime'
import { listErrors, clearErrors, formatErrorLog, recordError, type ErrorKind } from '../engine/errorLog'
import { loadAutoBackup, saveAutoBackup, readLastBackupAt, writeLastBackupAt, customBackupDirSupported, pickBackupDir, clearBackupDir, getBackupDirName } from '../engine/autoBackup'
import { isDesktopApp } from '../engine/platform'
import { accessDoc } from '../content/accessDoc'
import { AgentSection } from '../components/settings/AgentSection'
import { invoke } from '@tauri-apps/api/core'
import { checkForUpdate, downloadAndInstall, restartToUpdate, humanSize, type UpdateState } from '../engine/updater'
import { useUpdateStore } from '../store/update'
import { buildReadableArchive, type ArchiveExtraFile } from '../engine/readableArchive'
import { parseArchiveFiles, type ArchiveMdFile } from '../engine/readableArchiveParse'
import { parseBookmarksHtml, importBookmarks } from '../modules/input/engine/bookmarksImport'
import { parseMarkdownFiles, importMarkdownNotes } from '../modules/input/engine/markdownImport'
import { importNoteAppData } from '../modules/input/engine/thirdpartyImport'
import { queryStorageStatus, requestPersistence, humanBytes, type StorageStatus } from '../engine/storageHealth'
import { clipHistoryEnabled, setClipHistoryEnabled, listClips, clearAll } from '../engine/clipHistory'
import { rebuildMirror } from '../db/storage/mirror'
import { loadNotifyConfig, saveNotifyConfig, type NotifyConfig } from '../engine/notify'
import type { ImportResult } from '../db/backup'
import { refreshInterestProfile, interestHitStats, PROFILE_MIN_WANTS } from '../modules/input/engine/interestProfile'
import type { ErrorLogEntry } from '../types/models'
import { SettingsNav } from '../components/shell/SettingsNav'
import { WheelSettingsCard } from '../components/shell/WheelSettingsCard'
import { IsleSettingsCard } from '../components/shell/IsleSettingsCard'
import { KeybindsCard } from '../components/shell/KeybindsCard'
import { CloudSyncCards } from './CloudSync'

const ERR_KIND_LABEL: Record<ErrorKind, string> = {
  render: '页面崩溃',
  promise: '异步错误',
  window: '脚本错误',
  app: '内部错误',
}

const SETTINGS_TABS = [
  { id: 'prefs', label: '显示设置', icon: 'appearance' },
  { id: 'data', label: '数据管理', icon: 'data' },
  { id: 'collect', label: '采集设置', icon: 'collect' },
  { id: 'keys', label: '键位设置', icon: 'key' },
  { id: 'wheel', label: '工具轮盘', icon: 'grid' },
  { id: 'isle', label: '胶囊岛', icon: 'ai' },
  { id: 'notify', label: '通知设置', icon: 'volume' },
  { id: 'errors', label: '错误日志', icon: 'errors' },
  { id: 'cloud', label: '云端同步', icon: 'cloud' },
  { id: 'ai', label: 'AI 设置', icon: 'ai' },
  { id: 'about', label: '关于', icon: 'about' },
] as const

/** 设置页（VS Code / GitHub 同款布局）：左侧分类导航 + 右侧当前分类全宽内容 */
const ENTITY_CN: Record<string, string> = {
  notes: '速记', sources: '信源', items: '条目', tasks: '任务', reviews: '复盘',
  actions: '行动项', insights: '洞察', goals: '目标', blocks: '数据块', profiles: '案例',
  caseFiles: '案例文件', snapshots: '周趋势',
}

function formatImportDetail(r: ImportResult): string {
  return Object.entries(r.detail)
    .map(([k, v]) => `${ENTITY_CN[k] ?? k} 新增${v.added} 更新${v.updated}${v.skipped ? ` 保留本地${v.skipped}` : ''}`)
    .join(' · ')
}
export function Settings() {
  const [searchParams, setSearchParams] = useSearchParams()
  const tab = SETTINGS_TABS.find((t) => t.id === searchParams.get('tab'))?.id ?? 'data'
  const noteCount = useNotes((s) => s.notes.length)
  const trashCount = useNotes((s) => s.trash.length)
  const { config, setConfig, sources, items } = useCollect()
  // 显示设置（R15）：字号缩放 / 阅读行宽 / 界面字体——即时生效并持久化
  const prefs = useUi((st) => st.prefs)
  const setPrefs = useUi((st) => st.setPrefs)
  const [lastBackup, setLastBackup] = useState<string | null>(() => readLastBackupAt())
  const [autoBk, setAutoBk] = useState(() => loadAutoBackup())
  // 自定义备份目录（FS Access）：文件夹句柄存 IndexedDB，这里只持有名字做展示
  const [backupDirName, setBackupDirName] = useState<string | null>(null)
  const [bkMsg, setBkMsg] = useState('')
  useEffect(() => {
    void getBackupDirName().then(setBackupDirName)
  }, [])
  const setAutoBackup = (patch: Partial<typeof autoBk>) => {
    const next = { ...autoBk, ...patch }
    setAutoBk(next)
    saveAutoBackup(next)
  }
  const [interestDraft, setInterestDraft] = useState('')
  const [dislikeDraft, setDislikeDraft] = useState('')
  const [importMsg, setImportMsg] = useState<string | null>(null)
  const [importBusy, setImportBusy] = useState(false)
  // 应用内更新（桌面版专属；0.2 批）：检查 → 下载安装 → 重启生效
  // （UX 批·P1）：状态同步进全局 update store——设置页检查过的新版，侧栏版本号徽标同步亮起
  const [upd, setUpd] = useState<UpdateState>({ phase: 'idle' })
  const syncUpdateStore = (s: UpdateState) => {
    const progress = s.phase === 'downloading' && s.total ? Math.round((s.received / s.total) * 100) : s.phase === 'downloading' ? 0 : null
    useUpdateStore.setState({ state: s, progress })
  }
  const doCheckUpdate = async () => {
    try {
      setUpd({ phase: 'checking' })
      const s = await checkForUpdate()
      setUpd(s)
      syncUpdateStore(s)
    } catch (e) {
      const raw = e instanceof Error ? e.message : String(e)
      setUpd({ phase: 'error', message: /404|not found|no release/i.test(raw) ? `暂时拿不到更新信息（发布过带更新清单的版本后可用）。技术细节：${raw}` : raw })
    }
  }
  const doInstallUpdate = async () => {
    try {
      await downloadAndInstall((received, total) => {
        const s: UpdateState = { phase: 'downloading', received, total }
        setUpd(s)
        syncUpdateStore(s)
      })
      const s: UpdateState = { phase: 'ready' }
      setUpd(s)
      syncUpdateStore(s)
    } catch (e) {
      setUpd({ phase: 'error', message: e instanceof Error ? e.message : String(e) })
    }
  }
  // 导入前快照（2026-10-29 安全网）：有快照才显示恢复入口
  const [preSnapAt, setPreSnapAt] = useState<string | null>(null)
  const [prefsMsg, setPrefsMsg] = useState<string | null>(null)
  useEffect(() => {
    void getPreImportSnapshot().then((s) => setPreSnapAt(s?.at ?? null))
  }, [])

  // 突变守卫隔离副本（2026-11-10）：启动守卫触发时留的那份「减少后状态」副本，此处可取走或删掉
  const [quarInfo, setQuarInfo] = useState<QuarantineInfo | null>(null)
  useEffect(() => {
    void getQuarantine().then(setQuarInfo)
  }, [])
  // 外部接入令牌（2.1 批）：桌面版网关启动时自动生成，设置页展示与复制
  const [libToken, setLibToken] = useState<string | null>(null)
  useEffect(() => {
    if (!isDesktopApp()) return
    void invoke<string>('get_library_token')
      .then((t) => setLibToken(t || null))
      .catch(() => setLibToken(null))
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 挂载取一次
  }, [])
  // 剪贴板历史开关（0.1.29 项 49）：默认关（记录一切复制内容含密码，隐私敏感），
  // 开启时同步 Rust 监听开关；清空走确认弹窗
  const [clipOn, setClipOn] = useState(clipHistoryEnabled())
  const [clipCount, setClipCount] = useState<number | null>(null)
  useEffect(() => {
    if (!isDesktopApp()) return
    void listClips().then((items) => setClipCount(items.length)).catch(() => setClipCount(null))
  }, [clipOn])
  const toggleClipHistory = () => {
    const next = !clipOn
    setClipOn(next)
    setClipHistoryEnabled(next)
    toast(next ? 'ok' : 'info', next ? '已开始记录剪贴板——浮层热键在键位设置里改' : '已暂停记录剪贴板')
  }
  const clearClipHistory = async () => {
    const yes = await confirmDialog({ title: '清空剪贴板历史？', body: '全部历史条目与图片文件会被删除，不可恢复。', danger: true, confirmLabel: '清空', cancelLabel: '取消' })
    if (!yes) return
    await clearAll()
    setClipCount(0)
    toast('ok', '剪贴板历史已清空')
  }
  const downloadQuarantine = async () => {
    if (!quarInfo) return
    try {
      const text = await readQuarantineBundle(quarInfo)
      const stamp = quarInfo.at.slice(0, 16).replace('T', '-')
      downloadFile(`pwork-quarantine-${stamp}.json`, text, 'application/json')
    } catch (e) {
      setImportMsg(`隔离副本取不出：${e instanceof Error ? e.message : String(e)}`)
    }
  }

  // 错误日志（2026-10 用户要求：出错立即暴露 + 可查"哪里发生了什么"）——默认只看最近 5 条，其余折叠
  const [errors, setErrors] = useState<ErrorLogEntry[]>([])
  const [errBusy, setErrBusy] = useState(false)
  const [errExpanded, setErrExpanded] = useState(false)
  const refreshErrors = async () => {
    setErrBusy(true)
    try {
      setErrors(await listErrors(50))
    } finally {
      setErrBusy(false)
    }
  }
  useEffect(() => {
    void refreshErrors()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 挂载取一次，手动点刷新更新
  }, [])

  // AI 兴趣画像（2026-10-20 第一性重设计：投票 → AI 归纳词表，替代权重手调/星级统计那一层）
  const [profileBusy, setProfileBusy] = useState(false)
  const [profileMsg, setProfileMsg] = useState('')

  /** 本地采集设置是唯一真相；一键把当前设置同步给云端（云端 7×24 抓取用它打分） */
  const syncPrefsToCloud = async () => {
    setPrefsMsg(null)
    const r = await pushCloudPrefs({
      interests: config.interests.join(','),
      dislikes: config.dislikes.join(','),
      context: '我的兴趣与屏蔽以这份配置为准',
    })
    setPrefsMsg(r.message)
  }

  // AI · BYOK（全工作台一把钥匙：fupan-coach 配置复用；桌面版 Key 只在 gateway.env 不进配置）
  const [ai, setAi] = useState<CoachConfig>(() => loadCoachConfig())
  const [aiTesting, setAiTesting] = useState(false)
  const [aiTestMsg, setAiTestMsg] = useState('')
  const [aiTestOk, setAiTestOk] = useState(false)
  const [usageBusy, setUsageBusy] = useState(false)
  const [usageMsg, setUsageMsg] = useState('')
  // 网关 Key 直配（与引导页同款，2026-10-26）：选厂商 → 填 Key → 保存即测试（写 gateway.env/.env.local 并热更新）
  const [gwVendor, setGwVendor] = useState<CoachProvider>(() => loadCoachConfig().provider)
  const [vendorPickerOpen, setVendorPickerOpen] = useState(false)
  const [gwKey, setGwKey] = useState('')
  const [gwKeyBusy, setGwKeyBusy] = useState(false)
  const [gwKeyMsg, setGwKeyMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const saveGatewayKey = async () => {
    setGwKeyBusy(true)
    setGwKeyMsg(null)
    const r = await saveGatewayKeyAndTest(gwVendor, gwKey, ai.gatewayUrl || 'http://127.0.0.1:8788')
    if (r.ok) {
      saveAi({ ...ai, mode: 'llm', provider: r.vendor ?? gwVendor, baseURL: r.baseURL ?? '', apiKey: '', model: r.model ?? '', viaGateway: true })
      setPinnedModel(r.model ?? null)
      setGwKey('')
    } else {
      void recordError({ where: '设置.AI测试', kind: 'app', message: `AI 连接测试失败：${r.message}` }, { silent: true })
    }
    setGwKeyMsg({ ok: r.ok, text: r.message })
    setGwKeyBusy(false)
  }
  /** 网关侧固定的模型（PWORK_LLM_MODEL）：设了则浏览器端的模型字段不生效，明示避免困惑 */
  const [pinnedModel, setPinnedModel] = useState<string | null>(null)
  useEffect(() => {
    if (!ai.viaGateway) return
    const base = (ai.gatewayUrl || 'http://127.0.0.1:8788').replace(/\/+$/, '')
    void fetch(`${base}/health`)
      .then((r) => r.json())
      .then((j: { model?: string | null }) => setPinnedModel(j.model ?? null))
      .catch(() => setPinnedModel(null))
  }, [ai.viaGateway, ai.gatewayUrl])
  const saveAi = (next: CoachConfig) => {
    setAi(next)
    saveCoachConfig(next)
  }
  const testAi = async () => {
    setAiTesting(true)
    setAiTestMsg('')
    try {
      const reply = await chatCompletion(llmConfigFrom(ai), '你是连通性测试器。', '回复 ok 即可。', { maxTokens: 512, timeoutMs: 15000, purpose: 'connectivity-test' })
      setAiTestMsg(`连通正常（回复：${reply.trim().slice(0, 20)}）`)
      setAiTestOk(true)
    } catch (e) {
      setAiTestMsg(`失败：${e instanceof Error ? e.message : String(e)}`)
      setAiTestOk(false)
    } finally {
      setAiTesting(false)
    }
  }

  const doImport = async (file: File) => {
    if (importBusy) return
    setImportBusy(true)
    try {
      const text = await file.text()
      JSON.parse(text) // 先校验合法再存快照——坏文件不该覆盖上一份可用快照
      // 导入按新者为准合并、不可逆——导入前把当前库存为快照（只留最近一份），出问题可一键恢复
      await savePreImportSnapshot(await buildBackupBundle())
      setPreSnapAt(new Date().toISOString())
      const r = await importBundle(text)
      // 各域重新加载（导入可能影响所有模块；与设备同步同口径含目标库）
      await Promise.all([useNotes.getState().load(), useCollect.getState().load(), useTasks.getState().load(), useGoals.getState().load()])
      setImportMsg(`导入成功（${r.format}）：${formatImportDetail(r) || '无变化'}。导入前的数据已存快照，下方可一键恢复`)
    } catch (e) {
      setImportMsg(`导入失败：${e instanceof Error ? e.message : '不是合法的 JSON'}`)
    } finally {
      setImportBusy(false)
    }
  }

  const doRestoreSnapshot = async () => {
    try {
      const r = await restorePreImportSnapshot()
      // 有意的清表恢复——守卫基准随之刷新，下次启动不把这次恢复当突变
      await refreshReferenceAfterRestore()
      await Promise.all([useNotes.getState().load(), useCollect.getState().load(), useTasks.getState().load(), useGoals.getState().load()])
      setImportMsg(`已恢复到导入前的状态：${formatImportDetail(r) || '无变化'}`)
    } catch (e) {
      setImportMsg(`恢复失败：${e instanceof Error ? e.message : String(e)}`)
    }
  }

  // 可读档案（0.3d）：zip 导出走带走场景，回导收解压后的 .md 文件/文件夹
  // 浏览器书签导入（R1 批）：Netscape HTML → 条目库，按网址去重、文件夹转标签
  const doImportBookmarks = async (file: File) => {
    if (importBusy) return
    setImportBusy(true)
    try {
      const r = parseBookmarksHtml(await file.text())
      if (r.entries.length === 0) {
        setImportMsg('没解析出书签——请选择浏览器「导出书签」或 Raindrop / Pocket / Instapaper 导出的 HTML 文件')
        return
      }
      const r2 = await importBookmarks(r.entries, useCollect.getState().config)
      await useCollect.getState().load()
      setImportMsg(
        `书签导入完成：新进 ${r2.imported} 条，跳过 ${r2.skipped} 条（库内已有同址或批内重复）` +
        (r.skipped > 0 ? `；另有 ${r.skipped} 条非网页链接（浏览器内部页等）未带入` : '') +
        '。条目可在条目库与检索里看到，文件夹已转为标签',
      )
    } catch (e) {
      setImportMsg(`书签导入失败：${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setImportBusy(false)
    }
  }

  // Markdown 文件夹宽容导入（R1 批）：Obsidian / Logseq / 思源导出或任意 md 库 → 速记
  const doImportMarkdownFolder = async (files: FileList) => {
    if (importBusy) return
    setImportBusy(true)
    try {
      const mds: { path: string; text: string }[] = []
      for (const f of Array.from(files)) {
        if (!f.name.endsWith('.md')) continue
        mds.push({ path: (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name, text: await f.text() })
      }
      if (mds.length === 0) {
        setImportMsg('没找到 .md 文件——请选择 Markdown 文件夹（Obsidian / Logseq / 思源导出的文件夹或任意 md 库）')
        return
      }
      // 首段（用户选中的文件夹名）不进标签：只保留其下的层级
      const rootLabel = mds[0]!.path.split(/[\/]/)[0] ?? ''
      const parsed = await parseMarkdownFiles(mds, rootLabel)
      const r = await importMarkdownNotes(parsed.drafts)
      await useNotes.getState().load()
      setImportMsg(
        `Markdown 导入完成：新进 ${r.imported} 条速记，重复 ${r.duplicates} 条（按内容去重），跳过 ${r.skipped} 个非 md/空文件。文件夹已转为标签`,
      )
    } catch (e) {
      setImportMsg(`Markdown 导入失败：${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setImportBusy(false)
    }
  }

  // 笔记应用数据导入（R1 批）：flomo HTML / Notion 导出 zip / Evernote·印象笔记 enex，按扩展名分发
  const doImportNoteApp = async (file: File) => {
    if (importBusy) return
    setImportBusy(true)
    try {
      const r = await importNoteAppData(file)
      await useNotes.getState().load()
      setImportMsg(
        `导入完成（来源：${r.source}）：新进 ${r.imported} 条速记，重复 ${r.duplicates} 条（按内容去重），跳过 ${r.skipped} 个空条目` +
        (r.nonNoteFiles > 0 ? `；另有 ${r.nonNoteFiles} 个非笔记文件（CSV 数据库页、图片等）未带入` : ''),
      )
    } catch (e) {
      setImportMsg(`导入失败：${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setImportBusy(false)
    }
  }

  const doExportArchive = async () => {
    const act = useActivity.getState()
    act.start('export-archive', '正在导出可读档案', '/settings?tab=data')
    const b = await buildBackupBundle()
    const e = b.entities
    // 附件字节随档案带走（R2 桌面版）：单个附件读取失败不挡导出（元数据仍在 frontmatter）
    const extras: ArchiveExtraFile[] = []
    if (isDesktopApp()) {
      for (const n of e.notes ?? []) {
        for (const a of n.attachments ?? []) {
          try {
            const b64 = await invoke<string>('attachment_read', { name: a.file })
            extras.push({ path: a.file, bytes: Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)) })
          } catch {
            /* 孤儿元数据：文件已不在，档案里只有引用 */
          }
        }
      }
    }
    const bytes = await buildReadableArchive({
      notes: e.notes ?? [], tasks: e.tasks ?? [], goals: e.goals ?? [], insights: e.insights ?? [],
      reviews: e.reviews ?? [], actions: e.actions ?? [], sources: e.sources ?? [], items: e.items ?? [],
    }, extras)
    const now = new Date()
    const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}-${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}`
    downloadFile(`pwork-archive-${stamp}.zip`, new Blob([bytes as BlobPart]), 'application/zip')
    setImportMsg(`可读档案已导出${extras.length ? `（含 ${extras.length} 个图片附件）` : ''}：zip 里每条数据一个 Markdown 文件，可直接阅读；导回时先解压再点「导入可读档案」选文件夹`)
    act.end('export-archive', { ok: true, label: '可读档案导出完成' })
  }

  const doImportArchive = async (files: FileList) => {
    if (importBusy) return
    setImportBusy(true)
    try {
      const mds: ArchiveMdFile[] = []
      for (const f of Array.from(files)) {
        if (!f.name.endsWith('.md')) continue
        mds.push({ path: f.webkitRelativePath || f.name, text: await f.text() })
      }
      if (mds.length === 0) {
        setImportMsg('没找到 .md 文件——请先解压档案压缩包，再选择解压出来的文件夹')
        return
      }
      await savePreImportSnapshot(await buildBackupBundle())
      setPreSnapAt(new Date().toISOString())
      const r = await importBundle(JSON.stringify(parseArchiveFiles(mds)))
      await Promise.all([useNotes.getState().load(), useCollect.getState().load(), useTasks.getState().load(), useGoals.getState().load()])
      setImportMsg(`档案导入成功：${formatImportDetail(r) || '无变化'}。导入前的数据已存快照，下方可一键恢复`)
    } catch (e) {
      setImportMsg(`档案导入失败：${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setImportBusy(false)
    }
  }

  // 存储保护（0.3a）：持久化申请 + 用量水位
  const [storage, setStorage] = useState<StorageStatus | null>(null)
  const refreshStorage = async () => setStorage(await queryStorageStatus())
  useEffect(() => {
    void refreshStorage()
  }, [])
  const applyPersistence = async () => {
    await requestPersistence()
    await refreshStorage()
  }

  // vault 镜像重建（08 S3 自愈入口；桌面版 SQLite 模式下可用）
  const [mirrorMsg, setMirrorMsg] = useState('')
  const doRebuildMirror = async () => {
    try {
      setMirrorMsg('正在重建镜像文件夹……')
      await rebuildMirror()
      setMirrorMsg('镜像文件夹已按当前数据重建完成')
    } catch (e) {
      setMirrorMsg(`重建失败：${e instanceof Error ? e.message : String(e)}`)
    }
  }

  // 系统通知（0.4-1）：三样提醒的开关；浏览器版开启时借用户手势申请系统权限
  const [notifyCfg, setNotifyCfg] = useState<NotifyConfig>(() => loadNotifyConfig())
  const [notifyMsg, setNotifyMsg] = useState('')
  // Shell 通知桥（反馈批重做）：一键配置 PowerShell profile + 一键测试
  const [bridgeBusy, setBridgeBusy] = useState(false)
  const [bridgeMsg, setBridgeMsg] = useState('')
  const setNotify = async (patch: Partial<NotifyConfig>) => {
    const next = { ...notifyCfg, ...patch }
    setNotifyCfg(next)
    saveNotifyConfig(next)
    if (next.tasks || next.review || next.digest) {
      if (!isDesktopApp() && typeof Notification !== 'undefined' && Notification.permission !== 'granted') {
        const p = await Notification.requestPermission()
        setNotifyMsg(p === 'granted' ? '浏览器通知已授权' : '浏览器没有给通知权限——检查浏览器站点的通知设置')
      } else if (isDesktopApp()) {
        setNotifyMsg('桌面通知已就绪（首次发通知时系统可能再确认一次）')
      }
    } else {
      setNotifyMsg('')
    }
  }

  const doExport = async () => {
    const act = useActivity.getState()
    act.start('export-backup', '正在全量导出备份', '/settings?tab=data')
    const bundle = await buildBackupBundle()
    const now = new Date()
    const stamp = `${monthLocal(now).replace('-', '')}-${String(now.getDate()).padStart(2, '0')}-${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}`
    downloadFile(`pwork-backup-${stamp}.json`, JSON.stringify(bundle, null, 2), 'application/json')
    const at = now.toISOString()
    writeLastBackupAt(at)
    setLastBackup(at)
    act.end('export-backup', { ok: true, label: '全量导出完成' })
  }

  const addInterest = () => {
    const v = interestDraft.trim().replace(/^#/, '')
    if (v && !config.interests.includes(v)) setConfig({ interests: [...config.interests, v] })
    setInterestDraft('')
  }
  const addDislike = () => {
    const v = dislikeDraft.trim().replace(/^#/, '')
    if (v && !config.dislikes.includes(v)) setConfig({ dislikes: [...config.dislikes, v] })
    setDislikeDraft('')
  }

  return (
    <section className="settings-page content-wide">
      <div className="page-head">
        <h1>设置</h1>
        <span className="sub">凭据只存本机，永不进备份</span>
        <div className="right">
          <Link to="/welcome" className="btn-ghost">↩ 首访引导</Link>
        </div>
      </div>

      <div className="settings-layout">
        <SettingsNav
          tabs={SETTINGS_TABS}
          active={tab}
          onSelect={(id) => setSearchParams({ tab: id }, { replace: true })}
          ariaLabel="设置分类"
        />

        <div className="settings-content">

      <div className="set-card" data-tab="prefs" style={{ display: tab === 'prefs' ? undefined : 'none' }}>
        <h2>显示设置</h2>
        <div className="desc">字号、阅读行宽与界面字体——让工具适配你的眼睛，改完立即生效并记住</div>
        <div className="set-body">
          <div className="set-row">
            <label>界面字号</label>
            <div className="seg" role="group" aria-label="界面字号缩放">
              {FONT_SCALE_OPTIONS.map((o) => (
                <button
                  key={o.value}
                  type="button"
                  className={prefs.fontScale === o.value ? 'on' : ''}
                  aria-pressed={prefs.fontScale === o.value}
                  onClick={() => setPrefs({ fontScale: o.value })}
                >
                  {o.label}
                </button>
              ))}
            </div>
            <span className="val" style={{ color: 'var(--ink-faint)', fontSize: 'var(--fs-xs)' }}>
              全界面等比缩放，信息密集页也看得清
            </span>
          </div>
          <div className="set-row">
            <label>阅读行宽</label>
            <div className="seg" role="group" aria-label="阅读行宽">
              {READING_WIDTH_OPTIONS.map((o) => (
                <button
                  key={o.value}
                  type="button"
                  className={prefs.readingWidth === o.value ? 'on' : ''}
                  aria-pressed={prefs.readingWidth === o.value}
                  onClick={() => setPrefs({ readingWidth: o.value })}
                >
                  {o.label}
                </button>
              ))}
            </div>
            <span className="val" style={{ color: 'var(--ink-faint)', fontSize: 'var(--fs-xs)' }}>
              速记编辑器与条目阅读窗的正文宽度
            </span>
          </div>
          <div className="set-row">
            <label>界面字体</label>
            <div className="seg" role="group" aria-label="界面字体">
              {FONT_FAMILY_OPTIONS.map((o) => (
                <button
                  key={o.value}
                  type="button"
                  className={prefs.fontFamily === o.value ? 'on' : ''}
                  aria-pressed={prefs.fontFamily === o.value}
                  onClick={() => setPrefs({ fontFamily: o.value })}
                >
                  {o.label}
                </button>
              ))}
            </div>
            <span className="val" style={{ color: 'var(--ink-faint)', fontSize: 'var(--fs-xs)' }}>
              衬线适合长文阅读，等宽适合代码与对齐敏感场景
            </span>
          </div>
          <div className="set-row">
            <label></label>
            <button
              type="button"
              className="btn-ghost"
              style={{ flex: 'none' }}
              disabled={prefs.fontScale === DEFAULT_PREFS.fontScale && prefs.readingWidth === DEFAULT_PREFS.readingWidth && prefs.fontFamily === DEFAULT_PREFS.fontFamily}
              onClick={() => setPrefs(DEFAULT_PREFS)}
            >
              恢复默认
            </button>
          </div>
        </div>
      </div>

      <div className="set-card" data-tab="data" style={{ display: tab === 'data' ? undefined : 'none' }}>
        <h2>
          数据管理
          <InfoTip
            label="数据搬家说明"
            text={<>换电脑 / 换浏览器 / 换到桌面版时：① 在当前环境的这一页点「全量导出」，会得到一个 JSON 备份文件；② 在新环境这一页点「导入」选中该文件，所有数据合并进来（相同的按时间新者为准）。速记图片附件的字节不在 JSON 备份里（桌面版）——带附件走用「导出可读档案」的压缩包，或直接拷应用数据目录的 attachments 文件夹。</>}
          />
        </h2>
        <div className="desc">全量导出、导入、自动备份与备份位置——换机迁移也从这里走</div>
        <div className="set-body set-groups">

          {/* 危险操作区（恢复到导入前=清数据、删除副本）保持单列通栏+确认红键语义，不进双列网格（对照稿红线） */}
          <div className="help-cell help-span-full" id="sec-data-backup">
            <p className="help-cell-title">备份与恢复</p>
          <div className="set-row">
            <label>
              全量备份
              <InfoTip
                label="全量导出内容范围"
                text={<>导出内容：速记、信源、条目、采集设置、任务、目标、复盘（含行动项与洞察）、外部数据块。条目只含已评分和已保留的，未处理与已筛除的不导出。导入时相同内容按修改时间新者为准；FUPAN 旧版导出的文件也能导入。</>}
              />
            </label>
            <button type="button" className="btn-primary" style={{ flex: 'none' }} onClick={() => void doExport()}>
              全量导出
            </button>
              <label className="btn-ghost" style={{ cursor: 'pointer', flex: 'none', width: 'auto' }} title="可导入本应用的备份文件，也兼容 FUPAN 旧版导出">
                导入
                <input
                  type="file"
                  accept=".json,application/json"
                  style={{ display: 'none' }}
                  onChange={(e) => {
                    const f = e.target.files?.[0]
                    if (f) void doImport(f)
                    e.target.value = ''
                  }}
                />
              </label>
            <span className="val" style={{ color: 'var(--ink-faint)', fontSize: 'var(--fs-xs)' }}>
              {lastBackup ? `上次导出：${fmtLocal(lastBackup)}` : '还没有导出过'}
            </span>
          </div>
          {preSnapAt && (
            <div className="set-row">
              <label>导入前快照</label>
              <span className="val" style={{ fontSize: 'var(--fs-xs)' }}>
                {fmtLocal(preSnapAt)} 导入前的完整数据（只保留最近一份，下次导入时覆盖）
              </span>
              <button
                type="button"
                className="btn-ghost"
                style={{ flex: 'none' }}
                title="清空当前数据，恢复到这份快照保存时的状态"
                onClick={() => {
                  void confirmDialog({ title: `恢复到 ${fmtLocal(preSnapAt)} 导入前的状态？`, body: '当前数据会先被清掉，再由快照导回。', danger: true, confirmLabel: '恢复' }).then((ok) => { if (ok) void doRestoreSnapshot() })
                }}
              >
                恢复到导入前
              </button>
            </div>
          )}
          {quarInfo && (
            <div className="set-row">
              <label>数据突然减少时的副本</label>
              <span className="val" style={{ fontSize: 'var(--fs-xs)' }}>
                {fmtLocal(quarInfo.at)} 发现数据突然变少时自动留的一份副本
                {quarInfo.where === 'file' ? `（备份文件夹里的 ${quarInfo.fileName}）` : '（存在应用本地存储）'}；确认数据没问题后可取走或删除
              </span>
              <button type="button" className="btn-ghost" style={{ flex: 'none' }} title="把这份副本下载成 JSON 文件" onClick={() => void downloadQuarantine()}>
                取走副本
              </button>
              <button
                type="button"
                className="btn-ghost"
                style={{ flex: 'none' }}
                title="删除这份副本的记录（桌面版备份文件夹里的文件会留在原地，可自行删除）"
                onClick={() => {
                  void confirmDialog({ title: '删除这份突变时的数据副本？', body: '删除后这份副本不再显示；桌面版备份文件夹里的文件会留在原地。', danger: true, confirmLabel: '删除' }).then(async (ok) => {
                    if (!ok) return
                    await clearQuarantine()
                    setQuarInfo(null)
                  })
                }}
              >
                删除副本
              </button>
            </div>
          )}
          {/* 自动备份与备份位置同属备份语义，重排进上方通栏格（行内容零改动） */}
          <div className="set-row">
            <label>自动备份</label>
            <div className="radio" role="radiogroup" aria-label="自动备份开关">
              <button type="button" className={autoBk.enabled ? 'on' : ''} onClick={() => setAutoBackup({ enabled: true })} aria-pressed={autoBk.enabled}>
                开
              </button>
              <button
                type="button"
                className={!autoBk.enabled ? 'on' : ''}
                onClick={() => {
                  // 关闭自动备份必须过知情确认（2026-11-09 用户定稿：默认强制备份，退出需知情同意）——
                  // 数据安全三道闸少一道后，误删/损坏/覆盖安装事故将没有任何自动可恢复副本
                  if (autoBk.enabled) {
                    void confirmDialog({
                      title: '关闭自动备份？',
                      body: '关闭后，日常的误删、文件损坏、覆盖安装事故将没有任何自动可恢复副本；浏览器版清除浏览数据会连数据一起清掉。数据安全三道闸会少一道，且事后无法追溯。',
                      danger: true,
                      confirmLabel: '仍要关闭（我了解风险）',
                      cancelLabel: '保持开启',
                    }).then((ok) => { if (ok) setAutoBackup({ enabled: false }) })
                  } else {
                    setAutoBackup({ enabled: true })
                  }
                }}
                aria-pressed={!autoBk.enabled}
              >
                关
              </button>
            </div>
            {/* 自动备份已关闭时周期不可调（开关没开，调周期没有意义），视觉同步降级 */}
            <div className="radio" role="radiogroup" aria-label="自动备份周期" style={autoBk.enabled ? undefined : { opacity: 0.45 }}>
              {[7, 14, 30].map((d) => (
                <button key={d} type="button" disabled={!autoBk.enabled} className={autoBk.everyDays === d ? 'on' : ''} onClick={() => setAutoBackup({ everyDays: d })} aria-pressed={autoBk.everyDays === d}>
                  {d === 30 ? '每月' : d === 14 ? '每两周' : '每周'}
                </button>
              ))}
            </div>
            <span className="val val-block" style={{ color: 'var(--ink-faint)', fontSize: 'var(--fs-xs)' }}>
              {autoBk.enabled
                ? `到期后打开应用自动备份${isDesktopApp() ? '到应用数据目录的 backups 文件夹' : backupDirName ? `到「${backupDirName}」文件夹` : '到浏览器下载文件夹'}${autoBk.lastAt ? `（上次自动备份：${fmtLocal(autoBk.lastAt)}）` : '（还没备份过，下次打开应用时执行）'}`
                : '本地优先应用，建议开启——数据只存在这台电脑上'}
            </span>
          </div>
          {customBackupDirSupported() && (
            <div className="set-row">
              <label>备份位置</label>
              <button
                type="button"
                className="btn-ghost"
                onClick={() => {
                  void pickBackupDir()
                    .then((name) => {
                      setBackupDirName(name)
                      setBkMsg(name ? `自动备份将写入「${name}」文件夹（授权一次长期有效）` : '未选择文件夹')
                    })
                    .catch(() => setBkMsg('未选择文件夹'))
                }}
              >
                选择文件夹…
              </button>
              {backupDirName && (
                <>
                  <span className="val" style={{ color: 'var(--ink-faint)', fontSize: 'var(--fs-xs)' }}>当前：{backupDirName}</span>
                  <button
                    type="button"
                    className="mini-btn"
                    onClick={() => {
                      void clearBackupDir().then(() => {
                        setBackupDirName(null)
                        setBkMsg('已恢复为浏览器下载文件夹')
                      })
                    }}
                  >
                    恢复默认
                  </button>
                </>
              )}
              {!backupDirName && (
                <span className="val" style={{ color: 'var(--ink-faint)', fontSize: 'var(--fs-xs)' }}>
                  默认存到浏览器下载文件夹；选一个自己的文件夹，授权一次后自动备份直接写进去
                </span>
              )}
              {bkMsg && (
                <span className="val" style={{ fontSize: 'var(--fs-xs)', color: 'var(--ink-soft)' }}>{bkMsg}</span>
              )}
            </div>
          )}

          {importMsg && (
            <div className="run-banner" style={{ marginTop: 'var(--sp-3)' }} data-testid="import-msg" role="status">
              {importMsg}
            </div>
          )}
          </div>
          <div className="help-cell" id="sec-data-export">
            <p className="help-cell-title">导出带走</p>
          <div className="set-row">
            <label>可读档案</label>
            <button type="button" className="btn-ghost" style={{ flex: 'none' }} title="每条数据一个 Markdown 文件的压缩包：可直接阅读、可导入其他工具，也可原样导回" onClick={() => void doExportArchive()}>
              导出可读档案
            </button>
            {isDesktopApp() && (
              <button type="button" className="btn-ghost" style={{ flex: 'none' }} title="清空并按当前数据重建 vault 镜像文件夹（AppData\\vault）——镜像损坏或文件缺失时使用" onClick={() => void doRebuildMirror()}>
                重建镜像文件夹
              </button>
            )}
            {mirrorMsg && (
              <span className="val" style={{ color: 'var(--ink-faint)', fontSize: 'var(--fs-xs)' }}>
                {mirrorMsg}
              </span>
            )}
            <label className="btn-ghost" style={{ cursor: 'pointer', flex: 'none', width: 'auto' }} title="选择解压后的档案文件夹（或多选 .md 文件），数据按修改时间新者为准合并进来">
              导入可读档案
              <input
                type="file"
                multiple
                accept=".md,text/markdown"
                {...({ webkitdirectory: '' } as Record<string, string>)}
                style={{ display: 'none' }}
                onChange={(e) => {
                  if (e.target.files?.length) void doImportArchive(e.target.files)
                  e.target.value = ''
                }}
              />
            </label>
            <span className="val" style={{ color: 'var(--ink-faint)', fontSize: 'var(--fs-xs)' }}>
              人类可读的带走格式；恢复用上方的全量导出
            </span>
          </div>
          </div>
          <div className="help-cell" id="sec-data-import">
            <p className="help-cell-title">从其他工具导入</p>
          <div className="set-row">
            <label>书签 / 稍后读</label>
            <label className="btn-ghost" style={{ cursor: 'pointer', flex: 'none', width: 'auto' }} title="选择浏览器「导出书签」或 Raindrop / Pocket / Instapaper 导出的 HTML 文件；按网址去重，可重复导入，文件夹会转为标签">
              导入书签 / 稍后读
              <input
                type="file"
                accept=".html,.htm,text/html"
                style={{ display: 'none' }}
                onChange={(e) => {
                  const f = e.target.files?.[0]
                  if (f) void doImportBookmarks(f)
                  e.target.value = ''
                }}
              />
            </label>
            <span className="val" style={{ color: 'var(--ink-faint)', fontSize: 'var(--fs-xs)' }}>
              把浏览器书签与稍后读（Raindrop / Pocket / Instapaper）带进条目库，历史数据搬家第一步
            </span>
          </div>
          <div className="set-row">
            <label>Markdown 文件夹</label>
            <label className="btn-ghost" style={{ cursor: 'pointer', flex: 'none', width: 'auto' }} title="选择 Obsidian / Logseq / 思源导出的文件夹或任意 md 库；宽容导入为速记（无需特定格式），按内容去重，文件夹转为标签">
              导入 Markdown 文件夹
              <input
                type="file"
                multiple
                accept=".md,text/markdown"
                {...({ webkitdirectory: '' } as Record<string, string>)}
                style={{ display: 'none' }}
                onChange={(e) => {
                  if (e.target.files?.length) void doImportMarkdownFolder(e.target.files)
                  e.target.value = ''
                }}
              />
            </label>
            <span className="val" style={{ color: 'var(--ink-faint)', fontSize: 'var(--fs-xs)' }}>
              Obsidian / Logseq / 思源等任意 Markdown 库搬为速记，原样保留正文
            </span>
          </div>
          <div className="set-row">
            <label>笔记应用数据</label>
            <label className="btn-ghost" style={{ cursor: 'pointer', flex: 'none', width: 'auto' }} title="flomo：导出的 HTML；Notion：导出的 zip（Markdown & CSV）；Evernote / 印象笔记：导出的 .enex。按内容去重，导入为速记">
              导入笔记应用数据
              <input
                type="file"
                accept=".zip,.html,.htm,.enex"
                style={{ display: 'none' }}
                onChange={(e) => {
                  const f = e.target.files?.[0]
                  if (f) void doImportNoteApp(f)
                  e.target.value = ''
                }}
              />
            </label>
            <span className="val" style={{ color: 'var(--ink-faint)', fontSize: 'var(--fs-xs)' }}>
              flomo（HTML）/ Notion（zip）/ Evernote·印象笔记（.enex）
            </span>
          </div>
          </div>
          {isDesktopApp() && (
            <div className="help-cell" id="sec-data-api">
              <p className="help-cell-title">外部接入</p>
            {/* 令牌、说明、接入文档按钮同组亲密排布（用户指认 2026-12-16 亲密原则：说明紧贴令牌，
                与后续分组拉开）；书签脚本 details 删除——插件形态（extension/）已替代；
                开发接口文档不再铺开，整份 Markdown 一键复制发给 AI 助手 */}
            <div className="set-row" style={{ rowGap: 'var(--sp-1)', alignItems: 'flex-start' }}>
              <label style={{ paddingTop: 2 }}>外部接入</label>
              <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 'var(--sp-2)', alignItems: 'flex-start' }}>
                <div style={{ display: 'flex', gap: 'var(--sp-3)', alignItems: 'center', flexWrap: 'wrap' }}>
                  <span className="val" style={{ fontSize: 'var(--fs-xs)', fontFamily: 'Cascadia Code, Consolas, monospace', userSelect: 'all' }}>
                    {libToken ?? '读取中…'}
                  </span>
                  <button
                    type="button"
                    className="btn-ghost"
                    style={{ flex: 'none' }}
                    title="复制接入令牌到剪贴板"
                    onClick={() => {
                      if (!libToken) return
                      void navigator.clipboard
                        .writeText(libToken)
                        .then(() => toast('ok', '接入令牌已复制'))
                        .catch(() => toast('error', '复制失败——请手动选中复制'))
                    }}
                  >
                    复制令牌
                  </button>
                </div>
                <span className="val" style={{ color: 'var(--ink-faint)', fontSize: 'var(--fs-xs)', lineHeight: 1.7 }}>
                  把这串令牌交给要接入的程序或 AI 助手，它就能往你的速记与待办里写内容（只增不删）。
                </span>
                <button
                  type="button"
                  className="btn-ghost"
                  onClick={() => {
                    if (!libToken) return
                    void navigator.clipboard
                      .writeText(accessDoc(libToken))
                      .then(() => toast('ok', '接入说明已复制——直接发给你的 AI 助手，它就能完成接入'))
                      .catch(() => toast('error', '复制失败——请手动选中复制'))
                  }}
                >
                  复制接入说明（发给 AI 助手）
                </button>
              </div>
            </div>
            </div>
          )}
          {isDesktopApp() && (
            <div className="help-cell" id="sec-data-clip">
              <p className="help-cell-title">剪贴板历史</p>
              <div className="set-row">
                <label>记录剪贴板</label>
                <span className="val" style={{ fontSize: 'var(--fs-xs)', lineHeight: 1.8, color: 'var(--ink-faint)' }}>
                  {clipOn
                    ? `开启中——复制过的文字、文件、截图可按全局热键找回（现存 ${clipCount ?? 0} 条，上限 50 条自动淘汰最旧）`
                    : '默认关闭。开启后复制的文字、文件、截图会留一份本地历史（热键 Ctrl+` 呼出浮层，键位设置里可改）'}
                </span>
                <button type="button" className={clipOn ? 'btn-ghost' : 'btn-primary'} style={{ flex: 'none' }} onClick={toggleClipHistory}>
                  {clipOn ? '暂停记录' : '开启记录'}
                </button>
                <button type="button" className="btn-ghost" style={{ flex: 'none' }} disabled={(clipCount ?? 0) === 0} onClick={() => void clearClipHistory()}>
                  清空历史
                </button>
              </div>
              <p className="val" style={{ fontSize: 'var(--fs-xs)', color: 'var(--accent-text)', lineHeight: 1.8, margin: 0 }}>
                注意：复制的密码等敏感内容也会被记录（本机存储，不进备份不进云端，上限 50 条）——用完记得清空。
              </p>
            </div>
          )}
          <div className="help-cell" id="sec-data-status">
            <p className="help-cell-title">本机状态</p>
          {!isDesktopApp() && storage?.supported && (
            <div className="set-row">
              <label>存储保护</label>
              <span className="val" style={{ fontSize: 'var(--fs-xs)' }}>
                {storage.persisted
                  ? '已开启：浏览器承诺不清除本应用的数据'
                  : '未开启：磁盘紧张时浏览器可能清除本应用数据（仍建议开自动备份）'}
                {storage.usage != null && ` · 已用 ${humanBytes(storage.usage)}${storage.quota ? ` / 配额约 ${humanBytes(storage.quota)}` : ''}`}
              </span>
              {!storage.persisted && (
                <button type="button" className="btn-ghost" style={{ flex: 'none' }} title="向浏览器申请持久化存储保护，通常直接生效、无需确认" onClick={() => void applyPersistence()}>
                  申请持久化保护
                </button>
              )}
            </div>
          )}
          <div className="set-row">
            <label>库内数据</label>
            <span className="val tnum">
              速记 {noteCount} 条 · 信源 {sources.length} 个 · 条目 {items.length} 条（近30天）· 回收站 {trashCount} · 备份格式 v2
            </span>
          </div>
          </div>
        </div>
      </div>

      <div className="set-card" data-tab="collect" style={{ display: tab === 'collect' ? undefined : 'none' }}>
        <h2>采集设置</h2>
        <div className="desc">写清你关注的领域——越相关越可能进日报；随使用随时调整</div>
        <div className="set-body set-groups">
          <div className="help-cell" id="sec-collect-interest">
            <p className="help-cell-title">兴趣与屏蔽</p>
          <div className="set-row">
            <label>兴趣域</label>
            <div className="chips" style={{ flex: 1 }}>
              {config.interests.map((t) => (
                <button
                  key={t}
                  type="button"
                  className="chip on"
                  title="点击移除"
                  onClick={() => setConfig({ interests: config.interests.filter((x) => x !== t) })}
                >
                  {t} ×
                </button>
              ))}
              <input
                className="input"
                style={{ maxWidth: 140 }}
                placeholder="添加后回车"
                value={interestDraft}
                onChange={(e) => setInterestDraft(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && addInterest()}
                aria-label="添加兴趣域"
              />
            </div>
          </div>
          <div className="set-row">
            <label>屏蔽词</label>
            <div className="chips" style={{ flex: 1 }}>
              {config.dislikes.map((t) => (
                <button
                  key={t}
                  type="button"
                  className="chip on"
                  title="点击移除"
                  onClick={() => setConfig({ dislikes: config.dislikes.filter((x) => x !== t) })}
                >
                  {t} ×
                </button>
              ))}
              <input
                className="input"
                style={{ maxWidth: 140 }}
                placeholder="命中即筛除"
                value={dislikeDraft}
                onChange={(e) => setDislikeDraft(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && addDislike()}
                aria-label="添加屏蔽词"
              />
            </div>
          </div>
          <div className="set-row">
            <label>AI 兴趣画像</label>
            <button type="button" className="btn-ghost" disabled={profileBusy} onClick={() => {
              setProfileBusy(true)
              setProfileMsg('')
              void refreshInterestProfile()
                .then((r) => setProfileMsg(r.ok ? `词表已更新：${r.words} 个关键词` : `未执行：${r.error}`))
                .catch((e) => setProfileMsg(`失败：${e instanceof Error ? e.message : String(e)}（词表未动）`))
                .finally(() => setProfileBusy(false))
            }}>
              {profileBusy ? '归纳中…' : '用「多推」投票归纳兴趣域'}
            </button>
            <span className="val" style={{ color: 'var(--ink-faint)', fontSize: 'var(--fs-xs)' }}>
              {profileMsg || `据信息日报里你的「多推」投票归纳（需 ≥${PROFILE_MIN_WANTS} 条；攒够后打开应用也会自动更新）`}
            </span>
          </div>
          {/* 画像透视（第 12 批 backlog 35）：小 P 认为你关心什么、近 30 天实际命中如何——
              看得到才真正只属于你；命中 0 次的词也在列（画像失效词一眼可见） */}
          {(() => {
            const stats = interestHitStats(items, config.interests)
            const prof = (() => { try { return JSON.parse(localStorage.getItem('pwork-profile') ?? 'null') as { at: string; wants: number } | null } catch { return null } })()
            if (stats.length === 0) return null
            return (
              <div className="set-row" style={{ alignItems: 'flex-start' }}>
                <label>画像透视</label>
                <details style={{ flex: 1, minWidth: 0 }}>
                  <summary style={{ cursor: 'pointer', color: 'var(--accent-text)', fontSize: 'var(--fs-xs)' }}>
                    近 30 天命中 {stats.reduce((s, x) => s + x.hits, 0)} 条 · 点击展开每个兴趣词的实际命中
                  </summary>
                  <div style={{ paddingTop: 'var(--sp-2)', display: 'flex', flexWrap: 'wrap', gap: 'var(--sp-2)' }}>
                    {stats.map((s) => (
                      <span
                        key={s.word}
                        className="chip"
                        style={s.hits === 0 ? { opacity: 0.45 } : undefined}
                        title={s.hits > 0 && s.lastAt ? `最近一次命中：${fmtLocal(s.lastAt)}` : '近 30 天没有命中任何条目——词表里可能已经不需要它（点击上方词表可移除）'}
                      >
                        {s.word} · {s.hits} 条
                      </span>
                    ))}
                  </div>
                  {prof?.at && (
                    <div style={{ paddingTop: 'var(--sp-2)', fontSize: 'var(--fs-xs)', color: 'var(--ink-faint)' }}>
                      上次归纳：{fmtLocal(prof.at)} · 据 {prof.wants} 条「多推」投票
                    </div>
                  )}
                </details>
              </div>
            )
          })()}
          </div>
          <div className="help-cell" id="sec-collect-cloud">
            <p className="help-cell-title">云端与转接</p>
          <div className="set-row">
            <label>同步到云端</label>
            <button type="button" className="btn-ghost" onClick={() => void syncPrefsToCloud()}>
              把这份偏好推给云端
            </button>
            <span className="val" style={{ color: 'var(--ink-faint)', fontSize: 'var(--fs-xs)' }}>
              {prefsMsg || '配了云端 7×24 抓取才需要——云端用这份偏好给自动抓的内容打分'}
            </span>
          </div>
          <div className="set-row">
            <label>转接服务</label>
            <input
              className="input"
              style={{ flex: 1 }}
              placeholder="默认公共 rss2json（不稳定时可填自建地址，留空即用默认）"
              value={config.relayBase ?? ''}
              onChange={(e) => setConfig({ relayBase: e.target.value })}
              aria-label="RSS 转接服务地址"
            />
          </div>
          </div>
        </div>
      </div>


      <div className="set-card" data-tab="errors" style={{ display: tab === 'errors' ? undefined : 'none' }}>
        <h2>错误日志</h2>
        <div className="desc">程序出错时立即记录在这里：哪里出了什么问题、技术细节，供排查迭代。上限 300 条，最旧的先删。</div>
        <div className="set-body">
          {errors.length === 0 ? (
            <div className="val" style={{ color: 'var(--ink-faint)' }}>
              {errBusy ? '读取中…' : '没有记录到错误。'}
            </div>
          ) : (
            <div className="errlog-list" data-testid="errlog-list">
              {(errExpanded ? errors : errors.slice(0, 5)).map((e) => (
                <details key={e.id} className="errlog-item">
                  <summary>
                    <span className="errlog-time tnum">{fmtLocal(e.at)}</span>
                    <span className="errlog-kind">{ERR_KIND_LABEL[e.kind]}</span>
                    {e.platform && (
                      <span className="errlog-kind">
                        {e.platform === 'desktop' ? '桌面版' : '网页版'}{e.version ? ` · v${e.version}` : ''}
                      </span>
                    )}
                    <span className="errlog-where">{e.where}</span>
                    <span className="errlog-msg">{e.message}</span>
                  </summary>
                  <pre className="errlog-detail">{e.stack ?? e.detail ?? '（没有更多细节）'}</pre>
                </details>
              ))}
              {errors.length > 5 && (
                <button
                  type="button"
                  className="mini-btn"
                  style={{ marginTop: 'var(--sp-2)' }}
                  onClick={() => setErrExpanded((v) => !v)}
                >
                  {errExpanded ? `收起（只看最近 5 条）` : `展开全部 ${errors.length} 条`}
                </button>
              )}
            </div>
          )}
          <div className="set-row" style={{ marginTop: 'var(--sp-3)' }}>
            <button type="button" className="btn-ghost" disabled={errBusy} onClick={() => void refreshErrors()}>
              {errBusy ? '读取中…' : '↻ 刷新'}
            </button>
            <button
              type="button"
              className="btn-ghost"
              disabled={errors.length === 0}
              onClick={() => {
                const stamp = monthLocal(new Date()).replace('-', '') + String(new Date().getDate()).padStart(2, '0')
                downloadFile(`pwork-错误日志-${stamp}.md`, formatErrorLog(errors), 'text/markdown')
              }}
            >
              导出
            </button>
            <button
              type="button"
              className="btn-ghost"
              disabled={errors.length === 0}
              onClick={async () => {
                const ok = await confirmDialog({ title: `清空 ${errors.length} 条错误日志？`, body: '导出过的内容不受影响。', danger: true, confirmLabel: '清空' })
                if (!ok) return
                await clearErrors()
                await refreshErrors()
              }}
            >
              清空
            </button>
            {errors.length > 0 && (
              <span className="val" style={{ color: 'var(--ink-faint)', fontSize: 'var(--fs-xs)' }}>
                显示最近 50 条
              </span>
            )}
          </div>
        </div>
      </div>


      <div className="set-card" data-tab="ai" style={{ display: tab === 'ai' ? undefined : 'none' }}>
        <h2>
          AI 设置
          <InfoTip
            label="AI 数据边界说明"
            text={<>外发说明：使用 AI 时，被你主动调用的内容（提问、措辞检查、采集评分的字段）将发往上方配置的服务商；其余数据一律留在本机。网关模式下 Key 只存本机（桌面版 gateway.env / 浏览器版 .env.local），浏览器不接触。拔掉 AI，内置规则兜底，产品完整可用。</>}
          />
        </h2>
        <div className="desc">自带 Key，全工作台共用一把，复盘教练、写大纲、采集筛选都用到；不配或 AI 不可用时自动用内置规则，功能完整</div>
        <div className="set-body set-groups">
          <div className="help-cell" id="sec-ai-mode">
            <p className="help-cell-title">模式与厂商</p>
          <div className="set-row">
            <label>模式</label>
            <div className="radio">
              <button type="button" className={ai.mode === 'rule' ? 'on' : ''} onClick={() => saveAi({ ...ai, mode: 'rule' })}>不用 AI</button>
              <button type="button" className={ai.mode === 'llm' ? 'on' : ''} onClick={() => saveAi({ ...ai, mode: 'llm' })}>使用 AI</button>
            </div>
          </div>
          <div className="set-row" style={{ alignItems: 'flex-start' }}>
            <label>选厂商</label>
            <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 'var(--sp-2)' }}>
              <button
                type="button"
                className="btn-ghost"
                style={{ alignSelf: 'flex-start' }}
                aria-expanded={vendorPickerOpen}
                onClick={() => setVendorPickerOpen((v) => !v)}
              >
                {vendorPickerOpen ? '收起厂商列表 ▴' : '点我快速获取各大 AI 厂商 Key ▾'}
              </button>
              {vendorPickerOpen && (
                <>
                  <span className="val" style={{ fontSize: 'var(--fs-xs)', color: 'var(--ink-faint)' }}>
                    16 家厂商任选——点「拿 Key ↗」去官网申请（多为免费额度），回来在下面粘贴。不配 AI 也完全能用（内置规则兜底）。
                  </span>
                  <div className="ai-vendors">
                    {AI_VENDORS.map((v) => (
                      <div key={v.id} className={`ai-vendor${gwVendor === v.id ? ' on' : ''}`}>
                        <button
                          type="button"
                          className="ai-vendor-pick"
                          aria-pressed={gwVendor === v.id}
                          aria-label={`选${v.name}`}
                          onClick={() => {
                            setGwVendor(v.id)
                            // 规则模式下选厂商 = 用户要开始配 AI，自动切到 AI 模式免得再找开关
                            if (ai.mode === 'rule') saveAi({ ...ai, mode: 'llm', viaGateway: true, provider: v.id, gatewayUrl: ai.gatewayUrl || 'http://127.0.0.1:8788' })
                            else saveAi({ ...ai, provider: v.id })
                          }}
                        >
                          <b>{v.name}</b>
                          <span className="sub">{PROVIDER_PRESETS[v.id]?.model}</span>
                          {gwVendor === v.id && <span className="ai-vendor-check" aria-hidden>✓</span>}
                        </button>
                        <a href={v.keyPage} target="_blank" rel="noreferrer noopener">拿 Key ↗</a>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </div>
          </div>
          </div>
          <div className="settings-cols">
          {ai.mode === 'llm' && (
            <div className="help-cell" id="sec-ai-conn">
              <p className="help-cell-title">连接与密钥</p>
              <div className="set-row">
                <label>接入方式</label>
                {isDesktopApp() ? (
                  <>
                    <div className="radio">
                      <button type="button" className="on">本地网关（桌面版唯一方式）</button>
                    </div>
                    <span className="val val-block" style={{ fontSize: 'var(--fs-xs)', color: 'var(--ink-faint)' }}>
                      Key 只存本机应用数据目录的 gateway.env，浏览器接触不到
                    </span>
                  </>
                ) : (
                  <>
                    <div className="radio">
                      <button type="button" className={ai.viaGateway ? 'on' : ''} onClick={() => saveAi({ ...ai, viaGateway: true, gatewayUrl: ai.gatewayUrl || 'http://127.0.0.1:8788' })}>本地网关（推荐）</button>
                      <button type="button" className={!ai.viaGateway ? 'on' : ''} onClick={() => saveAi({ ...ai, viaGateway: false })}>浏览器直连</button>
                    </div>
                    <span className="val val-block" style={{ fontSize: 'var(--fs-xs)', color: 'var(--ink-faint)' }}>
                      {ai.viaGateway ? 'Key 只存本机源码目录的 .env.local，浏览器接触不到' : 'Key 明文存 localStorage，仅限本机个人使用'}
                    </span>
                  </>
                )}
              </div>
              {ai.viaGateway && isDesktopApp() && (
                <div className="set-row">
                  <label>网关状态</label>
                  <button
                    type="button"
                    className="btn-ghost"
                    onClick={async () => {
                      setAiTesting(true)
                      setAiTestMsg('')
                      try {
                        const r = await fetch('http://127.0.0.1:8788/health')
                        const j = (await r.json()) as { ok?: boolean; chatConfigured?: boolean; models?: { default?: string | null; heavy?: string | null; light?: string | null } }
                        setAiTestOk(Boolean(j.ok && j.chatConfigured))
                        const parts = [j.models?.default, j.models?.heavy && `重活 ${j.models.heavy}`, j.models?.light && `轻活 ${j.models.light}`].filter(Boolean)
                        setAiTestMsg(
                          j.ok && j.chatConfigured
                            ? `网关在线，Key 已配置${parts.length ? `（模型：${parts.join(' · ')}）` : ''}`
                            : '网关在线，但还没配置 Key——用下面「配置 Key」直接填，立即生效',
                        )
                      } catch {
                        setAiTestOk(false)
                        setAiTestMsg('无法连接网关——重启应用后再试')
                      } finally {
                        setAiTesting(false)
                      }
                    }}
                  >
                    {aiTesting ? '检测中…' : '测试网关'}
                  </button>
                  <span className="val val-block" style={{ color: 'var(--ink-faint)', fontSize: 'var(--fs-xs)' }}>
                    桌面版网关随应用内置运行（127.0.0.1:8788），地址固定不可改
                  </span>
                </div>
              )}
              {ai.viaGateway && !isDesktopApp() ? (
                <>
                  <div className="set-row">
                    <label>网关地址</label>
                    <input
                      className="input"
                      style={{ flex: 1 }}
                      value={ai.gatewayUrl ?? 'http://127.0.0.1:8788'}
                      aria-label="网关地址"
                      onChange={(e) => saveAi({ ...ai, gatewayUrl: e.target.value })}
                    />
                    <button
                      type="button"
                      className="btn-ghost"
                      onClick={async () => {
                        setAiTesting(true)
                        setAiTestMsg('')
                        try {
                          const base = (ai.gatewayUrl || 'http://127.0.0.1:8788').replace(/\/+$/, '')
                          const r = await fetch(`${base}/health`)
                          const j = (await r.json()) as { ok?: boolean; chatConfigured?: boolean; models?: { default?: string | null; heavy?: string | null; light?: string | null } }
                          setAiTestOk(Boolean(j.ok && j.chatConfigured))
                          const parts = [j.models?.default, j.models?.heavy && `重活 ${j.models.heavy}`, j.models?.light && `轻活 ${j.models.light}`].filter(Boolean)
                          setAiTestMsg(
                            j.ok && j.chatConfigured
                              ? `网关在线，Key 已配置${parts.length ? `（模型：${parts.join(' · ')}）` : ''}`
                              : '网关在线，但还没配置 Key——用下面「配置 Key」直接填，立即生效',
                          )
                        } catch {
                          setAiTestOk(false)
                          setAiTestMsg(isDesktopApp() ? '无法连接网关——重启应用后再试' : '无法连接网关——先在 app 目录运行 npm run gateway')
                        } finally {
                          setAiTesting(false)
                        }
                      }}
                    >
                      {aiTesting ? '检测中…' : '测试网关'}
                    </button>
                  </div>
                  {aiTestMsg && (
                    <div className="set-row">
                      <span className="val" style={{ fontSize: 'var(--fs-xs)', color: aiTestOk ? 'var(--ok)' : 'var(--danger)' }}>{aiTestMsg}</span>
                    </div>
                  )}
                  <div className="set-row">
                    <button
                      type="button"
                      className="btn-ghost"
                      disabled={usageBusy}
                      onClick={async () => {
                        setUsageBusy(true)
                        setUsageMsg('')
                        try {
                          const base = (ai.gatewayUrl || 'http://127.0.0.1:8788').replace(/\/+$/, '')
                          const r = await fetch(`${base}/usage`)
                          const j = (await r.json()) as { calls?: number; tokens?: number; byModel?: Record<string, number>; byPurpose?: Record<string, number>; since?: string | null }
                          const models = Object.entries(j.byModel ?? {})
                            .map(([m, t]) => `${m}：${t.toLocaleString()} tokens`)
                            .join('；')
                          // 按场景（调用点带的 purpose 标记；旧记录无标记归"未标记"）
                          const PURPOSE_LABEL: Record<string, string> = {
                            'research-ask': '调研问答',
                            'research-web': '联网调研',
                            'research-framework': '调研框架',
                            'article-draft': '文章草稿',
                            'article-analysis': '成稿分析',
                            'ppt-outline': 'PPT 大纲',
                            'report-summary': '周报摘要',
                            'review-coach': '复盘教练',
                            'review-reframe': '复盘改写',
                            'interest-profile': '兴趣归纳',
                            'connectivity-test': '连通测试',
                          }
                          const purposes = Object.entries(j.byPurpose ?? {})
                            .sort((a, b) => b[1] - a[1])
                            .map(([p, t]) => `${PURPOSE_LABEL[p] ?? p} ${t.toLocaleString()}`)
                            .join('；')
                          setUsageMsg(
                            j.calls
                              ? `近 30 天经网关 ${j.calls} 次调用，共 ${(j.tokens ?? 0).toLocaleString()} tokens。${models}${purposes ? `。按场景：${purposes}` : ''}`
                              : '还没有经网关调用的记录（直连模式的用量不在此统计）',
                          )
                        } catch {
                          setUsageMsg('无法读取用量——网关需为记账版并正在运行（npm run gateway）')
                        } finally {
                          setUsageBusy(false)
                        }
                      }}
                    >
                      {usageBusy ? '统计中…' : '查看网关用量'}
                    </button>
                    {usageMsg && <span className="val" style={{ fontSize: 'var(--fs-xs)', color: 'var(--ink-faint)' }}>{usageMsg}</span>}
                  </div>
                  <div className="set-row" style={{ alignItems: 'flex-start' }}>
                    <label>配置 Key</label>
                    <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 'var(--sp-2)' }}>
                      <span className="val" style={{ fontSize: 'var(--fs-xs)', color: 'var(--ink-faint)' }}>
                        当前厂商：<b style={{ color: 'var(--ink)' }}>{PROVIDER_PRESETS[gwVendor]?.name ?? gwVendor}</b>（{PROVIDER_PRESETS[gwVendor]?.model}）·
                        换厂商点上方「点我快速获取各大 AI 厂商 Key」，
                        <a href={AI_VENDORS.find((v) => v.id === gwVendor)?.keyPage} target="_blank" rel="noreferrer noopener">去官网拿 Key ↗</a>
                      </span>
                      <div style={{ display: 'flex', gap: 'var(--sp-2)', flexWrap: 'wrap' }}>
                        <input
                          className="input"
                          type="password"
                          style={{ maxWidth: 420 }}
                          placeholder={`粘贴${PROVIDER_PRESETS[gwVendor]?.name ?? ''}的 API Key`}
                          value={gwKey}
                          onChange={(e) => setGwKey(e.target.value)}
                          aria-label="网关 API Key"
                        />
                        <button type="button" className="btn-primary" disabled={gwKeyBusy} onClick={() => void saveGatewayKey()}>
                          {gwKeyBusy ? '测试中…' : '保存并测试'}
                        </button>
                      </div>
                      {gwKeyMsg && (
                        <div className={`notice${gwKeyMsg.ok ? ' notice-ok' : ' notice-warn'}`} role="status" data-testid="gw-key-msg">
                          {gwKeyMsg.text}
                        </div>
                      )}
                      <span className="val" style={{ fontSize: 'var(--fs-xs)', color: 'var(--ink-faint)' }}>
                        {isDesktopApp()
                          ? 'Key 写入本机应用数据目录的 gateway.env，立即生效无需重启；换厂商直接选卡重填。'
                          : 'Key 写入本机源码 app 目录的 .env.local（网关需在运行），立即生效无需重启。'}
                      </span>
                    </div>
                  </div>
                </>
              ) : (
                <>
                  <div className="set-row">
                    <label>Base URL</label>
                    <input className="input" value={ai.baseURL} onChange={(e) => saveAi({ ...ai, baseURL: e.target.value })} aria-label="Base URL" />
                  </div>
                  <div className="set-row">
                    <label>API Key</label>
                    <input className="input" type="password" value={ai.apiKey} placeholder="只存 localStorage，永不进备份" onChange={(e) => saveAi({ ...ai, apiKey: e.target.value })} aria-label="API Key" />
                  </div>
                  <div className="set-row">
                    <label></label>
                    <button type="button" className="btn-ghost" disabled={aiTesting} onClick={() => void testAi()} data-testid="ai-test">
                      {aiTesting ? '测试中…' : '测试连接'}
                    </button>
                    {aiTestMsg && <span className="val" style={{ fontSize: 'var(--fs-xs)', color: aiTestOk ? 'var(--ok)' : 'var(--danger)' }}>{aiTestMsg}</span>}
                  </div>
                </>
              )}
              <div className="set-row">
                <label>模型</label>
                {pinnedModel ? (
                  <span className="val val-block">
                    <b className="tnum">{pinnedModel}</b>
                    　<span style={{ fontSize: 'var(--fs-xs)', color: 'var(--ink-faint)' }}>由网关固定（保存厂商选择时自动更新，立即生效）</span>
                  </span>
                ) : (
                  <input
                    className="input"
                    value={ai.model}
                    placeholder="模型名"
                    onChange={(e) => saveAi({ ...ai, model: e.target.value })}
                    aria-label="模型"
                  />
                )}
              </div>
            </div>
          )}
          <AgentSection active={tab === 'ai'} />
          </div>
        </div>
      </div>

      <KeybindsCard active={tab === 'keys'} />
      <WheelSettingsCard active={tab === 'wheel'} />
      <IsleSettingsCard active={tab === 'isle'} />

      <CloudSyncCards active={tab === 'cloud'} />

      <div className="set-card" data-tab="notify" style={{ display: tab === 'notify' ? undefined : 'none' }}>
        <h2>通知设置</h2>
        <div className="desc">应用不在眼前时，把要紧事送到系统通知。每类每天最多提醒一次，不会变成噪音。</div>
        <div className="set-body set-groups">
          <div className="settings-cols">
          <div className="help-cell" id="sec-notify-items">
            <p className="help-cell-title">提醒项</p>
          {([
            ['tasks', '待办到期', '有过期未办的待办时早上提醒一次'],
            ['review', '复盘节奏', '距上次复盘超过一周时提醒一次'],
            ['digest', '日报就绪', '云端抓到当天新内容时提醒一次（需配置云端）'],
          ] as [keyof NotifyConfig, string, string][]).map(([key, label, desc]) => (
            <div className="set-row" key={key}>
              <label>{label}</label>
              <span className="val" style={{ fontSize: 'var(--fs-xs)' }}>{desc}</span>
              <button
                type="button"
                className={notifyCfg[key] ? 'btn-primary' : 'btn-ghost'}
                style={{ flex: 'none', minWidth: 64 }}
                aria-pressed={notifyCfg[key]}
                onClick={() => void setNotify({ [key]: !notifyCfg[key] })}
              >
                {notifyCfg[key] ? '已开启' : '已关闭'}
              </button>
            </div>
          ))}
          {notifyMsg && <div className="set-row"><label></label><span className="val" style={{ fontSize: 'var(--fs-xs)' }}>{notifyMsg}</span></div>}
          </div>
          {isDesktopApp() && (
            <div className="help-cell" id="sec-notify-bridge">
              <p className="help-cell-title">Shell 通知桥</p>
            <div className="set-row" style={{ alignItems: 'flex-start' }}>
              <label>Shell 通知桥</label>
              <span className="val val-block" style={{ fontSize: 'var(--fs-xs)' }}>
                配置后，命令行里任意长命令的结尾加一段 pdone，PWORK 就弹通知。
                <span className="chips" style={{ marginTop: 6 }}>
                  <button
                    type="button"
                    className="btn-primary"
                    style={{ flex: 'none' }}
                    disabled={bridgeBusy}
                    onClick={() => {
                      setBridgeBusy(true)
                      setBridgeMsg('')
                      invoke<string>('shell_bridge_install')
                        .then((msg) => {
                          setBridgeBusy(false)
                          setBridgeMsg(msg)
                        })
                        .catch((e: unknown) => {
                          setBridgeBusy(false)
                          setBridgeMsg(`配置失败：${e instanceof Error ? e.message : String(e)}`)
                        })
                    }}
                  >
                    {bridgeBusy ? '配置中…' : '一键配置'}
                  </button>
                  <button
                    type="button"
                    className="btn-ghost"
                    style={{ flex: 'none' }}
                    onClick={() => {
                      setBridgeMsg('')
                      fetch('http://127.0.0.1:8788/notify', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ title: 'PWORK', body: 'Shell 通知桥测试——看到这条就说明通了' }),
                      })
                        .then((r) => setBridgeMsg(r.ok ? '测试通知已发出（看屏幕右下角/通知中心）' : `网关返回 HTTP ${r.status}`))
                        .catch(() => setBridgeMsg('网关不在——桌面版网关随应用启动，确认应用在运行'))
                    }}
                  >
                    发送测试通知
                  </button>
                </span>
                {bridgeMsg && <><br /><span style={{ color: 'var(--ink-soft)' }}>{bridgeMsg}</span></>}
              </span>
            </div>
            <div className="term-demo" aria-label="用法示例">
              <div><span className="t-p">$</span> build <span className="t-cm">{'// 任何长命令'}</span></div>
              <div><span className="t-p">$</span> build <span className="t-op">&&</span> pdone 构建 done</div>
            </div>
            </div>
          )}
          </div>
          <div className="help-cell help-span-full">
          <div className="set-row">
            <label>说明</label>
            <span className="val" style={{ fontSize: 'var(--fs-xs)', color: 'var(--ink-faint)' }}>
              {isDesktopApp() ? '桌面版通知走系统通知中心；未配置的项不会发任何通知。' : '网页版需要浏览器授权通知权限（点开关时申请）；关着网页就完全不发。'}
            </span>
          </div>
          </div>
        </div>
      </div>
      <div className="set-card" data-tab="about" style={{ display: tab === 'about' ? undefined : 'none' }}>
        <h2>关于</h2>
        <div className="desc">本地优先的个人工作台 · 数据只属于你</div>
        <div className="set-body">
          <div className="set-row">
            <label>版本</label>
            <span className="val">v{__APP_VERSION__}（内测）</span>
          </div>
          {isDesktopApp() && (
            <div className="set-row" style={{ alignItems: 'flex-start', rowGap: 'var(--sp-1)' }} data-testid="upd-row">
              <label style={{ paddingTop: 2 }}>应用更新</label>
              <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 'var(--sp-2)', alignItems: 'flex-start' }}>
                <span className="val val-block" style={{ fontSize: 'var(--fs-xs)' }}>
                  {upd.phase === 'idle' && '点「检查更新」，有新版本会自动下载，重启应用即完成升级'}
                  {upd.phase === 'checking' && '正在检查…'}
                  {upd.phase === 'latest' && '已是最新'}
                  {upd.phase === 'available' && <>发现新版本 v{upd.version}</>}
                  {upd.phase === 'downloading' && <>下载中 {humanSize(upd.received)}{upd.total ? ` / ${humanSize(upd.total)}` : ''}…</>}
                  {upd.phase === 'ready' && '新版本已就位，重启应用后生效'}
                  {upd.phase === 'error' && `检查或安装失败：${upd.message}`}
                </span>
                {upd.phase === 'available' && upd.notes && (
                  <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--ink-soft)', lineHeight: 1.8 }}>
                    {(() => {
                      const entries = upd.notes.split('\n').filter((l) => l.trim()).map((l) => {
                        const sep = l.indexOf('|')
                        return sep > 0
                          ? { category: l.slice(0, sep).trim(), text: l.slice(sep + 1).trim() }
                          : { category: '更新', text: l.trim() }
                      })
                      const MAX = 10
                      const groups: { category: string; items: { text: string }[] }[] = []
                      for (const e of entries.slice(0, MAX)) {
                        const g = groups.find((x) => x.category === e.category)
                        if (g) g.items.push(e)
                        else groups.push({ category: e.category, items: [e] })
                      }
                      const overflow = entries.length - Math.min(entries.length, MAX)
                      return (
                        <>
                          {groups.map((g) => (
                            <div key={g.category} style={{ marginBottom: 'var(--sp-1)' }}>
                              <div style={{ fontWeight: 600, color: 'var(--ink)' }}>{g.category}</div>
                              <ol style={{ margin: '2px 0 0', paddingLeft: 20 }}>
                                {g.items.map((e, i) => (
                                  <li key={i}>{e.text}</li>
                                ))}
                              </ol>
                            </div>
                          ))}
                          {overflow > 0 && (
                            <a href="https://loganlink0.github.io/pwork/#changelog" target="_blank" rel="noreferrer noopener" style={{ color: 'var(--accent-text)' }}>
                              还有 {overflow} 条更新内容——去产品发布页查看全部 →
                            </a>
                          )}
                        </>
                      )
                    })()}
                  </div>
                )}
                {(upd.phase === 'idle' || upd.phase === 'latest' || upd.phase === 'error') && (
                  <button type="button" className="btn-ghost" style={{ flex: 'none' }} onClick={() => void doCheckUpdate()}>检查更新</button>
                )}
                {upd.phase === 'available' && (
                  <button type="button" className="btn-primary" style={{ flex: 'none' }} onClick={() => void doInstallUpdate()}>下载并安装</button>
                )}
                {upd.phase === 'ready' && (
                  <button type="button" className="btn-primary" style={{ flex: 'none' }} onClick={() => void restartToUpdate()}>重启应用</button>
                )}
              </div>
            </div>
          )}
          <div className="set-row">
            <label>数据存放</label>
            <span className="val">全部数据存本机——桌面版在应用数据目录（SQLite 主库 pwork.db + 附件与镜像文件夹），网页版在浏览器 IndexedDB——换机迁移用「数据」页的全量导出与导入</span>
          </div>
          <div className="set-row">
            <label>AI 数据边界</label>
            <span className="val">只有你主动触发的 AI 调用会把对应内容发往你配置的服务商，其余数据一律不出本机（详见「AI」页底部的说明）</span>
          </div>
          <div className="set-row">
            <label>首访引导</label>
            <span className="val">
              <Link className="btn-ghost" to="/welcome" onClick={() => localStorage.removeItem('pwork-welcomed')}>重看首访引导 →</Link>
            </span>
          </div>
          {/* 内测群入口（UX 批·P2）：过期二维码下架，唯一引导指向 Discussions——不再展示死信息 */}
          <div className="set-row" style={{ alignItems: 'flex-start' }}>
            <label>交流与反馈</label>
            <span className="val">
              <a href="https://github.com/LoganLink0/pwork/discussions" target="_blank" rel="noreferrer noopener">GitHub Discussions →</a>
              <span style={{ color: 'var(--ink-faint)', fontSize: 'var(--fs-xs)', marginLeft: 'var(--sp-2)' }}>
                想法、提问、展示；内测微信群入口也在这里不定期发布
              </span>
            </span>
          </div>
        </div>
      </div>
        </div>

        {/* 宽幅双栏右栏（第二批）：状态速览——实时状态点击跳对应设置卡；窄屏整体隐藏。
            第 7 批补「本页小节」卡（与帮助页同款交互）：按当前分类列分组卡锚点，点击平滑直达；
            条件格按当前状态列入（AI 连接格、通知 Shell 桥、数据外部接入格），无分格的分类不渲染 */}
        <aside className="wide-aside" aria-label="状态速览">
          <div className="aside-card">
            <h3>状态速览</h3>
            <div className="kv">
              <span>自动备份</span>
              <b style={{ color: autoBk.enabled ? 'var(--ok)' : undefined }}>{autoBk.enabled ? `开 · 每 ${autoBk.everyDays} 天` : '已关闭'}</b>
            </div>
            <div className="kv">
              <span>AI 接入</span>
              <b style={{ color: ai.mode === 'llm' ? 'var(--ok)' : undefined }}>{ai.mode === 'llm' ? '已接入' : '规则模式（未接 AI）'}</b>
            </div>
            <div className="kv"><span>上次全量备份</span><b>{lastBackup ? `${lastBackup.slice(5, 10)} ${lastBackup.slice(11, 16)}` : '从未'}</b></div>
            <div className="kv"><span>版本</span><b>v{__APP_VERSION__}（内测）</b></div>
          </div>
          <div className="aside-card">
            <h3>常用入口</h3>
            <div className="kv"><span>错误日志</span><button type="button" className="mini-btn" onClick={() => setSearchParams({ tab: 'errors' }, { replace: true })}>错误日志 →</button></div>
            <div className="kv"><span>AI 接入</span><button type="button" className="mini-btn" onClick={() => setSearchParams({ tab: 'ai' }, { replace: true })}>AI 设置 →</button></div>
            <div className="kv"><span>外观与字号</span><button type="button" className="mini-btn" onClick={() => setSearchParams({ tab: 'prefs' }, { replace: true })}>显示设置 →</button></div>
          </div>
          {(() => {
            const sections: { id: string; label: string }[] = []
            if (tab === 'data') {
              sections.push(
                { id: 'sec-data-backup', label: '备份与恢复' },
                { id: 'sec-data-export', label: '导出带走' },
                { id: 'sec-data-import', label: '从其他工具导入' },
              )
              if (isDesktopApp()) sections.push({ id: 'sec-data-api', label: '外部接入' })
              if (isDesktopApp()) sections.push({ id: 'sec-data-clip', label: '剪贴板历史' })
              sections.push({ id: 'sec-data-status', label: '本机状态' })
            } else if (tab === 'collect') {
              sections.push(
                { id: 'sec-collect-interest', label: '兴趣与屏蔽' },
                { id: 'sec-collect-cloud', label: '云端与转接' },
              )
            } else if (tab === 'keys') {
              sections.push(
                { id: 'sec-keys-global', label: '全局键位' },
                { id: 'sec-keys-app', label: '应用内键位' },
              )
            } else if (tab === 'wheel') {
              sections.push(
                { id: 'sec-wheel-slots', label: '轮盘格位' },
                { id: 'sec-wheel-actions', label: '可选动作' },
              )
            } else if (tab === 'isle') {
              sections.push(
                { id: 'sec-isle-display', label: '显示与收纳' },
                { id: 'sec-isle-pos', label: '位置' },
              )
            } else if (tab === 'notify') {
              sections.push({ id: 'sec-notify-items', label: '提醒项' })
              if (isDesktopApp()) sections.push({ id: 'sec-notify-bridge', label: 'Shell 通知桥' })
            } else if (tab === 'cloud') {
              sections.push(
                { id: 'sec-cloud-conn', label: '连接配置' },
                { id: 'sec-cloud-sync', label: '同步与连通' },
                { id: 'sec-cloud-schedule', label: '云端抓取时间' },
                { id: 'sec-cloud-device', label: '设备同步' },
              )
            } else if (tab === 'ai') {
              sections.push({ id: 'sec-ai-mode', label: '模式与厂商' })
              if (ai.mode === 'llm') sections.push({ id: 'sec-ai-conn', label: '连接与密钥' })
            }
            if (sections.length === 0) return null
            return (
              <div className="aside-card">
                <h3>本页小节</h3>
                {sections.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    className="btn-ghost"
                    style={{ display: 'block', width: '100%', textAlign: 'left', padding: '4px 0', border: 'none', background: 'none', color: 'var(--ink-soft)', fontSize: 'var(--fs-sm)', cursor: 'pointer' }}
                    onClick={() => document.getElementById(s.id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
                  >
                    {s.label}
                  </button>
                ))}
              </div>
            )
          })()}
        </aside>
      </div>
    </section>
  )
}
