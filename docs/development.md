# development.md · 开发方式、命令与回归清单

> 环境坑全集见 [开发复盘.md](./开发复盘.md) 第三节（Windows 重灾区）；本文档只放日常要用的。

## 环境要求

Node ≥ 20（实测 24）· Rust 工具链 + VS2022（仅桌面版构建需要）· 现代浏览器。无后端依赖；云端同步功能另需 Cloudflare 免费账号（可选）。

## 日常命令（都在 app/ 目录）

| 命令 | 作用 |
|---|---|
| `npm run dev` | 开发服务器（端口 **5273**，专属端口勿改——启动器/书签依赖） |
| `npm test` / `npx vitest run` | 全量测试（基线见下「当前基线」节；压测单文件排除：`--exclude '**/perf.bench.test.ts'`） |
| `npx tsc -b` | 类型检查（vitest 不查类型，提交前必跑——两次教训） |
| `npm run lint` | oxlint（基线见下「当前基线」节，勿新增） |
| `npm run gateway` | 开发版 AI 网关（127.0.0.1:8788；Key 读 app/.env.local，复制 tools/.env.example） |
| `npm run build` | 生产构建（tsc -b + vite build + PWA 预缓存 → dist/） |
| `npm run serve` | 零依赖静态服务 dist/（默认 5273，`--port N` 换） |
| `npx tauri build` | 桌面安装包（→ src-tauri/target/release/bundle/nsis/，默认联网版约 8MiB；package.json 无 tauri 脚本，npm run tauri 会报 Missing script） |
| `npm run audit:classes` | className 定义完整性检查（TSX 类名在 CSS 零定义即红，复盘 1.14） |

worker/ 目录：`npx vitest run`（19 绿）· 部署与 D1 配置见 worker/README.md。

## 当前基线（唯一出处 · 2026-11-26 核对）

**本节是全项目基线数字的唯一出处——AGENTS.md、README 等一律引用本节，禁止复制数字**（P-014 / 复盘 3.74：基线曾被五处四处各写一套，355/27/24、636/6、640/4 各跟各的验收走）。改完任何影响面，回来只更新本节。

- 全量测试：**715** 全绿 + 1 跳过（金标待标位，111 个文件；2026-12-09 实测，压测单文件另行排除；cargo 15 测 / worker 28 测独立套件另算；分层漂移 harness 在无基线环境自动跳过）
- 类型检查 `npx tsc -b`：**0 错**
- oxlint：**0 错 / 9 警告**（警告勿新增；IsleWindow×3、导入器×2、设置面板等既有件）
- 设计系统 `npm run validate:design`：**6 项全过**（令牌漂移 / 对比度 25 对 / 色值基线 / 契约九节 / 零个人信息）

### 性能基线（性能批批次 0 建立，2026-12-08；工具与证据在 local/ 不入库）

> 灌库形态对齐真实库（payload 中位 3.2KB 含正文全文、fetchedAt 分布近 60 天）；SQL 层基准=Python 直连 SQLite（`python -I local/perf-sql-baseline.py`，库 local/perf-baseline.db 5 万条 495MB 含正文）；前端冷启动=serve+Chromium 秒表（`python -I local/cold-start-baseline.py`）。**进程级桌面冷启动基线待主实例关停时间窗补测**（单实例锁进程级互斥，12-06 实测隔离实例无法并存）。

| 路径 | 现状模式（全表 payload 拉取+前端过滤） | 目标模式（拆列+索引下推） | 倍数 |
|---|---|---|---|
| digestDates 类（日期集合） | **4173ms** | **7ms** | ~600x |
| 近 60 天全量回传 | 5535ms | 目标 <100ms（content 分离+分页） | 批次 2 |
| 当日 Top10 | 134ms（payload 排序） | 891ms（优化器选错索引——批次 2 待修正细节：复合索引 (fetchedAt, scoreTotal) 或子查询收窄） | 批次 2 |

- 真实库规模：items 2273 / notes 3 / sources 13（库 20MB，payload 合计 9.2MB）
- 前端冷启动（serve+Chromium，导航→首页文本出现）：**327ms 中位**（3 次取样）

## 回归清单（每次收尾必过，按序）

