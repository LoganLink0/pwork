import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { MODULES } from '../content/help'
import { SOURCE_CATALOG, DOMAINS } from '../content/collect'
import { useCollect } from '../store/collect'
import { SourceCatalog } from '../modules/input/components/SourceCatalog'
import { KbdText } from '../components/shell/KbdText'
import { isDesktopApp } from '../engine/platform'
import { wheelLabelLive } from '../engine/keybinds'
import { saveAutoBackup, loadAutoBackup } from '../engine/autoBackup'
import { saveGatewayKeyAndTest } from '../engine/gatewayKey'
import { recordError } from '../engine/errorLog'
import {
  AI_VENDORS,
  DEFAULT_GATEWAY_URL,
  PROVIDER_PRESETS,
  loadCoachConfig,
  probeGateway,
  saveCoachConfig,
  type CoachProvider,
} from '../modules/review/engine/coach'

/**
 * 首访引导（/welcome）：宽卡左右分栏（2026-10-26 第三次返工定稿，VISUALMASTER 纪律）。
 * intent: 布局=左右分栏宽卡；主次：页面利用率优先，信息密度靠分栏摊薄。
 * 不变量：左栏模块说明与右栏视频卡同序同线；组块=组标题+紧凑内容（亲密）；
 * 步骤标记在卡外顶部 stepper（带步骤名，可点跳转），不进卡片。
 * 左栏=读区（标题/说明/提示，低密度），右栏=做区（操作组块）；第 1 步视频 2×2。
 * AI 卡与数据安全卡按运行环境只显示对应端的内容（桌面版/浏览器版各一套）；
 * 云端部署不上引导——进阶功能在 设置 → 云端连接 自助配置（2026-12-31 新用户视角整改）。
 */
const STEPS = ['认识工作台', '信源初始化', '采集设置', 'AI 功能（可选）', '数据安全'] as const

/** 左栏文案：每步「为什么/是什么」与提示（右栏只留操作，长说明全部收进这里摊薄密度） */
const STEP_GUIDES: { title: string; desc: string; tips?: string[] }[] = [
  {
    title: '从一条速记到一份周报',
    desc: '随手记下来 → 想法长成文章和报告 → 定期回顾，回顾里定下的行动回到待办。右边四个模块各配一段真实操作录屏。',
    tips: ['输入：速记浮层按 N 随手记、信息日报', '处理：Ctrl K 或 ⌘K 搜到你的全部内容；桌面版 {wheelKey} 呼出工具轮盘', '输出：周报月报、文章、调研', '回顾：引导式复盘、知识回访'],
  },
  {
    title: '挑你要读的',
    desc: `推荐信源目录里有 ${SOURCE_CATALOG.reduce((n, g) => n + g.sources.length, 0)} 个实测可用的源（${DOMAINS.length} 个领域），勾选后一次导入。不选也行，以后在信源页随时从「推荐信源目录」添加。`,
    tips: ['默认预选了各领域的精选源', '已导入过的会标注出来', '按地址去重，重复导入安全'],
  },
  {
    title: '教它你的口味',
    desc: '兴趣域给相关内容加分，屏蔽词整条滤除——信息日报的排序靠它。预置的是通用默认值，换成你自己的才有效。',
    tips: ['输入框敲字回车添加', '点胶囊即可移除'],
  },
  {
    title: '配不配都行',
    desc: '不配：信息筛选走本地规则、报告走内置模板，功能完整。配上自己在大模型厂商申请的 Key：多出 AI 复盘教练、AI 写大纲、联网调研。',
    tips: ['Key 只写进本机文件，不上传、不进备份', '保存即真实调用一次，通不通都明说'],
  },
  {
    title: '数据在你自己手里',
    desc: '所有数据默认存在你自己的电脑上。自动备份已默认开启（下面可调整），重要操作前还会自动留快照——想深入了解恢复与搬家的方法，随时看帮助页的「数据在哪、怎么丢不了」。',
    tips: ['桌面版备份写在应用数据目录，网页版备份在下载文件夹', '多设备同步属于进阶功能：随时可在 设置 → 云端连接 里自己部署，不弄也完全能用'],
  },
]

