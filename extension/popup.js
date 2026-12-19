// PWORK 剪藏扩展（本地加载版）：popup 收集当前页标题/描述/选中文本 + 令牌，
// POST 本机网关 /api/v1/library/items——与书签脚本同款通路，令牌存扩展本地 storage。
const GW = 'http://127.0.0.1:8788'

const $ = (id) => document.getElementById(id)

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
  return tab
}

// activeTab 授权下注入采集脚本：拿页面描述与选中文本（标题/地址来自 tab 对象）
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
  const { token } = await chrome.storage.local.get('token')
  if (token) $('token').value = token
}

async function saveToken() {
  await chrome.storage.local.set({ token: $('token').value.trim() })
}

$('clip').addEventListener('click', async () => {
  const msg = $('msg')
  msg.className = 'msg'
  msg.textContent = '发送中…'
  await saveToken()
  const token = $('token').value.trim()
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