1. `npx vitest run` → 当前基线全绿（数字见「当前基线」节）
2. `npx tsc -b` → 0 错
3. `npm run lint` → 0 错，警告数不超基线
3b. `npm run validate:design` → 6 项全过（设计系统门，2026-11-14 起）
4. 涉及桌面版：`npx tauri build` 成功 + 冒烟（启动 app.exe 看窗口标题 + `curl 127.0.0.1:8788/health` + taskkill 干净退出）
5. 涉及抓取链：真实抓一轮看横幅（耗时/源成败/无卡死）
6. 涉及 worker：worker 测试 19 绿
7. 提交纪律：一个 commit 一件事；`git add -A` 前先 `git status` 过目（防误装残留/无关文件混入，复盘 3.17）；提交前个人信息 grep 自查（`192.168|E:\\|C:\\Users` 等模式——仓库已公开，AGENTS 纪律 7）

视觉类改动加两步（2026-10-23 起常用）：
- 浏览器计算样式采样断言（字号/圆角/对比度——探针见会话记录，h1=28/h2=18/引导句 13/tnum 12）
- 窄屏 390px 溢出扫描 + 新增 UI 元素的暗色主题过目

## 发布打包（桌面版）

1. 版本号四处同步：`app/package.json`、`app/src-tauri/tauri.conf.json`、`app/src-tauri/Cargo.toml` 的 `version`，加设置关于页文案（Settings.tsx 搜 `v0.`；版本号注入 `__APP_VERSION__` 构建时自动跟随 package.json）；lock 文件用 `npm install --package-lock-only` 刷。
2. 打联网版（默认配置，产物约 10MiB；带签名需 TAURI_SIGNING_PRIVATE_KEY=私钥内容，密钥在 app/.tauri/）：`cd app && npx tauri build` → 拿走 `bundle/nsis/` 产物，改名加 `-online` 后缀 → **体积断言（5MB＜体积＜50MB）**，防配置错包改名冒充（0.1.21 与 2026-11-18 两轮事故防线）。
3. ~~打离线版~~ **已停产（2026-11-18 用户拍板：后续版本不再产出离线包）**——离线构建需临时切 conf 两轮打包，流程分叉曾两轮产出配置错包；联网版 bootstrapper 已覆盖缺 WebView2 自动补齐场景。0.1.24-fix 为末次双包（其离线包拍板前已产出，随版上传最后一次）。
3b. **安装 smoke（必过）**：联网版静默安装（`/S`）→ 注册表 `DisplayVersion` 核对 → 启动 → 网关 `/health` 通 → **关闭路径**：WM_CLOSE 优雅关闭后 `Get-Process` 确认进程归零（0.1.18 起修复的"关闭后进程残留"回归项）；数据守卫恢复演练（`local/verify-recovery-drill.py`，隔离数据目录跑四阶段：造数→基准与自动备份→清库触守卫→一键恢复）。
3a. 刷新在线演示版：`cd app && npm run build:demo` → 产物覆盖 `docs/demo/` → 提交推送（GitHub Pages 一两分钟自动上线；重引擎 64MB 不入演示构建，横幅已引导桌面版）。
4. Release：`gh release create vX.Y.Z <online.exe> --notes-file …`（notes 模板见 v0.1.9）。**随发 SHA256SUMS.txt**（backlog 47，岛仔实践）：`Get-FileHash` 生成安装包哈希清单一并上传，下载者可比对校验。
4a. **CHANGELOG 同步**：发布说明定稿时，把本版变化清单同步进 [CHANGELOG.md](../CHANGELOG.md)（最新在上；GitHub Release 说明直接复用同一段）。
4b. **发版同步清单（唯一执行依据）**：介绍页数字/回执文件名/下载按钮直链、Release 双平台清单、COS 双写、文档引用等散在多文件的发版必刷内容，已全部清单化在 [发版同步清单.md](../发版同步清单.md)——逐项执行勾选。纯记忆必漏（2026-11-02 介绍页七处漏网教训）。
5. Gitee 镜像同步（大陆下载通路，仓 gitee.com/LoganLink0/pwork，2026-10-27 由原 lsydy 空间改名）：`git push gitee master --tags` → Gitee API 建 Release（POST /repos/LoganLink0/pwork/releases，必填 target_commitish=master）→ 传附件（POST …/releases/{id}/attach_files，仅联网版，Gitee 附件上限 100MB 且匿名下载 403=平台规则需登录，入口文案已写明；仓库改路径会触发开源重新审核，期间匿名不可见属正常）。凭据已存 Windows 凭据管理器（gitee.com / LoganLink0）。
5. 更新器（0.1.11 起已启用）：签名密钥在 `app/.tauri/`（不入库，私钥丢失则永远无法推送更新）。已接 tauri-plugin-updater，conf 的 endpoints 指向 GitHub Releases 的 latest.json；构建带 `TAURI_SIGNING_PRIVATE_KEY`（本地构建命令与 CI 的仓库 Secrets 均已配）。**发版时须同时上传 latest.json 与安装包 .sig 到 Release 资产**（结构见官方文档：version + platforms.{target}.url/signature）。
6. 代码签名（未购买）：无证书时 Windows 提示"未知发布者"属预期；正式分发可购证书后配 `bundle.windows.certificateThumbprint`。macOS 同口径（Gatekeeper 右键打开，见发布说明）。

