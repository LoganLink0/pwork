import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type { Item, Note } from '../../../types/models'
import { fmtLocal, fmtCompact } from '../../../engine/datetime'
import { formatAudioDuration } from '../engine/rss'
import { TIER_LABEL } from '../engine/itemTier'
import { relatedNotes } from '../engine/related'
import { Icon } from '../../../components/shell/icons'
import { useNotes } from '../../../store/notes'
import { useCollect } from '../../../store/collect'
import { ArticleReader } from './ArticleReader'
const OT_LABEL: Record<NonNullable<Item['otFlag']>, { text: string; cls: string; icon: string }> = {
  opportunity: { text: '机会', cls: 'ot-opp', icon: 'target' },
  threat: { text: '威胁', cls: 'ot-threat', icon: 'alert' },
  trend: { text: '趋势', cls: 'ot-trend', icon: 'trending' },
}

export interface ItemCardProps {
  item: Item
  /** 展开详情（批注/筛选理由/字段） */
  expanded: boolean
  onToggle: () => void
  onVote: (vote: 'want' | 'meh' | 'no' | null) => void
  onNotes: (text: string) => void
  onKeep: () => void
  onCycleOt: () => void
  /** 转待办 → 任务库（不传则按钮禁用） */
  onConvert?: () => void
  /** 已转待办状态（按钮显示"已转待办"） */
  converted?: boolean
  /** 显示状态徽章与保留期标注（条目库视图） */
  showStage?: boolean
  /** 软删除（不传则按钮不显示）；删除后所有列表/日报/报告即刻过滤 */
  onDelete?: () => void
  /** 分层徽章（必看/可看/可略，按同日排名得出）；不传则不显示 */
  tier?: 'must' | 'may' | 'skip'
}

