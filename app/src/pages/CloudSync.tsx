import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { loadCloudConfig, saveCloudConfig, lastSyncAt, testConnection, syncFromCloud, pushSourcesToCloud, syncIngestBlocks, getScheduleHours, pushScheduleHours, type CloudConfig } from '../db/cloudSync'
import { createPairing, parsePairingText } from '../db/pairing'
import { confirmDialog } from '../engine/confirm'
import QRCode from 'qrcode'
import { deviceId, loadSyncConfig, saveSyncConfig, syncNow, pullChangedRecords, type SyncConfig } from '../db/syncRecords'
import { fmtLocal } from '../engine/datetime'
import { recordError } from '../engine/errorLog'
import { useNotes } from '../store/notes'
import { useCollect } from '../store/collect'
import { InfoTip } from '../components/shell/InfoTip'
import { useTasks } from '../store/tasks'
import { useGoals } from '../store/goals'

/**
 * 设置 → 云端同步（2026-10-28 归位用户拍板：在设置的左侧分类导航里拆一项，不占侧栏工作区）。
 * 只放云端专属的事：连接配置、同步动作、抓取时间、设备同步。
 * 采集设置不在这一页：本地 设置 → 采集设置 是唯一入口，那边带「同步到云端」。
 */
export function CloudSyncCards({ active }: { active: boolean }) {
  const [cloud, setCloud] = useState<CloudConfig>(() => loadCloudConfig())
  const [cloudMsg, setCloudMsg] = useState<string | null>(null)
  const [cloudBusy, setCloudBusy] = useState(false)
  const [lastSync, setLastSync] = useState<string | null>(() => lastSyncAt())
  const [scheduleDraft, setScheduleDraft] = useState('')
  const [sync, setSyncState] = useState<SyncConfig>(() => loadSyncConfig())
  const [syncBusy, setSyncBusy] = useState(false)
  const [pairingText, setPairingText] = useState('')
  const [pairingImport, setPairingImport] = useState('')
  const [pairingMsg, setPairingMsg] = useState<string | null>(null)
  const [qrUrl, setQrUrl] = useState('')
  const [scanning, setScanning] = useState(false)
  const videoRef = useRef<HTMLVideoElement>(null)
  const scanStreamRef = useRef<MediaStream | null>(null)
  const scanningRef = useRef(false)

  const saveCloud = (next: CloudConfig) => {
    setCloud(next)
    saveCloudConfig(next)
  }
  const setSync = (next: SyncConfig) => {
    setSyncState(next)
    saveSyncConfig(next)
  }

  // 进到云端同步分类时拉一次抓取时间（组件随设置页常驻挂载，必须在 active 变化时拉，
  // 否则挂载即拉一次失败后就不再拉——用户配置好云端切进来输入框仍是空）。
  // 防重入用 ref：它是流程标记，不该参与渲染
  const scheduleLoadedRef = useRef(false)
  useEffect(() => {
    if (!active || scheduleLoadedRef.current) return
    scheduleLoadedRef.current = true
    void getScheduleHours().then((r) => {
      if (r.ok && r.hours) setScheduleDraft(r.hours.join(','))
    })
  }, [active])

  const doPair = async () => {
    setCloudMsg(null)
    setPairingMsg(null)
    try {
      const r = await createPairing()
      if (r.ok && r.text) {
        setPairingText(r.text)
        setQrUrl(await QRCode.toDataURL(r.text, { width: 240, margin: 1 }))
        setPairingMsg('已生成——手机点「扫码导入」对准二维码；没有摄像头就复制文本粘贴导入')
      } else {
        setPairingMsg(r.error ?? '生成失败')
      }
    } catch (e) {
      setPairingMsg(e instanceof Error ? e.message : '生成失败')
    }
  }

  const applyPairing = (text: string) => {
    const parsed = parsePairingText(text)
    if (!parsed) {
      setPairingMsg('格式不对——请用桌面生成的完整配对文本（或二维码）')
      return false
    }
    saveCloud({ ...cloud, endpoint: parsed.endpoint, token: parsed.code })
    setPairingImport('')
    setPairingMsg('已导入——点「立即同步」验证')
    return true
  }

  const doImportPairing = () => applyPairing(pairingImport)

  const stopScan = () => {
    scanningRef.current = false
    scanStreamRef.current?.getTracks().forEach((t) => t.stop())
    scanStreamRef.current = null
    setScanning(false)
  }

  /** 扫码导入：摄像头 + BarcodeDetector（Android Chrome 原生；不支持的浏览器提示回落粘贴） */
  const doStartScan = async () => {
    setPairingMsg(null)
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } })
      scanStreamRef.current = stream
      setScanning(true)
      scanningRef.current = true
      setTimeout(() => {
        const video = videoRef.current
        if (!video) return
        video.srcObject = stream
        void video.play()
        const Detector = (window as unknown as { BarcodeDetector?: new (o: { formats: string[] }) => { detect: (v: HTMLVideoElement) => Promise<{ rawValue: string }[]> } }).BarcodeDetector
        if (!Detector) {
          setPairingMsg('此浏览器不支持扫码（BarcodeDetector 不可用）——直接粘贴配对文本即可')
          stopScan()
          return
        }
        const detector = new Detector({ formats: ['qr_code'] })
        const tick = async (): Promise<void> => {
          if (!scanningRef.current) return
          try {
            const hits = await detector.detect(video)
            if (hits.length > 0) {
              const text = hits[0]!.rawValue
              stopScan()
              applyPairing(text)
              return
            }
          } catch { /* 帧未就绪，继续下一轮 */ }
          setTimeout(() => { void tick() }, 350)
        }
        void tick()
      }, 150)
    } catch {
      setPairingMsg('打不开摄像头——检查权限，或直接粘贴配对文本')
    }
  }

  useEffect(() => () => stopScan(), [])

  const doSync = async () => {
    setCloudBusy(true)
    setCloudMsg(null)
    try {
      const r = await syncFromCloud()
      setCloudMsg(r.ok ? `同步完成：新 ${r.newCount} 条 · 跳过 ${r.skipCount} 条（按指纹去重）` : `同步失败：${r.error}`)
      if (!r.ok) void recordError({ where: '云端同步.拉取', kind: 'app', message: `同步失败：${r.error}` }, { silent: true })
      if (r.ok) setLastSync(lastSyncAt())
      if (r.ok && r.newCount > 0) await useCollect.getState().load()
    } finally {
      setCloudBusy(false)
    }
  }

  const doPush = async () => {
    setCloudBusy(true)
    setCloudMsg(null)
    try {
      const r = await pushSourcesToCloud()
      setCloudMsg(r.ok ? `信源已推送：云端导入 ${r.imported} 个` : `推送失败：${r.error}`)
      if (!r.ok) void recordError({ where: '云端同步.推信源', kind: 'app', message: `推送失败：${r.error}` }, { silent: true })
    } finally {
      setCloudBusy(false)
    }
  }

  const doIngest = async () => {
    setCloudBusy(true)
    setCloudMsg(null)
    try {
      const r = await syncIngestBlocks()
      setCloudMsg(r.ok ? `推送数据已拉取：新 ${r.pulled} 块（在 输出 → 周报导出 → 外部数据块 查看）` : `拉取失败：${r.error}`)
    } finally {
      setCloudBusy(false)
    }
  }

  const doDeviceSync = async () => {
    setSyncBusy(true)
    setCloudMsg(null)
    try {
      const { pull, push } = await syncNow()
      const changed = pull.merged ?? 0
      if (changed > 0 || pull.configApplied) {
        await Promise.all([useNotes.getState().load(), useCollect.getState().load(), useTasks.getState().load(), useGoals.getState().load()])
      }
      setSync({ ...sync, lastSyncAt: new Date().toISOString(), lastPushed: push.pushed, lastPulled: pull.pulled })
      setCloudMsg(`同步完成：拉取 ${pull.pulled} 条（合并 ${changed} 条${pull.configApplied ? '，采集配置已更新' : ''}），推送 ${push.pushed} 条增量`)
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      setCloudMsg(`设备同步失败：${message}`)
      void recordError({ where: '云端同步.设备同步', kind: 'app', message: `设备同步失败：${message}` }, { silent: true })
    } finally {
      setSyncBusy(false)
    }
  }

  // 全量拉取（0.3h）：无视水位线把云端同步记录全部拉一遍合并——设备重建/长时间未同步后的一次性兜底
  const doFullPull = async () => {
    setSyncBusy(true)
    setCloudMsg(null)
    try {
      const pull = await pullChangedRecords({ full: true })
      const changed = pull.merged ?? 0
      if (changed > 0 || pull.configApplied) {
        await Promise.all([useNotes.getState().load(), useCollect.getState().load(), useTasks.getState().load(), useGoals.getState().load()])
      }
      setSync({ ...sync, lastSyncAt: new Date().toISOString(), lastPulled: pull.pulled })
      setCloudMsg(`全量拉取完成：云端共 ${pull.pulled} 条，合并 ${changed} 条${pull.configApplied ? '，采集配置已更新' : ''}`)
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      setCloudMsg(`全量拉取失败：${message}`)
      void recordError({ where: '云端同步.全量拉取', kind: 'app', message: `全量拉取失败：${message}` }, { silent: true })
    } finally {
      setSyncBusy(false)
    }
  }

  return (
    <div data-tab="cloud" style={{ display: active ? undefined : 'none' }}>
      <div className="set-card">
        <h2>连接</h2>
        <div className="desc">
          不确定自己需不需要云端？<Link to="/help">看帮助 → 配置指南</Link>——不配云端，一切功能照常。
          <b>大陆网络建议用 D1 直连</b>（workers.dev 域名常被阻断）。
        </div>
        <div className="set-body set-groups">
          {/* 连接卡按表单语义切三格（第 7 批）：连接配置 / 配对到手机（仅 D1 模式）/ 同步与连通 */}
          <div className="help-cell" id="sec-cloud-conn">
            <p className="help-cell-title">连接配置</p>
          <div className="set-row">
            <label>模式</label>
            <div className="radio" role="radiogroup" aria-label="同步模式">
              <button type="button" className={cloud.mode === 'd1' ? 'on' : ''} onClick={() => saveCloud({ ...cloud, mode: 'd1' })}>
                D1 直连（大陆推荐）
              </button>
              <button type="button" className={cloud.mode === 'endpoint' ? 'on' : ''} onClick={() => saveCloud({ ...cloud, mode: 'endpoint' })}>
                端点（workers.dev）
              </button>
            </div>
          </div>

          {cloud.mode === 'endpoint' ? (
            <>
              <div className="set-row">
                <label>同步端点</label>
                <input
                  className="input"
                  placeholder="https://pwork-collect.你的子域.workers.dev"
                  value={cloud.endpoint}
                  onChange={(e) => setCloud({ ...cloud, endpoint: e.target.value })}
                  onBlur={() => saveCloud(cloud)}
                  aria-label="同步端点"
                />
              </div>
              <div className="set-row">
                <label>访问 Token</label>
                <input
                  className="input"
                  type="password"
                  placeholder="部署向导结尾给你的 Token（只存本机）"
                  value={cloud.token}
                  onChange={(e) => { const next = { ...cloud, token: e.target.value }; setCloud(next); saveCloud(next) }}
                  aria-label="访问 Token"
                />
              </div>
            </>
          ) : (
            <>
              <div className="set-row">
                <label>
                  云端代理地址
                  <InfoTip
                    label="云端代理地址说明"
                    text={<>可选。手机浏览器连不到电脑的本地网关，需要填它才能走云端代理：填 https://pwork-api.loganlink0.cn（你部署的云端服务地址，在桌面版这里也能看到）。桌面版可不填——优先走本机网关，连不上才用它。</>}
                  />
                </label>
                <input
                  className="input"
                  placeholder="桌面可留空；手机端填云端服务地址（见右侧说明）"
                  value={cloud.endpoint}
                  onChange={(e) => setCloud({ ...cloud, endpoint: e.target.value })}
                  onBlur={() => saveCloud(cloud)}
                  aria-label="云端代理地址"
                />
              </div>
              <details className="adv-block">
                {/* 审计第二批④收尾（2026-12-03）：账户/数据库 ID 在部署完成与配对导入两条
                    主路径都会自动填好——手动部署或排查才需要动它们，折叠收纳（API Token
                    既有折叠同款形态）；字段值照常持久化，折叠不影响已填内容 */}
                <summary>部署或配对会自动填好账户 ID 与数据库 ID——手动部署、排查连接问题时展开填写</summary>
                <div className="set-row" style={{ marginTop: 'var(--sp-3)' }}>
                  <label>账户 ID</label>
                  <input
                    className="input"
                    value={cloud.accountId}
                    placeholder="32 位串（Cloudflare 控制台首页右侧）"
                    onChange={(e) => { const next = { ...cloud, accountId: e.target.value }; setCloud(next); saveCloud(next) }}
                    aria-label="账户 ID"
                  />
                </div>
                <div className="set-row">
                  <label>数据库 ID</label>
                  <input
                    className="input"
                    value={cloud.databaseId}
                    placeholder="部署向导建库后自动生成"
                    onChange={(e) => { const next = { ...cloud, databaseId: e.target.value }; setCloud(next); saveCloud(next) }}
                    aria-label="数据库 ID"
                  />
                </div>
                <div className="set-row" style={{ marginTop: 'var(--sp-3)' }}>
                  <label>
                    API Token
                    <InfoTip
                      label="凭据怎么填"
                      text={<>推荐：直接粘贴部署完成时输出的「端点地址 + Token」（ptk_ 开头那个）——填到上面两处即可，不用去 Cloudflare 控制台。也可以改用 Cloudflare API Token（约 2 分钟）：打开 <a href="https://dash.cloudflare.com/profile/api-tokens" target="_blank" rel="noreferrer noopener">dash.cloudflare.com/profile/api-tokens</a> → 创建令牌 → 自定义令牌 → 权限「账户 → D1 → 编辑」→ 复制粘贴。两种都能用。</>}
                    />
                  </label>
                  <input
                    className="input"
                    type="password"
                    placeholder="按下方指引在 Cloudflare 控制台创建（只显示一次）"
                    value={cloud.token}
                    onChange={(e) => { const next = { ...cloud, token: e.target.value }; setCloud(next); saveCloud(next) }}
                    aria-label="API Token"
                  />
                </div>
              </details>
            </>
          )}
          </div>
          {cloud.mode !== 'endpoint' && (
          <div className="help-cell" id="sec-cloud-pair">
            <p className="help-cell-title">配对到手机</p>
              <div className="set-row">
                <label>
                  配对到手机
                  <InfoTip
                    label="配对说明"
                    text={<>生成一行配对文本（含云端代理地址与配对码），发到手机粘贴导入——手机端全程不需要 Cloudflare 控制台。重新生成会让旧配对码作废。</>}
                  />
                </label>
                <div style={{ display: 'flex', gap: 8, flex: 1 }}>
                  <input className="input" readOnly value={pairingText} placeholder="点右侧「生成配对码」…" aria-label="配对文本" />
                  {pairingText ? (
                    <button type="button" className="btn-primary" style={{ padding: '8px 16px', fontSize: 14 }} onClick={() => { void navigator.clipboard.writeText(pairingText) }}>复制</button>
                  ) : (
                    <button type="button" className="btn-primary" style={{ padding: '8px 16px', fontSize: 14 }} onClick={() => void doPair()}>生成配对码</button>
                  )}
                </div>
                {qrUrl && (
                  <div style={{ display: 'flex', gap: 12, alignItems: 'center', flex: 1 }}>
                    <img src={qrUrl} width={120} height={120} alt="配对二维码" style={{ borderRadius: 10, border: '1px solid var(--line-strong)' }} />
                    <span style={{ fontSize: 13, color: 'var(--ink-faint)' }}>手机在同页点「扫码导入」对准此码；没有摄像头就复制上面文本粘贴</span>
                  </div>
                )}
              </div>
              <div className="set-row">
                <label>
                  从桌面导入
                  <InfoTip
                    label="导入说明"
                    text={<>手机端用：粘贴桌面「配对到手机」生成的文本，自动填好云端代理地址与凭据。注意：会覆盖本机已填的凭据——桌面端已配置好的不要点导入。</>}
                  />
                </label>
                <div style={{ display: 'flex', gap: 8, flex: 1 }}>
                  <input className="input" value={pairingImport} placeholder="手机端：粘贴配对文本，或点「扫码导入」" onChange={(e) => setPairingImport(e.target.value)} aria-label="配对文本导入" />
                  <button type="button" className="btn-primary" style={{ padding: '8px 16px', fontSize: 14 }} onClick={() => (scanning ? stopScan() : void doStartScan())}>{scanning ? '取消扫码' : '扫码导入'}</button>
                  <button type="button" className="btn-primary" style={{ padding: '8px 16px', fontSize: 14 }} onClick={doImportPairing}>导入</button>
                </div>
                {scanning && (
                  <div style={{ flex: 1 }}>
                    <video ref={videoRef} style={{ width: 240, borderRadius: 10, border: '1px solid var(--line-strong)' }} muted playsInline />
                    <div style={{ fontSize: 13, color: 'var(--ink-faint)' }}>对准桌面上的配对二维码…</div>
                  </div>
                )}
              </div>
              {pairingMsg && (
                <div className="set-row">
                  <label />
                  <span style={{ fontSize: 13, color: 'var(--accent-text)', flex: 1 }}>{pairingMsg}</span>
                </div>
              )}
          </div>
          )}

          <div className="help-cell" id="sec-cloud-sync">
            <p className="help-cell-title">同步与连通</p>
          <div className="set-row">
            <label>同步</label>
            <button type="button" className="btn-primary" disabled={cloudBusy} onClick={() => void doSync()} data-testid="cloud-sync">
              {cloudBusy ? '同步中…' : '立即同步'}
            </button>
            <button type="button" className="btn-ghost" disabled={cloudBusy} onClick={() => void doPush()}>
              推送信源清单
            </button>
            <button type="button" className="btn-ghost" disabled={cloudBusy} onClick={() => void doIngest()} data-testid="ingest-pull">
              拉取推送数据
            </button>
          </div>
          <div className="set-row">
            <label>连通</label>
            <button
              type="button"
              className="btn-ghost"
              disabled={cloudBusy}
              onClick={async () => {
                saveCloud(cloud)
                setCloudBusy(true)
                setCloudMsg(null)
                try {
                  const r = await testConnection()
                  setCloudMsg(r.message)
                } finally {
                  setCloudBusy(false)
                }
              }}
              data-testid="cloud-test"
            >
              测试连接
            </button>
            <span className="val" style={{ color: 'var(--ink-faint)', fontSize: 'var(--fs-xs)' }}>
              {lastSync ? `上次同步：${fmtLocal(lastSync)}` : '从未同步'}
            </span>
          </div>
          {cloudMsg && (
            <div className="run-banner" style={{ marginTop: 'var(--sp-3)' }} data-testid="cloud-msg" role="status">
              {cloudMsg}
            </div>
          )}
          </div>
        </div>
      </div>

      <div className="set-card" id="sec-cloud-schedule">
        <h2>云端抓取时间</h2>
        <div className="desc">云端 7×24 按北京时间整点自动抓信源，在这里改即生效，不用重新部署</div>
        <div className="set-body">
          <div className="set-row">
            <label>抓取整点</label>
            <input
              className="input"
              style={{ maxWidth: 260 }}
              placeholder="如 9,12,18,20,23（北京时间整点）"
              value={scheduleDraft}
              onChange={(e) => setScheduleDraft(e.target.value)}
              aria-label="云端抓取时间（北京时间整点，逗号分隔）"
            />
            <button
              type="button"
              className="btn-ghost"
              disabled={cloudBusy}
              onClick={async () => {
                const hours = scheduleDraft.split(/[,，\s]+/).map((s) => Number(s.trim())).filter((n) => Number.isInteger(n))
                setCloudBusy(true)
                setCloudMsg(null)
                const r = await pushScheduleHours(hours)
                setCloudMsg(r.message)
                setCloudBusy(false)
              }}
            >
              保存抓取时间
            </button>
          </div>
        </div>
      </div>

      <div className="set-card" id="sec-cloud-device">
        <h2>
          设备同步
          <InfoTip
            label="设备同步数据边界说明"
            text={<>外发明示：开启后你的数据<b>记录级</b>经你自己的 Cloudflare D1 中转（含速记/任务/调研发现等）——它只是管道，删掉云端表只断同步不丢数据，每台设备本地各有全量；需上方已按 D1 直连配置。删除通过「软删除记录」传播（备份可找回）。</>}
          />
        </h2>
        <div className="desc">手机和电脑都读写同一份数据：打开应用自动同步，只传各自变过的记录，相同记录以修改时间新者为准——各设备平权，没有谁是主设备</div>
        <div className="set-body">
          <div className="set-row">
            <label>同步开关</label>
            <div className="radio" role="radiogroup" aria-label="设备同步开关">
              <button type="button" className={sync.enabled ? 'on' : ''} onClick={() => setSync({ ...sync, enabled: true })} aria-pressed={sync.enabled}>开</button>
              <button type="button" className={!sync.enabled ? 'on' : ''} onClick={() => setSync({ ...sync, enabled: false })} aria-pressed={!sync.enabled}>关</button>
            </div>
            <span className="val" style={{ color: 'var(--ink-faint)', fontSize: 'var(--fs-xs)' }}>
              {sync.enabled ? '打开应用自动同步；首批是全量初始化，之后每轮只传增量' : '关着就完全不动'}
            </span>
          </div>
          <div className="set-row">
            <label>本机标识</label>
            <span className="val tnum">{deviceId()}</span>
            <button type="button" className="btn-primary" disabled={syncBusy} onClick={() => void doDeviceSync()} data-testid="device-sync">
              {syncBusy ? '同步中…' : '⇄ 立即同步'}
            </button>
            <button
              type="button"
              className="btn-ghost"
              disabled={syncBusy}
              title="无视增量水位，把云端全部同步记录拉一遍合并。设备重建或怀疑漏数据时用；日常同步不必点"
              onClick={() => {
                void confirmDialog({ title: '从云端全量拉取所有同步记录并合并？', body: '数据按修改时间新者为准，不会丢失本机较新的修改。', confirmLabel: '全量拉取' }).then((ok) => { if (ok) void doFullPull() })
              }}
            >
              从云端全量拉取
            </button>
            <span className="val" style={{ color: 'var(--ink-faint)', fontSize: 'var(--fs-xs)' }}>
              {sync.lastSyncAt ? `上次 ${fmtLocal(sync.lastSyncAt)}：拉 ${sync.lastPulled} / 推 ${sync.lastPushed} 条` : '还没同步过'}
            </span>
          </div>
        </div>
      </div>
    </div>
  )
}