## 宣传物料（朋友圈分享图，一条命令出图）

1. 源都在 `docs/assets/`：`promo-1080.html`（版式模板，亮点/标题文案在这里改；版本与平台行是 `__PWORK_VER__` / `__PWORK_PLATFORM__` 占位符）、`promo-app-crop.png`（中央实拍素材）。
2. 合成：`node tools/make-promo.mjs`——版本号自动取 `app/package.json`（`--ver` 可覆盖）、平台行默认「Windows 与 macOS」（`--platform` 可改）、输出自动递增 `promo-1080-vN.png`；自动校验 1080×1080 与非空并打印 sha256。
3. 验收：出图后**必须人工看图**（Read/看图确认版式与文案），自动校验只是防线之一（复盘 3.37：哈希一致 ≠ 内容正确）。
4. 换中央实拍图：从**正在运行的桌面应用**截屏（WebView2 调试端口 CDP）裁切替换 `promo-app-crop.png` 入仓——截图禁止取自 dev 服务或临时目录（真源原则，3.37/3.38）。

## 开发约定

- 改完必须 **curl 验证 served 内容**（Vite watcher 竞态是本项目最高频坑：现象"改了不生效"，解法 curl→touch→按端口重启；复盘 3.1）。
- 新逻辑进 `engine/`（纯函数、依赖注入 now、可单测），再接 store/UI；测试先行抓过竞态与时区两类真 bug。
- 时间纪律：本地日期一律 `localDateOf/todayLocal`，禁裸 `toISOString().slice(0,10)`；注入参数体内禁读系统时钟（复盘 2.7）。
- 错误纪律：`void asyncFn()` 前想"它拒绝了谁知道"（全局网+错误日志）；静默 catch 要写明为什么静默。
- UI 改动对照 [DESIGN.md](./DESIGN.md) 与应用内 /design 页；新功能做入口审查（三步内可达）。
- 界面图标一律走 `components/shell/icons.tsx` 的 `Icon`（单色线性 SVG，尺寸四档 18/20/14/32）；彩色 emoji 不进界面，按钮文字不带装饰符号（DESIGN.md 图标节）。速记 Markdown 渲染用 marked + DOMPurify（DOMPurify 消毒后再注入，勿绕过）。
- 可点元素：优先真 `button`；div/span 扮演必须带 `role` + `tabIndex` + 键盘事件，全局 `[role='button' 等]` 已给手型，悬停反馈按卡片 hover 体系补（复盘 3.28）。
- 源文件一律用编辑工具写（Mimosa 钩子拦 Bash 写源码）；弹窗输入禁用 prompt（复盘 3.12）。

## 端口占用速查

5273 本项目 dev/serve · 8788 AI 网关 · 5177/5180/5274/5275 是用户其他项目（Corealize/MIND/RESUME），**杀进程前必查身份**（复盘 3.2/3.3）。孤儿进程：`netstat -ano | grep :端口` → 确认身份 → `taskkill //F //PID`。

**dev 网关劫持桌面版测试（2026-10-27 真实事故）**：本机同时跑 dev（vite 自带 node 网关占 8788）与桌面版时，桌面版内置 Rust 网关启动会让位（conflict 告警），此后桌面版/引导页的「保存并测试」全部打到 dev 网关——用的是源码目录 .env.local 的旧 Key，表现为「新 Key 保存后测试仍报 Key 无效」。诊断法：比较 `%APPDATA%/com.pwork.workbench/gateway.env` 的 Key 尾号与上游报错里的 `****尾号`。处理：停 dev 网关 → 重启桌面版。**给用户验证桌面版功能前，先确认 8788 归属桌面进程。**

## 浏览器自动化注意（IAB）

evaluate 跑在隔离世界（派发事件到不了页面监听器，验证全局处理用单测或真实交互，复盘 2.8）；fill 不触发 React onChange 时用真实键入；locator.click 卡可操作性时用 `locator.evaluate(el => el.click())` 兜底。