/** 条目卡：分层徽章 + 标题外链 + 摘要 + 元信息 + 三档投票 + 展开标注 */
export function ItemCard({ item, expanded, onToggle, onVote, onNotes, onKeep, onCycleOt, onConvert, converted, showStage, onDelete, tier }: ItemCardProps) {
  const [draftNotes, setDraftNotes] = useState<string | null>(null)
  const [reading, setReading] = useState(false)
  const a = item.annotation
  const ot = item.otFlag ? OT_LABEL[item.otFlag] : null
  const navigate = useNavigate()
  const createNote = useNotes((s) => s.create)
  const notes = useNotes((s) => s.notes)
  const reloadItem = useCollect((s) => s.reloadItem)
  // 相关旧内容（第 12 批 backlog 33 的关联半边）：展开详情时用条目标题+摘要当查询，
  // 词法关联引擎找最相关的旧速记（至少 2 词命中防假关联，5 万条内毫秒级）
  const related = useMemo(() => {
    if (!expanded) return []
    const pseudo = { id: item.id, title: item.title, body: item.summary ?? item.aiSummary ?? '' } as Note
    return relatedNotes(pseudo, notes, 2)
  }, [expanded, item.id, item.title, item.summary, item.aiSummary, notes])
  // 视频源（ytdlp）的条目是平台投稿链接，没有文章正文可读——不提供阅读入口
  const srcKind = useCollect((s) => s.sources.find((src) => src.id === item.sourceId)?.kind)
  const hasContent = Boolean(item.content)

  /** 条目 → 速记（写入 links.itemIds，双向挂接的另一半） */
  const writeNote = async () => {
    const note = await createNote({
      body: `【${item.title}】(${item.url})

`,
      tags: [],
      source: 'manual',
      links: { itemIds: [item.id], reviewIds: [], taskIds: [] },
    })
    navigate(`/input/notes/${note.id}`)
  }

  return (
    <div className="digest-item" data-testid="item-card">
      {/* 剪藏条目（用户主动捕获）不参与推荐分层，固定中性「剪藏」徽章（0.1.29 项⑤拍板） */}
      {item.sourceId === 'capture' ? (
        <div className="tier tier-clip" title="你在网页上主动剪藏进来的条目，不参与必看/可略分级">剪藏</div>
      ) : (
        tier && (
          <div
            className={`tier tier-${tier}`}
            title={tier === 'must' ? '当天抓回来的条目里排前两名' : tier === 'may' ? '当天排第 3–8 名' : '当天排名靠后，时间紧可以先略过'}
          >
            {TIER_LABEL[tier]}
          </div>
        )
      )}
      <div className="d-main">
        <div className="d-title">
          {/^https?:\/\//i.test(item.url) ? (
            <a href={item.url} target="_blank" rel="noreferrer noopener">{item.title}</a>
          ) : (
            <span title="这条的来源地址不安全，已不提供链接">{item.title}</span>
          )}
          <span className="ext" aria-hidden>↗</span>
        </div>
        {item.aiSummary ? (
          <div className="d-aisummary" title="小 P 读过原文后的一句话摘要">
            <span className="d-aisummary-tag">小 P 读</span>
            {item.aiSummary}
          </div>
        ) : (
          item.summary && <div className="d-summary">{item.summary}</div>
        )}
        {/* 为什么推给你（第 12 批 backlog 33）：必看条目默认亮出评分理由（规则链可解释是既有设计定位），
            可看/可略保持在下方「详情」区，避免列表信息过载；剪藏条目显示主动来源（0.1.29 项⑤拍板） */}
        {item.sourceId === 'capture' ? (
          <div className="d-why">
            <span className="d-why-tag">✦ 来源</span>
            你主动剪藏
          </div>
        ) : (
          tier === 'must' && (
            <div className="d-why" title="当天前两名的评分依据（信源分级 · 新鲜度 · 兴趣词命中 · 工具词命中）">
              <span className="d-why-tag">✦ 为什么推给你</span>
              {item.scoreReason || '—'}
            </div>
          )
        )}
        <div className="d-meta">
          <span>{item.sourceName}</span>
          <span className="tnum" title={`入库：${fmtLocal(item.fetchedAt)}`}>入库 {fmtCompact(item.fetchedAt)}</span>
          {item.hasAudio && (
            <span className="tagchip" title="这条来自播客类信源（带音频附件）；应用只做发现与记录，播放请在你的播客客户端进行">
              {formatAudioDuration(item.audioSeconds ?? null)}
            </span>
          )}
          {item.tags.map((t) => (
            <span className="tagchip" key={t}>#{t}</span>
          ))}
          {ot && (
            <span className={`otflag ${ot.cls}`}>
              <Icon name={ot.icon} size={12} /> {ot.text}
            </span>
          )}
          {showStage && (
            <span className={`stage-badge stage-${item.stage}`}>
              {item.stage === 'discarded' ? '已筛除' : item.stage === 'kept' ? '评分入选' : '上过日报'}
            </span>
          )}
          {showStage && item.stage === 'discarded' && item.expiresAt && (
            <span className="ttl-note">{fmtLocal(item.expiresAt).slice(0, 10)} 过期清理</span>
          )}
          {/* 阅读入口：有全文标"阅读全文"；暂缺正文也能进阅读视图手动抓（筛除层是暂存语义，视频源不提供） */}
          {item.stage !== 'discarded' && srcKind !== 'ytdlp' && /^https?:\/\//i.test(item.url) && (
            <button type="button" className="mini-btn" onClick={() => setReading(true)}>
              {hasContent ? '阅读全文' : '阅读'}
            </button>
          )}
          <button type="button" className="mini-btn" onClick={onToggle} aria-expanded={expanded}>
            {expanded ? '收起' : '详情'}
          </button>
        </div>
        {expanded && (
          <div className="item-expand">
            <div className="why">筛选理由：{item.scoreReason || '—'}（依据信源分级、新鲜度、兴趣词命中）</div>
            {related.length > 0 && (
              <div className="why" title="词法关联找到的旧速记（至少两个词命中才算相关）">
                与你的旧速记相关：{related.map((r) => `「${r.note.title.slice(0, 18)}」`).join('、')}
              </div>
            )}
            <div className="kv">
              {fmtLocal(item.fetchedAt)} 抓取{item.publishedAt ? ` · 发布 ${fmtLocal(item.publishedAt)}` : ''}
            </div>
            <textarea
              value={draftNotes ?? a.notes}
              placeholder="我的批注（永久保留，随备份）"
              onChange={(e) => setDraftNotes(e.target.value)}
              onBlur={() => {
                if (draftNotes !== null && draftNotes !== a.notes) onNotes(draftNotes)
                setDraftNotes(null)
              }}
              aria-label={`批注：${item.title}`}
            />
            <div style={{ display: 'flex', gap: 'var(--sp-2)', flexWrap: 'wrap' }}>
              <button
                type="button"
                className="mini-btn"
                title="在 机会 → 威胁 → 趋势 → 取消 之间切换；标记后可在复盘的 SWOT 里直接引用"
                onClick={onCycleOt}
              >
                {item.otFlag ? `${OT_LABEL[item.otFlag].icon} ${OT_LABEL[item.otFlag].text}（点击换/取消）` : '标记机会/威胁/趋势'}
              </button>
              <button type="button" className="mini-btn" onClick={onKeep}>
                {a.keepForever ? '★ 永久保留（点击取消）' : '永久保留'}
              </button>
              <button type="button" className="mini-btn" title="以这条条目为引写速记，速记自动挂回本条目" onClick={() => void writeNote()}>
                写速记
              </button>
              <span className="ttl-note">标记后可在复盘的 SWOT 里直接引用</span>
            </div>
          </div>
        )}
      </div>
      <div className="d-ops">
        {/* 一行三段式投票（多推/没想好/少推）：点一下立即保存；选中段实色填充=已生效；再点当前档取消、点其他档切换 */}
        <div className="vote-group" role="group" aria-label={`我的判断：${item.title}`}>
          <button
            type="button"
            className={`vote-btn vote-want ${a.vote === 'want' ? 'on' : ''}`}
            title={a.vote === 'want' ? '当前：多推（已保存）——再点一下取消，点其他档切换' : '记为「多推」——希望多看到这类内容，驱动信源分级与兴趣词表'}
            aria-label="多推"
            onClick={() => onVote(a.vote === 'want' ? null : 'want')}
            aria-pressed={a.vote === 'want'}
          >
            ✦ 多推
          </button>
          <button
            type="button"
            className={`vote-btn vote-meh ${a.vote === 'meh' ? 'on' : ''}`}
            title={a.vote === 'meh' ? '当前：没想好（已保存）——再点一下取消，点其他档切换' : '记为「没想好」——暂不表态，不计入任何倾向'}
            aria-label="没想好"
            onClick={() => onVote(a.vote === 'meh' ? null : 'meh')}
            aria-pressed={a.vote === 'meh'}
          >
            ◦ 没想好
          </button>
          <button
            type="button"
            className={`vote-btn vote-no ${a.vote === 'no' ? 'on' : ''}`}
            title={a.vote === 'no' ? '当前：少推（已保存）——再点一下取消，点其他档切换' : '记为「少推」——少来这类内容，同类会被降权'}
            aria-label="少推"
            onClick={() => onVote(a.vote === 'no' ? null : 'no')}
            aria-pressed={a.vote === 'no'}
          >
            ✗ 少推
          </button>
        </div>
        <button type="button" className="mini-btn" disabled={!onConvert} onClick={onConvert} title={onConvert ? '以这条条目为源创建一条待办' : undefined}>
          {converted ? '已转待办 ✓' : '转待办'}
        </button>
        {onDelete && (
          <button
            type="button"
            className="mini-btn"
            title="从日报/条目库移除（移入条目库回收站，可随时恢复）"
            onClick={onDelete}
          >
            删除
          </button>
        )}
      </div>
        {reading && (
          <ArticleReader
            item={item}
            onClose={() => setReading(false)}
            onUpdated={(id) => void reloadItem(id)}
          />
        )}
    </div>
  )
}
