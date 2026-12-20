import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { gatherReportData, type ReportData, type ReportMode } from '../../../engine/reportData'
import { todayLocal } from '../../../engine/datetime'
import { cssVar } from '../../../engine/brand'

/** 数据快照卡片（输出 O3）：闭环率/目标/洞察 → 分享卡片图（Canvas，复用 v3 配色） */
export function DataCard() {
  const [data, setData] = useState<ReportData | null>(null)
  const [loadErr, setLoadErr] = useState<{ mode: ReportMode; msg: string } | null>(null)
  const [mode, setMode] = useState<ReportMode>('weekly')
  const [shot, setShot] = useState<{ mode: ReportMode; url: string } | null>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const prev = useRef<string | null>(null)
  const gatherSeq = useRef(0)

  useEffect(() => {
    // 并发守卫 + 失败兜底（盲审 P2：失败时生成按钮永久禁用无原因）；
    // 错误/成品带 mode 标记渲染期比对——切周期旧图自动失效，effect 内不做同步 setState
    const seq = ++gatherSeq.current
    void gatherReportData(mode)
      .then((d) => { if (seq === gatherSeq.current) { setData(d); setLoadErr(null) } })
      .catch((e) => { if (seq === gatherSeq.current) setLoadErr({ mode, msg: e instanceof Error ? e.message : String(e) }) })
  }, [mode])

  const loadErrNow = loadErr && loadErr.mode === mode ? loadErr.msg : ''
  const url = shot && shot.mode === mode ? shot.url : null

  const W = 1000
  const H = 700

  const generate = () => {
    if (!data) return
    const canvas = canvasRef.current ?? document.createElement('canvas')
    canvas.width = W
    canvas.height = H
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#faf9f7'
    ctx.fillRect(0, 0, W, H)
    ctx.fillStyle = cssVar('--p-ink-900', '#211e1a')
    ctx.font = '700 44px -apple-system, "PingFang SC", sans-serif'
    ctx.textBaseline = 'top'
    ctx.fillText(`PWORK ${mode === 'weekly' ? '周报' : '月报'}快照`, 72, 72)
    ctx.font = '400 26px -apple-system, sans-serif'
    ctx.fillStyle = '#97928a'
    ctx.fillText(data.rangeLabel, 72, 136)
    const stats: [string, string][] = [
      [data.tasks.closureRate + '%', '任务闭环率'],
      [String(data.tasks.closed.length), '本期闭环'],
      [String(data.insights.length), '新增洞察'],
      [String(data.goals.active.length), '进行中目标'],
    ]
    stats.forEach(([v, l], i) => {
      const x = 72 + (i % 2) * 440
      const y = 200 + Math.floor(i / 2) * 170
      ctx.fillStyle = '#ffffff'
      ctx.strokeStyle = cssVar('--p-paper-line-200', '#e8e2d5')
      ctx.lineWidth = 1
      ctx.fillRect(x, y, 400, 140)
      ctx.strokeRect(x, y, 400, 140)
      ctx.fillStyle = cssVar('--p-amber-400', '#d86018')
      ctx.fillRect(x, y, 6, 140)
      ctx.fillStyle = cssVar('--p-ink-900', '#211e1a')
      ctx.font = '700 52px -apple-system, sans-serif'
      ctx.fillText(v, x + 32, y + 34)
      ctx.fillStyle = '#97928a'
      ctx.font = '400 24px -apple-system, sans-serif'
      ctx.fillText(l, x + 32, y + 106)
    })
    ctx.fillStyle = '#97928a'
    ctx.font = '400 28px -apple-system, sans-serif'
    ctx.fillText(`PWORK · 个人工作台 · ${todayLocal()}`, 72, H - 90)

    if (prev.current) URL.revokeObjectURL(prev.current)
    const u = canvas.toDataURL('image/png')
    // data: URL 不需要 revoke；prev 只用于清掉可能的旧 object URL
    prev.current = null
    canvasRef.current = canvas
    setShot({ mode, url: u })
  }

  return (
    <section className="settings content-wide">
      <div className="page-head">
        <h1>{mode === 'weekly' ? '周报' : '月报'}导出为数据卡片</h1>
        <span className="sub">本期关键数字 → 分享卡片图（Canvas 本地渲染）</span>
        <div className="right">
          <Link to="/output" className="btn-ghost">← 输出工具箱</Link>
        </div>
      </div>

      {/* 宽幅双栏（第三批 C 形态）：左参数表单 + 右栏实时预览（改周期/生成后立即可见）；窄屏回落单列 */}
      <div className="wide-grid">
        <div className="main-col" style={{ minWidth: 0 }}>
          <div className="set-card">
            <div className="set-body">
              <div className="set-row">
                <label>周期</label>
                <div className="radio">
                  <button type="button" className={mode === 'weekly' ? 'on' : ''} onClick={() => setMode('weekly')}>周报</button>
                  <button type="button" className={mode === 'monthly' ? 'on' : ''} onClick={() => setMode('monthly')}>月报</button>
                </div>
                <button type="button" className="btn-primary" disabled={!data || Boolean(loadErrNow)} onClick={generate} data-testid="datacard-btn">生成卡片</button>
              </div>
              {loadErrNow && (
                <div className="notice" style={{ borderLeftColor: 'var(--danger)', marginTop: 'var(--sp-3)' }} role="alert">
                  数据汇总失败：{loadErrNow}——可切一下周期重试。
                </div>
              )}
              {url && (
                <div className="only-narrow" style={{ paddingTop: 'var(--sp-3)' }}>
                  <img src={url} alt="数据快照卡片" style={{ maxWidth: '100%', borderRadius: 'var(--r-md)', border: '1px solid var(--line)' }} />
                  <div className="set-row" style={{ paddingTop: 'var(--sp-2)' }}>
                    <a href={url} download={`pwork-snapshot-${data?.today ?? ''}.png`} className="btn-ghost" style={{ textDecoration: 'none' }}>下载 PNG</a>
                  </div>
                </div>
              )}
              <div className="set-row" style={{ marginTop: 'var(--sp-3)' }}>
                <span className="val" style={{ fontSize: 'var(--fs-xs)', color: 'var(--ink-faint)' }}>
                  生成后卡片出现在右侧——改周期重新生成即刷新；窄屏窗口下预览与下载回到这里。
                </span>
              </div>
            </div>
          </div>
        </div>

        <aside className="wide-aside only-wide" aria-label="卡片预览">
          <div className="aside-card">
            <h3>卡片预览</h3>
            {url ? (
              <>
                <img src={url} alt="数据快照卡片" style={{ width: '100%', borderRadius: 'var(--r-sm)', border: '1px solid var(--line)' }} />
                <a href={url} download={`pwork-snapshot-${data?.today ?? ''}.png`} className="btn-primary" style={{ display: 'block', textAlign: 'center', textDecoration: 'none', marginTop: 'var(--sp-2)' }}>
                  下载 PNG
                </a>
              </>
            ) : (
              <div style={{ border: '1px dashed var(--line-strong)', borderRadius: 'var(--r-sm)', padding: 'var(--sp-5) var(--sp-3)', textAlign: 'center', color: 'var(--ink-faint)', fontSize: 'var(--fs-xs)', lineHeight: 1.8 }}>
                点左侧「生成卡片」——<br />卡片会在这里实时出现
              </div>
            )}
          </div>
        </aside>
      </div>
    </section>
  )
}
