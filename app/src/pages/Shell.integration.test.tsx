import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeAll, describe, expect, it } from 'vitest'
import App from '../App'
import { useNotes } from '../store/notes'
import { useUi } from '../store/ui'

/** 壳层集成：导航、命令面板、速记浮层、主题、占位页（jsdom 抓逻辑，浏览器抓挂载路径） */

/** 侧边栏作用域（选择器教训 FUPAN 2.1：全局查询会命中首页同文案元素） */
function sidebar() {
  return within(screen.getByLabelText('主导航'))
}

// Settings chunk 预加载：其依赖图较大（jszip/yaml 等导入链），测试中首次动态加载
// 间歇性挂起（PageFallback 永显、组件从未渲染）——beforeAll 预热后 lazy 立即命中缓存
beforeAll(async () => {
  await import('../pages/Settings')
})

describe('工作台壳（W1）', () => {
  it('首页渲染：问候 + 2×2 状态卡 + 今日速览（0.1.29 重排；2026-12-26 删快速前往）', async () => {
    render(<App />)
    expect(await screen.findByRole('heading', { name: /早安|午安|下午好|晚上好|夜深了/ })).toBeInTheDocument()
    // 状态卡（Digest 引导态 + 待办空态引导 + 复盘引导——用副行唯一文案断言）
    expect(screen.getByText('先去信源管理添加 5–10 个源')).toBeInTheDocument()
    expect(screen.getByText('复盘产出的行动项会自动出现在任务库')).toBeInTheDocument()
    expect(screen.getByText('做一次复盘，行动项自动进待办')).toBeInTheDocument()
    // 右栏今日速览（2026-12-25 右栏点击定位批；2026-12-26 删快速前往——模块导航由左侧栏覆盖）
    expect(screen.getByText('今日速览')).toBeInTheDocument()
    expect(screen.getByText('今日速记')).toBeInTheDocument()
    expect(screen.getByText('待抓取信源')).toBeInTheDocument()
    expect(screen.queryByText('快速前往')).not.toBeInTheDocument()
    // 模块四卡不再出现在首页（入口走左侧导航）
    expect(screen.queryByText('捕获想法，进入后续处理')).not.toBeInTheDocument()
  })

  it('侧边栏导航：展开输入组点速记 → 列表页；处理模块直达说明页', async () => {
    const user = userEvent.setup()
    render(<App />)
    // 模块分组默认收起（2026-12-31 渐进披露）：先展开「输入」组再点速记（与真实用户路径一致）
    await user.click(sidebar().getByRole('button', { name: '输入' }))
    await user.click(sidebar().getByRole('link', { name: '速记' }))
    expect(await screen.findByRole('heading', { name: '速记' })).toBeInTheDocument()

    await user.click(sidebar().getByRole('link', { name: /处理/ }))
    // 处理页 = 工具箱 + 快速启动；检索与 AI 全库问答都在 Ctrl K 命令面板（2026-10-23 问答并入）
    expect(await screen.findByRole('heading', { name: '处理' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '工具箱' })).toBeInTheDocument()
    // 快速启动：内置默认站点可点开（2026-10-13）
    expect(screen.getByRole('heading', { name: '快速启动' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /豆包 ↗/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /＋ 添加/ })).toBeInTheDocument()
  })

  it('命令面板：Ctrl+K 打开，搜索速记可跳转', async () => {
    const user = userEvent.setup()
    render(<App />)
    // 先经速记浮层造一条数据，并等保存完成（消除异步竞态）
    await user.keyboard('n')
    await user.type(await screen.findByLabelText('速记内容'), '面板搜索目标条目')
    await user.keyboard('{Control>}{Enter}{/Control}')
    await waitFor(() => expect(useNotes.getState().notes.length).toBe(1))

    await user.keyboard('{Control>}k{/Control}')
    const dialog = await screen.findByRole('dialog', { name: '命令面板' })
    await user.type(within(dialog).getByLabelText('搜索'), '面板搜索')
    // 断言基于输入后的最新 DOM，且作用域限定在面板内
    await waitFor(() => {
      expect(within(dialog).getAllByText('面板搜索目标条目').length).toBeGreaterThan(0)
    })
    // 点击结果项跳转（Enter 键路径在真实浏览器中验证）
    await user.click(within(dialog).getByText('面板搜索目标条目'))
    await waitFor(() => expect(screen.getByTestId('note-editor')).toBeInTheDocument())
    expect(screen.getByLabelText('速记标题')).toHaveValue('面板搜索目标条目')
  })

  it('速记浮层：N 唤起，Esc 存草稿，重开可恢复', async () => {
    const user = userEvent.setup()
    render(<App />)
    await user.keyboard('n')
    const ta = await screen.findByLabelText('速记内容')
    await user.type(ta, '草稿内容')
    await user.keyboard('{Escape}')

    await user.keyboard('n')
    expect(await screen.findByLabelText('速记内容')).toHaveValue('草稿内容')
    // 清掉草稿，避免影响其他用例
    await user.clear(screen.getByLabelText('速记内容'))
    await user.keyboard('{Escape}')
  })

  it('速记浮层：点遮罩关闭同样存草稿（与 Esc 行为一致，2026-10-24 修复）', async () => {
    const user = userEvent.setup()
    render(<App />)
    await user.keyboard('n')
    await user.type(await screen.findByLabelText('速记内容'), '遮罩关闭的草稿')
    const overlay = document.querySelector('.overlay')
    expect(overlay).toBeTruthy()
    await user.click(overlay!)
    await waitFor(() => expect(screen.queryByLabelText('速记内容')).toBeNull())

    await user.keyboard('n')
    expect(await screen.findByLabelText('速记内容')).toHaveValue('遮罩关闭的草稿')
    await user.clear(screen.getByLabelText('速记内容'))
    await user.keyboard('{Escape}')
  })

  it('速记浮层：Ctrl+Enter 连记——存了继续（浮层不关、回执计数、标签沿用），按钮保存收尾关闭（2026-10-24）', { timeout: 30000 }, async () => {
    const user = userEvent.setup()
    render(<App />)
    await user.keyboard('n')
    const ta = await screen.findByLabelText('速记内容')
    // 等浮层自动聚焦落定再操作（2026-12-13 CI 连续红灯根因）：QuickNote 挂载时用
    // requestAnimationFrame 聚焦正文，CI 慢环境下该回调若在「聚焦标签框输入」进行中
    // 才触发，焦点会被抢回正文，此后字符全部落进正文（CI 事件时间线实锤：focusin 标签
    // → 同毫秒 focusin 速记内容 → "会议"进正文）。本地快、rAF 先落定，故一直零复现。
    // 等正文持有焦点（rAF 已执行完），后续标签框聚焦不再被抢。
    await waitFor(() => expect(document.activeElement).toBe(ta))

    // 第一条：先设标签再回正文输入框，Ctrl+Enter 存了继续
    await user.type(screen.getByLabelText('标签'), '会议')
    await user.click(ta)
    await user.type(ta, '连记第一条')
    await user.keyboard('{Control>}{Enter}{/Control}')
    await waitFor(() => expect(useNotes.getState().notes.length).toBeGreaterThanOrEqual(1))
    // 浮层未关、正文清空、标签沿用、回执出现（CI 冷启动慢：等待拉长到 8s——waitFor 默认 1s 曾不够）
    await waitFor(() => expect(screen.getByLabelText('速记内容')).toHaveValue(''), { timeout: 8000 })
    // 诊断（CI 排查 2026-11-07）：标签值异常时打印环境现场——hash / ui store / overlay 计数 / 标签框匹配数与各自值
    try {
      expect(screen.getByLabelText('标签')).toHaveValue('会议')
    } catch (e) {
      const tagsAll = screen.queryAllByLabelText('标签')
      console.log('[diag-连记] hash =', window.location.hash)
      console.log('[diag-连记] ui.quickOpen =', useUi.getState().quickOpen, '| ui.paletteOpen =', useUi.getState().paletteOpen)
      console.log('[diag-连记] overlay 数量 =', document.querySelectorAll('.overlay').length, '| qn-modal =', document.querySelectorAll('.qn-modal').length)
      console.log('[diag-连记] 标签框匹配数 =', tagsAll.length, '| 各值 =', tagsAll.map((el) => (el as HTMLInputElement).value))
      console.log('[diag-连记] notes =', JSON.stringify(useNotes.getState().notes.map((n) => ({ body: n.body.slice(0, 12), tags: n.tags }))))
      throw e
    }
    await waitFor(() => expect(screen.getByTestId('qn-saved')).toHaveTextContent('已保存 1 条'), { timeout: 8000 })

    // 第二条：标签沿用没动，直接写直接存
    await user.type(screen.getByLabelText('速记内容'), '连记第二条')
    await user.keyboard('{Control>}{Enter}{/Control}')
    await waitFor(() => expect(useNotes.getState().notes.filter((n) => n.body.startsWith('连记')).length).toBe(2))
    expect(screen.getByTestId('qn-saved')).toHaveTextContent('已保存 2 条')

    // 「保存」按钮：存完关闭
    await user.type(screen.getByLabelText('速记内容'), '最后一条用按钮')
    await user.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(screen.queryByLabelText('速记内容')).toBeNull())
    expect(useNotes.getState().notes.filter((n) => n.body === '最后一条用按钮')).toHaveLength(1)
  })

  it('设置页：默认进数据分类且导出入口在；主题切换走侧栏分段控件（2026-10-25 从顶栏迁移）', async () => {
    const user = userEvent.setup()
    render(<App />)
    // 与真实用户时序对齐：主界面就绪后再点击；Settings chunk 先预热（vitest 模块图
    // 首次并发加载该 chunk 有小概率挂起，预热消除并发首载窗口）
    await import('../pages/Settings')
    // 侧栏里的设置入口（banner 链接在本用例时序下有稳定复现的渲染竞态，见探针记录）
    // eslint-disable-next-line no-console
    console.log('[dbg] before-click')
    await user.click(sidebar().getByRole('link', { name: '设置' }))
    // eslint-disable-next-line no-console
    console.log('[dbg] clicked')
    await new Promise((r) => setTimeout(r, 1000))
    // eslint-disable-next-line no-console
    console.log('[dbg] 1s cards:', document.querySelectorAll('.set-card').length)
    await new Promise((r) => setTimeout(r, 2000))
    // eslint-disable-next-line no-console
    console.log('[dbg] 3s cards:', document.querySelectorAll('.set-card').length)
    await new Promise((r) => setTimeout(r, 3000))
    // eslint-disable-next-line no-console
    const btnTexts = [...document.querySelectorAll('button')].map((b) => b.textContent?.slice(0, 14)).filter((t) => t && (t.includes('全量') || t.includes('导出') || t.includes('?')))
    // eslint-disable-next-line no-console
    console.log('[dbg] 6s cards:', document.querySelectorAll('.set-card').length, '| 相关按钮:', JSON.stringify(btnTexts))
    await new Promise((r) => setTimeout(r, 3000))
    // eslint-disable-next-line no-console
    console.log('[settings-debug]', JSON.stringify({
      hash: location.hash,
      cards: document.querySelectorAll('.set-card').length,
      visible: [...document.querySelectorAll('.set-card')].filter((c) => (c as HTMLElement).style.display !== 'none').map((c) => c.querySelector('h2')?.textContent),
      bodyTail: (document.body.textContent || '').slice(-320),
    }))

    // 外观卡已删：默认分类=数据，全量导出直接可见（铁律 6 入口）
    expect(await screen.findByText('全量导出', {}, { timeout: 6000 })).toBeInTheDocument()

    // 主题唯一入口=侧栏左下角分段控件（三格暗色/跟随系统/明亮），点暗色格立即生效
    await user.click(sidebar().getByRole('button', { name: '主题：暗色' }))
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe('dark'))
  })

  it('帮助页：侧边栏进入 + ? 快捷键 + 六板块渲染（2026-10-22 重排：四模块卡已移除）', { timeout: 30000 }, async () => {
    const user = userEvent.setup()
    render(<App />)
    await user.click(sidebar().getByRole('link', { name: /帮助/ }))
    // 诊断（CI 排查 2026-11-07）：点击帮助后路由未切换时打印现场——hash / ui store / overlay / 侧栏帮助链接命中数
    try {
      expect(await screen.findByRole('heading', { name: '快速上手' }, { timeout: 8000 })).toBeInTheDocument()
    } catch (e) {
      console.log('[diag-帮助] hash =', window.location.hash)
      console.log('[diag-帮助] ui.paletteOpen =', useUi.getState().paletteOpen, '| ui.quickOpen =', useUi.getState().quickOpen)
      console.log('[diag-帮助] overlay 数量 =', document.querySelectorAll('.overlay').length, '| overlay 类名 =', [...document.querySelectorAll('.overlay')].map((el) => el.className))
      console.log('[diag-帮助] 帮助链接匹配数 =', sidebar().queryAllByRole('link', { name: /帮助/ }).length, '| p-item 数 =', document.querySelectorAll('.p-item').length)
      console.log('[diag-帮助] main 内容前 200 字 =', (document.querySelector('.main')?.textContent ?? '').slice(0, 200))
      throw e
    }
    expect(screen.getByRole('button', { name: '快捷键' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '术语表' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '四模块模型' })).not.toBeInTheDocument()
    // 切到常见问题分类后内容出现（2026-11-06 排错改名常见问题，内容按模块分组）
    await user.click(screen.getByRole('button', { name: '常见问题' }))
    expect(await screen.findByRole('heading', { name: '常见问题' })).toBeInTheDocument()
    expect(screen.getAllByText(/优先走应用自带的本地网关/).length).toBeGreaterThan(0)
    expect(screen.getByText(/怎么做信源包分享给别人/)).toBeInTheDocument()

    // ? 快捷键（非输入态）跳转帮助页
    await user.click(sidebar().getByRole('link', { name: '今日' }))
    await user.keyboard('?')
    expect(await screen.findByRole('heading', { name: '快速上手' }, { timeout: 5000 })).toBeInTheDocument()
  })

  it('设计系统样例页路由直达渲染（开发参考页，2026-10-24 起无公开入口）', async () => {
    window.location.hash = '#/design'
    render(<App />)
    expect(await screen.findByText(/色彩令牌/)).toBeInTheDocument()
    expect(screen.getByText('字号阶梯（8 级）', { exact: false })).toBeInTheDocument()
    expect(screen.getByText('模块标记', { exact: false })).toBeInTheDocument()
    // 公开入口已撤：侧边栏与命令面板不再出现
    expect(within(screen.getByLabelText('主导航')).queryByRole('link', { name: /设计系统样例/ })).not.toBeInTheDocument()
  })

  it('侧栏不再有「最近打开」分组（0.1.29 评估移除：全量导航下无增量价值，用户拍板）', async () => {
    render(<App />)
    await screen.findByLabelText('主导航')
    const nav = within(screen.getByLabelText('主导航'))
    expect(nav.queryByText('最近打开')).not.toBeInTheDocument()
    // 引擎已移除：任何导航路径下都不再有该分组的时钟图标历史入口
    expect(nav.queryAllByRole('link', { name: /时钟/ })).toHaveLength(0)
  })
})
