// 令牌自动获取：优先 Native Messaging 向 PWORK 桌面版索取（零手动），
// 通道未注册/失败时回落手动粘贴（令牌存扩展 storage，只填一次的兼容路径）
const NM_NAME = 'com.pwork.clip'
const GW = 'http://127.0.0.1:8788'

const $ = (id) => document.getElementById(id)
const tokenInput = () => $('token')
const msgEl = () => $('msg')

async function getToken() {
  const { token } = await chrome.storage.local.get('token')
  if (token) return token
  try {
    const reply = await chrome.runtime.sendNativeMessage(NM_NAME, { cmd: 'token' })
    if (reply && reply.ok && reply.token) {
      await chrome.storage.local.set({ token: reply.token })
      return reply.token
    }
  } catch {
    // NM 通道未注册（未装 PWORK 或旧版）——回落手动
  }
  return ''
}

async function activeTab() {
  const tabsQuery = chrome.tabs.query
  const cur = { active: true, currentWindow: true }
  const found = await tabsQuery(cur)
  const tab = found[0]
  if (tab && /^https?:/.test(tab.url || '')) return tab
  const wins = await chrome.windows.getAll({ windowTypes: ['normal'] })
  const windowIds = wins.map((w) => w.id).reverse()
  for (const wid of windowIds) {
    const inWindow = { windowId: wid }
    const all = await tabsQuery(inWindow)
    const active = all.find((t) => t.active)
    if (active && /^https?:/.test(active.url || '')) return active
    const page = all.find((t) => /^https?:/.test(t.url || ''))
    if (page) return page
  }
  return tab
}

async function collect() {
  const tab = await activeTab()
  let desc = ''
  let selection = ''
  try {
    const [res] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => ({
        desc: (document.querySelector('meta[name="description"]') || { content: '' }).content || '',
        sel: String(getSelection() || ''),
      }),
    })
    desc = res.result.desc || ''
    selection = res.result.sel || ''
  } catch {
    // 受限页面（浏览器设置页等）注入失败——标题与地址仍然可用
  }
  return { tab, desc, selection }
}

async function loadSaved() {
  const token = await getToken()
  if (token) {
    tokenInput().value = token
    msgEl().textContent = '已从 PWORK 自动获取令牌'
  }
}

async function saveToken() {
  await chrome.storage.local.set({ token: tokenInput().value.trim() })
}

document.getElementById('clip').addEventListener('click', async () => {
  const msg = msgEl()
  msg.className = 'msg'
  msg.textContent = '发送中…'
  await saveToken()
  const token = tokenInput().value.trim()
  if (!token) {
    msg.className = 'msg err'
    msg.textContent = '先填接入令牌——PWORK 设置 → 数据管理 → 外部接入 复制，只需填一次'
    return
  }
  const { tab, desc, selection } = await collect()
  try {
    const resp = await fetch(`${GW}/api/v1/library/items`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-PWORK-Token': token },
      body: JSON.stringify({
        url: tab.url,
        title: tab.title || '',
        description: desc.slice(0, 2000),
        content: selection.slice(0, 20000),
      }),
    })
    const data = await resp.json().catch(() => ({}))
    if (resp.ok && data.ok) {
      msg.className = 'msg ok'
      msg.textContent = '已送入 PWORK 条目库'
    } else {
      msg.className = 'msg err'
      msg.textContent = `送入失败：${data.error || `HTTP ${resp.status}`}`
    }
  } catch {
    msg.className = 'msg err'
    msg.textContent = '送入失败：PWORK 未运行？'
  }
})

loadSaved()
