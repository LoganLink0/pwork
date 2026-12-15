import { create } from 'zustand'
import { applyTheme, loadTheme, saveTheme, type ThemePref } from '../engine/appearance'
import { applyAndSavePrefs, loadPrefs, type Prefs } from '../engine/prefs'
import { useNotifyHub } from '../engine/notifyCenter'

/** 壳级 UI 状态：命令面板 / 速记浮层开闭 + 主题偏好 + 显示设置（顶栏与设置页共享）。
 *  轮盘不在此管理：它是独立无焦点小窗（label=wheel），开关由 Rust 热键直控 */
interface UiState {
  paletteOpen: boolean
  /** 面板打开来源：littlep（问小 P 圆钮）时输入框占位切换为提问式（2026-11-10 问小 P 衍生优化） */
  paletteVia: 'key' | 'littlep'
  /** 问小 P 是否有一问进行中（3.1 logo 动效：圆钮思考态联动；面板关闭/回答完成即复位） */
  askBusy: boolean
  /** 最近一次回答完成的时间戳（0=无）：圆钮据此播放一次「答好了」轻点弹跳 */
  askDoneAt: number
  quickOpen: boolean
  /** 剪贴板历史浮层（0.1.29 项 49，主窗 overlay 形态——与速记浮层同款） */
  clipOpen: boolean
  theme: ThemePref
  prefs: Prefs
  openPalette: (via?: 'key' | 'littlep') => void
  closePalette: () => void
  setAskBusy: (busy: boolean) => void
  setAskDone: () => void
  openQuick: () => void
  closeQuick: () => void
  openClip: () => void
  closeClip: () => void
  setTheme: (pref: ThemePref) => void
  /** 显示设置改动：应用 CSS 变量 + 持久化 + 同步状态 */
  setPrefs: (patch: Partial<Prefs>) => void
  /** PWA 新版本就绪（prompt 模式）：Topbar 出更新按钮，点击应用并刷新 */
  updateReady: boolean
  applyUpdate: () => void
  setUpdateReady: (ready: boolean, apply?: () => void) => void
}

export const useUi = create<UiState>((set) => ({
  paletteOpen: false,
  paletteVia: 'key',
  askBusy: false,
  askDoneAt: 0,
  quickOpen: false,
  clipOpen: false,
  theme: loadTheme(),
  prefs: loadPrefs(),
  openPalette: (via = 'key') => set({ paletteOpen: true, paletteVia: via }),
  closePalette: () => set({ paletteOpen: false }),
  setAskBusy: (busy) => set({ askBusy: busy }),
  setAskDone: () => set({ askBusy: false, askDoneAt: Date.now() }),
  // 速记浮层与通知面板互斥（外部审查 P1：两个浮层同屏互相遮挡、Esc 语义混乱）：
  // 打开速记先收起通知面板；反向（开面板收速记）在 NotifyBell 的开关处做
  openQuick: () => {
    useNotifyHub.getState().setOpen(false)
    set({ quickOpen: true })
  },
  closeQuick: () => set({ quickOpen: false }),
  openClip: () => {
    useNotifyHub.getState().setOpen(false)
    set({ clipOpen: true })
  },
  closeClip: () => set({ clipOpen: false }),
  setTheme: (pref) => {
    applyTheme(pref)
    saveTheme(pref)
    set({ theme: pref })
  },
  setPrefs: (patch) => {
    const next = applyAndSavePrefs(patch)
    set({ prefs: next })
  },
  updateReady: false,
  applyUpdate: () => set((s) => { s.applyUpdate?.(); return { updateReady: false } }),
  setUpdateReady: (ready, apply) => set({ updateReady: ready, applyUpdate: ready ? (apply ?? (() => location.reload())) : undefined }),
}))
