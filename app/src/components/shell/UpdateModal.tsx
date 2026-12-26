import { useUpdateStore } from '../../store/update'

/** 更新弹层（UX 批·P1）：侧栏版本号徽标点击弹出——新版号+更新内容+下载进度+重启完成。
 *  下载与重启经 store（引擎 updater 的 downloadAndInstall/restartToUpdate）。 */
export function UpdateModal() {
  const { state, modalOpen, progress, download, restart, setModalOpen } = useUpdateStore()
  if (!modalOpen) return null

  const close = () => {
    if (state.phase === 'downloading') return // 下载中不允许关（防断更）
    setModalOpen(false)
  }

  return (
    <div className="update-modal-mask" role="dialog" aria-label="应用更新" onClick={close}>
      <div className="update-modal" onClick={(e) => e.stopPropagation()}>
        <div className="um-head">
          <b>应用更新</b>
          {state.phase !== 'downloading' && (
            <button type="button" className="um-x" aria-label="关闭" onClick={close}>×</button>
          )}
        </div>

        {state.phase === 'available' && (
          <>
            <div className="um-ver">新版本 v{state.version} 可更新</div>
            {state.notes && <div className="um-notes">{state.notes}</div>}
            <button type="button" className="btn-primary um-go" onClick={() => void download()}>
              立即下载更新
            </button>
            <div className="um-hint">下载完成后重启应用即完成升级，数据不受影响。</div>
          </>
        )}

        {state.phase === 'downloading' && (
          <>
            <div className="um-ver">正在下载更新…{progress !== null ? ` ${progress}%` : ''}</div>
            <div className="um-bar"><i style={{ width: `${progress ?? 5}%` }} /></div>
            <div className="um-hint">下载完成后会提示重启。</div>
          </>
        )}

        {state.phase === 'ready' && (
          <>
            <div className="um-ver">更新已就绪</div>
            <button type="button" className="btn-primary um-go" onClick={() => void restart()}>
              重启应用完成升级
            </button>
          </>
        )}
      </div>
    </div>
  )
}
