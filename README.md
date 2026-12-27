# PWORK · 个人工作台

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Release](https://img.shields.io/github/v/release/LoganLink0/pwork)](https://github.com/LoganLink0/pwork/releases)

一个装在你电脑里的个人工作台：记下来、加工、成稿、复盘，四步连成一个循环。数据只属于你——不上传、不注册、断网也能用。开源免费，内测中（版本 0.1.x）。产品介绍页：https://pwork.loganlink0.cn/

![首次打开时的 5 步上手引导](docs/assets/app-home.png)

## 核心特性

- **四步一个循环**：速记与信源订阅（记下来）→ 一次搜索找出所有内容、投票筛选（加工）→ 周报月报与 PPT 生成（成稿）→ 3 分钟快答复盘、行动项自动进待办（复盘）——这一轮的产出自动变成下一轮的素材
- **信息日报自动保鲜**：点进日报页，今天还没数据就自动抓一轮——云端优先、本地兜底，不用手动点抓取；关注主题声量反常时日报自动点名「主题异动」
- **信源会自己变聪明**：每个信源按近 30 天产出自动给出健康画像（产出健康 / 噪声偏高 / 零命中），你的信源反复转引的网站会被识别为「可能值得订阅的源头」——信源目录随使用生长
- **视频平台也能当信源**：B站 UP 主、YouTube 频道等通过本机 yt-dlp 直接订阅进采集管线（只取标题与链接，不下载视频）；刷到好内容粘贴链接即可解析入库（B站 / 抖音 / YouTube 等）
- **看到就摘的捕获链**：任何应用里复制文字按 Ctrl+Alt+V 一键存为速记；复制视频链接粘贴进工具箱自动解析标题、作者、简介入库——不切窗口、不打断手头的事
- **数据不出你的电脑**：全部数据存在本机，随时可以打包搬到新电脑；没有账号，也没有任何「我们的服务器」。**备份格式已冻结（pwork-v2）**：未来任何版本都能导入你今天导出的备份（更早格式一直支持）；新版本永远能读旧数据
- **AI 配不配都行**：不配，信息筛选与报告生成全部用内置规则完成，功能完整；配上自己在大模型平台申请的 Key（16 家厂商可选，含国内大厂与聚合平台、本机 Ollama），解锁 AI 复盘教练、写大纲、联网调研——Key 只写进你电脑上的文件
- **云端是可选项**：想要全天候自动收信源、多设备同步，在你自己的 Cloudflare 账号下装一套（免费档每月 0 元）——桌面版在引导里点「一键部署」，全程在应用内跑，不弹终端，完成时端点和凭据自动填好
- **80 个实测可用的信源**：12 个领域勾选订阅（官方一手博客、权威媒体、学术源），每天自动收成一份信息日报；信源清单可导出成文件分享给他人一键导入
- **历史数据一键搬家**：浏览器书签与稍后读（Raindrop / Pocket / Instapaper）、Obsidian / Logseq / 思源的 Markdown 库、flomo / Notion / 印象笔记导出——设置 → 数据 里选文件即可，按网址或内容去重、文件夹转标签
- **桌面版与浏览器版**：Windows 安装包与 macOS（Apple Silicon）安装包，或下载源码在本机起服务后用浏览器访问（也可安装为浏览器应用）；桌面版带系统级热键——工具轮盘全局呼出（Windows Ctrl+Alt+Q / macOS ⌘+Option+Q）、窗口置顶切换（Ctrl+Alt+T）、剪贴板速记（Ctrl+Alt+V），键位中心可改；启动即最大化铺满屏幕

## 下载安装（Windows）

到 [Releases 发布页](https://github.com/LoganLink0/pwork/releases) 下载安装包。两个安装包内容完全一样：

| 安装包 | 体积 | 适合 |
|---|---|---|
| `…-setup-online.exe` | 约 11MB | 推荐。绝大多数电脑已有浏览器运行时（WebView2），直接装；极少数没有的，安装时联网下载 |
| `…-setup-offline.exe` | 约 224MB | 完全离线的电脑（安装全程不联网） |

首次运行如果 Windows 弹出「已保护你的电脑」：点「更多信息」→「仍要运行」。这不是软件有问题——是系统对没有注册开发者身份的软件的固定提醒（内测阶段暂未购买签名服务）。覆盖安装即可升级，数据不受影响。

大陆访问 GitHub 慢？国内直连通道（无需登录，最快）：[直接下载联网版安装包](https://pworkupdate-1306346848.cos.ap-chongqing.myqcloud.com/PWORK_0.1.17_x64-setup-online.exe)（10MB 级，秒下）。

## 下载安装（macOS · 内测）

Releases 里有 `…aarch64.dmg`（Apple Silicon，M 系列芯片）。双击 dmg 把 PWORK 拖进「应用程序」；首次打开会被拦截并提示「已损坏」——安装包未做 Apple 签名公证（与 Windows 侧口径一致），且 macOS 15 起右键放行已失效，两种放行方式见 [发布说明](./发布说明.md) 的 macOS 一节（系统设置「仍要打开」或终端 `xattr` 命令）。轮盘全局键默认 ⌘+Option+Q。

## 快速上手

1. 第一次打开自动进入 5 步引导：四模块演示视频、按领域挑信源、写下你的关注点、AI 怎么配（可不配）、可选的云端抓取
2. 设置 → 数据：把「自动备份」打开（默认每周）
3. 任何时候按 <kbd>Ctrl</kbd>+<kbd>K</kbd> 搜索全部内容；桌面版按 <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Q</kbd> 呼出工具轮盘

装完的完整指引（信源、AI Key、数据搬家、已知边界）见 [发布说明.md](./发布说明.md)。

## 文档

- [发布说明.md](./发布说明.md)——安装、首用三步、数据怎么搬（使用者从这里进）
- [CHANGELOG.md](./CHANGELOG.md)——每个版本的更新说明（最新在上；已发布版本同步挂 GitHub Releases）
- [project-overview.md](./docs/project-overview.md)——项目整体说明与全量文档索引（想深入了解从这里进）
- [architecture.md](./docs/architecture.md) / [DESIGN.md](./docs/DESIGN.md)——架构与数据流 / 设计系统品牌契约（九节：氛围、色彩、字体、间距、组件、动效、图标影像、语气、边角）
- [development.md](./docs/development.md)——开发方式、回归清单、发布打包
- 应用内「帮助」页——功能清单与配置指南，装好后直接看

## 设计系统

PWORK 的界面视觉由一套成文的设计系统约束（「冷静的工作台」：暖中性灰 + 唯一琥珀强调色，层级只靠字号与留白）：

- **[DESIGN.md](./docs/DESIGN.md)**——品牌契约，九节：视觉主题与氛围 / 色板与角色 / 字体排印 / 布局与间距 / 组件 / 动效与交互 / 图标与影像 / 语气与口吻 / 边角与变化
- **设计令牌**（`app/src/styles/tokens.css`）——三层结构：原色层（`--p-*`，色值唯一出处）→ 语义层 → 组件消费；成对前景、圆角派生尺、交互状态键、明暗双主题
- **机器校验**：`cd app && npm run validate:design`——令牌漂移断言、对比度全表自动计算（AA 预算）、色值字面量基线比对、契约九节结构检查、零个人信息检查
- **应用内实时样例**：装好后打开「设计系统」页，所有令牌与组件状态可交互查看
- **截图档案**：[.github/screenshots/](./.github/screenshots/README.md)——真实运行触点的捕获清单与规程

## 开发

本机跑起来（Node ≥ 20）：

```bash
cd app
npm install
npm run dev        # 端口 5273，AI 网关自动随启
```

桌面安装包：`cd app && npx tauri build`（默认联网版；离线版与发布流程见 [development.md](./docs/development.md) 的「发布打包」）。云端服务在 [worker/](./worker/README.md)，双击 `worker\部署向导.cmd` 走中文向导即可部署。前端细节见 [app/README.md](./app/README.md)。

想参与贡献（推荐信源、报缺陷、提代码）：见 [CONTRIBUTING.md](./CONTRIBUTING.md)。推荐信源只需改[目录数据文件](app/src/content/source-catalog.json)，CI 每周自动逐源验证活性。

项目暂不接受捐赠；支持 PWORK 最有效的三个动作：给个 Star、推荐信源、把问题与想法发到 [Discussions](https://github.com/LoganLink0/pwork/discussions)。

回归基线：自动化测试全绿、类型检查零错误、设计系统校验全过——具体数字以 [docs/development.md](./docs/development.md) 的「当前基线」节为唯一出处。

## 签名政策（Code signing policy）

- Windows 安装包的更新签名（应用内更新通道校验）由项目自己的签名密钥完成，公钥固化在发布物与仓库配置中；**安装包发行者签名（Authenticode）正在接入 [SignPath](https://signpath.io) 免费开源签名**——通过后此节更新签名细节。
- Free code signing provided by SignPath.io, certificate by SignPath Foundation（接入生效后适用）。
- 团队角色（SignPath 要求公示）：Authors / Reviewers / Approvers 均为仓库维护者一人（LoganLink），个人项目三种角色由同一人承担。
- 隐私：PWORK 的数据全部保存在用户本机，除非用户明确配置（云端同步/转接服务/AI 厂商接口），不向任何联网系统传输信息；应用内「检查更新」会访问发布清单（GitHub Releases 与国内 COS 镜像）。所用第三方服务（GitHub、Cloudflare、AI 厂商、COS）各自的隐私政策以其官方页面为准。

性能基线（5 万条目灌库实测，2026-12-09，量测脚本与库见仓库 local/ 工具）：

| 路径 | 常见做法（全表拉取+应用层过滤） | PWORK（索引下推+全文索引） |
|---|---|---|
| 日期集合类查询 | 4173ms | **7ms** |
| 全库检索 | 随库线性变慢 | FTS5 索引毫秒级，不随库增长 |
| 一轮信源抓取（含失效源） | 串行通路最坏分钟级 | 并发+快速判负，快一个数量级 |

进程级数字与量测口径详见 [development.md](./docs/development.md) 的「性能基线」节。

## 许可证

分两层：**代码用 [MIT](./LICENSE)**——可以自由使用、修改、分发，保留许可证声明即可；**docs/ 目录的文档**（设计基座、说明文档、介绍页）用 [CC BY 4.0](./docs/LICENSE)——转载引用时保留署名即可。
