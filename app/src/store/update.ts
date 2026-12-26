/**
 * 应用更新全局状态（UX 批·P1，2026-12-26 用户拍板）：更新从「设置三级深的手动动作」
 * 升级为「启动静默检查 + 侧栏版本号常驻徽标 + 一键弹层更新」。启动检查失败完全静默
 * （网络波动是常态，不打扰）；手动检查（设置页）失败仍人话报错（原语义）。
 */
import { create } from 'zustand'
import { checkForUpdate, downloadAndInstall, restartToUpdate, type UpdateState } from '../engine/updater'

interface UpdateStore {
  state: UpdateState
  /** 静默检查的进行中标记（与手动 checking 区分，侧栏徽标不闪） */
  silentChecking: boolean
  /** 更新弹层开关（侧栏版本号徽标点击） */
  modalOpen: boolean
  /** 下载进度百分比（null=不定） */
  progress: number | null
  /** 静默检查（启动 15 秒后调；任何失败静默吞掉） */
  silentCheck: () => Promise<void>
  /** 手动检查（设置页按钮；失败抛人话错误由调用方展示） */
  manualCheck: () => Promise<UpdateState>
  download: () => Promise<void>
  restart: () => Promise<void>
  setModalOpen: (v: boolean) => void
}

export const useUpdateStore = create<UpdateStore>((set, get) => ({
  state: { phase: 'idle' },
  silentChecking: false,
  modalOpen: false,
  progress: null,

  silentCheck: async () => {
    if (get().silentChecking) return
    set({ silentChecking: true })
    try {
      const s = await checkForUpdate()
      set({ state: s })
    } catch {
      // 静默检查失败不打扰（网络波动是常态）；设置页手动检查仍会人话报错
    } finally {
      set({ silentChecking: false })
    }
  },

  manualCheck: async () => {
    const s = await checkForUpdate()
    set({ state: s })
    return s
  },

  download: async () => {
    set({ progress: 0 })
    await downloadAndInstall((received, total) => {
      const pct = total ? Math.round((received / total) * 100) : null
      set({ progress: pct })
    })
    set({ state: { phase: 'ready' } })
  },

  restart: async () => {
    await restartToUpdate()
  },

  setModalOpen: (v) => set({ modalOpen: v }),
}))
