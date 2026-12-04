import { readPref, writePref } from './prefsFile'

/**
 * 问小 P 回答语气（第 12 批功能批，backlog 37）：简洁 / 详细 / 温和三档，
 * 提示词前缀级实现——askAi 组装 system 时按档插入一行风格指令。
 * 偏好走 prefs.json（配置文件化纪律，强杀不丢），localStorage 双写为兼容期回落
 * （与胶囊岛设置卡同款模式）。
 */

export type LittlepTone = 'concise' | 'detailed' | 'gentle'

const KEY = 'littlep-tone'

export const LITTLEP_TONES: { id: LittlepTone; label: string; prompt: string }[] = [
  { id: 'concise', label: '简洁', prompt: '回答简洁直接：先给结论，再给要点，不铺陈。' },
  { id: 'detailed', label: '详细', prompt: '回答展开讲：给出结论、依据与背景，分点说明。' },
  { id: 'gentle', label: '温和', prompt: '回答保持温和鼓励的语气，像同伴聊天，避免生硬与说教。' },
]

/** 兼容期回落：localStorage 读原始值（坏值/缺值返回 null） */
function readLocalRaw(): unknown {
  try {
    return localStorage.getItem(KEY)
  } catch {
    return null
  }
}

/** 读当前语气档（缺省=简洁，即历史行为） */
export function loadLittlepTone(): LittlepTone {
  try {
    // prefsFile 缓存优先（桌面版），回落 localStorage（JSON.stringify 写入对应 parse 读）
    const rawPref = readPref<unknown>(KEY, undefined)
    let raw: unknown = rawPref
    if (raw === undefined || raw === null) {
      const local = readLocalRaw()
      if (typeof local === 'string') {
        try {
          raw = JSON.parse(local)
        } catch {
          raw = local
        }
      }
    }
    if (typeof raw === 'string' && LITTLEP_TONES.some((t) => t.id === raw)) return raw as LittlepTone
  } catch {
    // 坏值走默认
  }
  return 'concise'
}

/** 存语气档（prefs.json + localStorage 双写；伴生窗经 pwork-prefs-changed 广播跟随） */
export function saveLittlepTone(tone: LittlepTone): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(tone))
  } catch {
    // localStorage 不可用（隐私模式）时 prefs.json 仍是权威
  }
  writePref(KEY, tone)
}

/** askAi 组装 system 用：当前语气对应的一行风格指令 */
export function toneSystemLine(tone: LittlepTone): string {
  return LITTLEP_TONES.find((t) => t.id === tone)?.prompt ?? LITTLEP_TONES[0].prompt
}
