import { useUpdateStore } from '../../store/update'

/** 更新弹层（UX 批·P1）：侧栏版本号徽标点击弹出——新版号+更新内容+下载进度+重启完成。
 *  下载与重启经 store（引擎 updater 的 downloadAndInstall/restartToUpdate）。
 *  内容分点分类（2026-12-27 用户拍板）：notes 每行「分类|内容」格式（新增/修复），
 *  按类分组 + 类内数字编号；总条数超 10 条引导到产品发布页看全部。 */

const MAX_ITEMS = 10
const CHANGELOG_URL = 'https://loganlink0.github.io/pwork/#changelog'

interface NoteEntry {
  category: string
  text: string
}

function parseNotes(notes: string): NoteEntry[] {
  return notes
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => {
      const sep = line.indexOf('|')
      if (sep > 0) return { category: line.slice(0, sep).trim(), text: line.slice(sep + 1).trim() }
      return { category: '更新', text: line.trim() }
    })
}

function groupByCategory(entries: NoteEntry[]): { category: string; items: NoteEntry[] }[] {
  const groups: { category: string; items: NoteEntry[] }[] = []
  for (const e of entries.slice(0, MAX_ITEMS)) {
    const g = groups.find((x) => x.category === e.category)
    if (g) g.items.push(e)
    else groups.push({ category: e.category, items: [e] })
  }
  return groups
}

export function UpdateModal() {
  const { state, modalOpen, progress, download, restart, setModalOpen } = useUpdateStore()
  if (!modalOpen) return null

  const close = () => {
    if (state.phase === 'downloading') return // 下载中不允许关（防断更）
    setModalOpen(false)
  }

  const entries = state.phase === 'available' && state.notes ? parseNotes(state.notes) : []
  const groups = groupByCategory(entries)
  const overflow = entries.length - Math.min(entries.length, MAX_ITEMS)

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
            {groups.length > 0 && (
              <div className="um-notes">
                {groups.map((g) => (
                  <div key={g.category} className="um-group">
                    <div className="um-group-title">{g.category}</div>
                    <ol className="um-group-list">
                      {g.items.map((e, i) => (
                        <li key={i}>{e.text}</li>
                      ))}
                    </ol>
                  </div>
                ))}
                {overflow > 0 && (
                  <a className="um-more" href={CHANGELOG_URL} target="_blank" rel="noreferrer noopener">
                    还有 {overflow} 条更新内容——去产品发布页查看全部 →
                  </a>
                )}
              </div>
            )}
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