export function Welcome() {
  const navigate = useNavigate()
  const desktop = isDesktopApp()
  const [step, setStep] = useState(0)
  // 自动备份开关（第 5 步，默认勾上）：点「开始使用」才代用户开启；「跳过引导」不动配置。
  // 桌面版无配置时本就默认开启（见 loadAutoBackup），这个开关主要给浏览器版一个知情入口。
  const [autoBkOn, setAutoBkOn] = useState(true)
  // 信源导入回执（第 2 步 SourceCatalog onDone 回传）
  const [msg, setMsg] = useState<string | null>(null)
  const { config, setConfig } = useCollect()
  const [interestDraft, setInterestDraft] = useState('')
  const [dislikeDraft, setDislikeDraft] = useState('')

  // ── AI 直配（第 4 步）：厂商选择 + Key 输入 + 保存即连接测试 ──
  const [vendor, setVendor] = useState<CoachProvider>(() => loadCoachConfig().provider)
  const [apiKey, setApiKey] = useState('')
  const [aiBusy, setAiBusy] = useState(false)
  const [aiMsg, setAiMsg] = useState<{ ok: boolean; text: string } | null>(null)
  // AI 配置的真实状态：本地存过"已配置"不代表网关进程里真有 Key（gateway.env 可能没写），
  // 网关模式下必须探测 /health 才能下结论（2026-10-26 用户实测：引导页说配好了、实际全走不通）
  const [coachCfg, setCoachCfg] = useState(() => loadCoachConfig())
  const gwMode = coachCfg.mode === 'llm' && Boolean(coachCfg.viaGateway)
  const [gwProbe, setGwProbe] = useState<'checking' | 'ok' | 'nokey' | 'offline'>('checking')
  const gwUrl = coachCfg.gatewayUrl || DEFAULT_GATEWAY_URL
  useEffect(() => {
    if (!gwMode) return
    let alive = true
    void probeGateway(gwUrl).then((p) => {
      if (!alive) return
      setGwProbe(!p.online ? 'offline' : p.chatConfigured ? 'ok' : 'nokey')
    })
    return () => {
      alive = false
    }
  }, [gwMode, gwUrl])

  /** 走完或跳过都算完成（成熟实践：skippable，不再打扰），进入主界面或所选模块页 */
  const finish = (to = '/', persistBackup = false) => {
    if (persistBackup) {
      // 走完引导的用户按开关勾选态写入自动备份设置（默认开）；跳过引导的人没见过开关，不动配置
      saveAutoBackup({ ...loadAutoBackup(), enabled: autoBkOn })
    }
    localStorage.setItem('pwork-welcomed', '1')
    navigate(to)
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

  /** AI 保存并测试：桌面版经 invoke 写 gateway.env（热更新），浏览器版经网关 POST /key（热更新）；
   *  写完立即经网关真实调用一轮——通/不通都通知（2026-10-26 用户要求） */
  const saveAndTestAi = async () => {
    setAiBusy(true)
    setAiMsg(null)
    const r = await saveGatewayKeyAndTest(vendor, apiKey, gwUrl)
    if (r.ok) {
      saveCoachConfig({
        ...coachCfg,
        mode: 'llm',
        provider: r.vendor ?? vendor,
        baseURL: r.baseURL ?? '',
        apiKey: '',
        model: r.model ?? '',
        viaGateway: true,
        gatewayUrl: gwUrl,
      })
      setCoachCfg(loadCoachConfig())
      setGwProbe('ok')
      setAiMsg({ ok: true, text: `连接成功：AI 复盘教练、写大纲、联网调研现在可用了（${r.message}）` })
      setApiKey('')
    } else {
      setAiMsg({ ok: false, text: r.message })
      void recordError({ where: '引导.AI测试', kind: 'app', message: `AI 连接测试失败：${r.message}` }, { silent: true })
    }
    setAiBusy(false)
  }

  const last = step === STEPS.length - 1
  const guide = STEP_GUIDES[step]

  return (
    <div className="welcome-veil" role="dialog" aria-label="新手引导">
      <div className="welcome-stage">
        <div className="welcome-top">
          <h1 className="welcome-brand">欢迎使用 PWORK</h1>
          <nav className="welcome-steps" aria-label={`第 ${step + 1} 步，共 ${STEPS.length} 步`}>
            {STEPS.map((s, i) => (
              <button
                key={s}
                type="button"
                className={`welcome-step${i === step ? ' on' : i < step ? ' done' : ''}`}
                onClick={() => setStep(i)}
                aria-label={`第 ${i + 1} 步：${s}`}
                aria-current={i === step ? 'step' : undefined}
              >
                <span className="no">{i + 1}</span>
                <span className="name">{s}</span>
              </button>
            ))}
          </nav>
        </div>

        <div className="welcome-card">
          <div className="welcome-card-main">
            {/* 左栏：读区——这一步是什么、为什么、提示（低密度）；步骤名做大标题，导语做引题 */}
            <aside className="welcome-left">
              <span className="left-kicker">{guide.title}</span>
              <h2>{STEPS[step]}</h2>
              <p className="left-desc">{guide.desc}</p>
              {guide.tips && (
                <ul className="left-tips">
                  {guide.tips.map((t) => <li key={t}>{t.replace('{wheelKey}', wheelLabelLive())}</li>)}
                </ul>
              )}
            </aside>

            {/* 右栏：做区——操作组块 */}
            <div className="welcome-right">
              {step === 0 && (
                <div className="welcome-mods">
                  {MODULES.map((m) => (
                    <div className="welcome-mod" key={m.key}>
                      <video src={import.meta.env.BASE_URL + m.video} autoPlay loop muted playsInline aria-label={`${m.name}模块操作演示`} />
                      <div className="welcome-mod-body">
                        <b>{m.name} · {m.tagline}</b>
                        <span className="mod-desc"><KbdText text={m.desc} /></span>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {step === 1 && (
                <>
                  <SourceCatalog onDone={setMsg} />
                  {msg && <div className="run-banner" role="status">{msg}</div>}
                </>
              )}

              {step === 2 && (
                <>
                  <div className="wgroup">
                    <div className="wgroup-title">兴趣域<span className="sub">评分排序的加分项</span></div>
                    <div className="chips">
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
                        placeholder="添加后回车"
                        value={interestDraft}
                        onChange={(e) => setInterestDraft(e.target.value)}
                        onKeyDown={(e) => e.key === 'Enter' && addInterest()}
                        aria-label="添加兴趣域"
                      />
                    </div>
                  </div>
                  <div className="wgroup">
                    <div className="wgroup-title">屏蔽词<span className="sub">标题命中即整条滤除</span></div>
                    <div className="chips">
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
                        placeholder="添加后回车"
                        value={dislikeDraft}
                        onChange={(e) => setDislikeDraft(e.target.value)}
                        onKeyDown={(e) => e.key === 'Enter' && addDislike()}
                        aria-label="添加屏蔽词"
                      />
                    </div>
                  </div>
                </>
              )}

              {step === 3 && (
                <>
                  {coachCfg.mode === 'llm' && !coachCfg.viaGateway ? (
                    <div className="notice">✅ AI 已配置（浏览器直连模式）。想换成本地网关，在下面直接填 Key 即可。</div>
                  ) : gwMode && gwProbe === 'checking' ? (
                    <div className="notice">正在检查本地网关状态…</div>
                  ) : gwMode && gwProbe === 'ok' ? (
                    <div className="notice">✅ AI 已配置：网关在线，Key 已加载。想换厂商或换 Key，在下面直接改。</div>
                  ) : (
                    <>
                      {gwMode && gwProbe === 'nokey' && (
                        <div className="notice">⚠️ 网关在运行，但还没配置 Key——在下面选厂商、粘贴 Key 即可。</div>
                      )}
                      {gwMode && gwProbe === 'offline' && (
                        <div className="notice">
                          ⚠️ 本地网关没连上：{desktop ? '请重启应用' : '请在源码 app 目录运行 npm run gateway'}，回来再配。
                        </div>
                      )}
                    </>
                  )}
                  <div className="wgroup">
                    <div className="wgroup-title">① 选厂商，去官网拿 Key</div>
                    <div className="ai-vendors">
                      {AI_VENDORS.filter((v) => v.group !== '国际').map((v) => (
                        <div key={v.id} className={`ai-vendor${vendor === v.id ? ' on' : ''}`}>
                          <button type="button" className="ai-vendor-pick" aria-pressed={vendor === v.id} onClick={() => setVendor(v.id)}>
                            <b>{v.name}</b>
                            <span className="sub">{PROVIDER_PRESETS[v.id]?.model}</span>
                            {vendor === v.id && <span className="ai-vendor-check" aria-hidden>✓</span>}
                          </button>
                          <a href={v.keyPage} target="_blank" rel="noreferrer noopener">拿 Key ↗</a>
                        </div>
                      ))}
                    </div>
                    <p className="caption">OpenAI、Claude、Gemini、Grok、Groq 等国际厂商同样支持——配完引导后在 设置 → AI 里选。</p>
                  </div>
                  <div className="wgroup">
                    <div className="wgroup-title">② 粘贴 Key，保存即测试</div>
                    <div className="key-row">
                      <input
                        className="input"
                        type="password"
                        placeholder={`粘贴${PROVIDER_PRESETS[vendor]?.name ?? ''}的 API Key`}
                        value={apiKey}
                        onChange={(e) => setApiKey(e.target.value)}
                        aria-label="大模型 API Key"
                      />
                      <button type="button" className="btn-primary" disabled={aiBusy} onClick={() => void saveAndTestAi()}>
                        {aiBusy ? '测试中…' : '保存并测试'}
                      </button>
                    </div>
                    {aiMsg && (
                      <div className={`notice${aiMsg.ok ? ' notice-ok' : ' notice-warn'}`} role="status" data-testid="ai-test-msg">
                        {aiMsg.text}
                      </div>
                    )}
                    <p className="caption">
                      {desktop ? 'Key 写进本机 gateway.env，立即生效。' : 'Key 写进本机 .env.local，立即生效。'}
                      {' '}更多选项在 <button type="button" className="link-btn" onClick={() => finish('/settings?tab=ai')}>设置 → AI</button>。
                    </p>
                  </div>
                </>
              )}

              {step === 4 && (
                <>
                  <div className="wgroup">
                    <div className="wgroup-title">自动备份<span className="sub">防丢数据的安全网，建议保持开启</span></div>
                    <label className="key-row" style={{ display: 'flex', alignItems: 'center', gap: 'var(--sp-2)', cursor: 'pointer' }}>
                      <input type="checkbox" checked={autoBkOn} onChange={(e) => setAutoBkOn(e.target.checked)} />
                      <span>每周自动备份一次（周期随时可在 设置 → 数据 调整）</span>
                    </label>
                    <p className="caption">备份内容是全部数据的完整副本：{desktop ? '存在应用数据目录的 backups 文件夹，不联网。' : '存到浏览器下载文件夹，可再在 设置 → 数据 授权一个固定文件夹。'}</p>
                  </div>
                  <div className="wgroup">
                    <div className="wgroup-title">出错与恢复<span className="sub">任何情况都能回到你的数据</span></div>
                    <p className="caption">误删的内容都在回收站里，随时恢复；数据量骤减时应用会先隔离现场再弹恢复窗，一键从备份找回。恢复与搬家的完整方法在帮助页「数据在哪、怎么丢不了」一章。</p>
                    <div className="key-row">
                      <button type="button" className="btn-ghost" onClick={() => navigate('/help')}>看数据安全指南</button>
                      <button type="button" className="btn-ghost" onClick={() => navigate('/settings')}>去数据设置</button>
                    </div>
                  </div>
                </>
              )}
            </div>
          </div>

          <footer className="welcome-card-foot">
            <div className="skip-wrap">
              <button type="button" className="text-btn" onClick={() => finish()}>跳过引导</button>
              <span className="skip-hint">以后想再看：设置 → 关于 → 重看首访引导</span>
            </div>
            <div style={{ display: 'flex', gap: 'var(--sp-2)' }}>
              {step > 0 && (
                <button type="button" className="btn-ghost" onClick={() => setStep((s) => s - 1)}>上一步</button>
              )}
              {last ? (
                <button type="button" className="btn-primary" onClick={() => finish('/', true)}>开始使用 →</button>
              ) : (
                <button type="button" className="btn-primary" onClick={() => setStep((s) => s + 1)}>下一步</button>
              )}
            </div>
          </footer>
        </div>
      </div>
    </div>
  )
}
