mod attachments;
mod clip_history;
mod prefs;
mod db;
mod gateway;
mod isle;
mod mirror;
mod system;
mod ytdlp;

use std::sync::Mutex;
use tauri::{Emitter, Manager};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

/// 全局热键状态：当前生效的轮盘/置顶/剪贴板速记/剪贴板历史快捷键（事件分发判断用）
pub struct HotkeyState {
  pub wheel: Mutex<Option<Shortcut>>,
  #[cfg(windows)]
  pub topmost: Mutex<Option<Shortcut>>,
  pub capture: Mutex<Option<Shortcut>>,
  pub clip: Mutex<Option<Shortcut>>,
}

/// 工具轮盘的全局呼出键（应用外任何地方可呼出）。默认 Windows Ctrl+Alt+Q / macOS ⌘+Option+Q；
/// 键位自定义（0.4-3）由前端存配置、经 register_wheel_shortcut 在启动时/改动时重注册
#[cfg(target_os = "macos")]
const WHEEL_LABEL: &str = "⌘+Option+Q";
#[cfg(not(target_os = "macos"))]
const WHEEL_LABEL: &str = "Ctrl+Alt+Q";
const WHEEL_KEY: Code = Code::KeyQ;

/// 解析归一化键位串（如 "ctrl+alt+q"）为修饰键 + 主键码。主键限字母/数字/F 键
/// （与前端 wheelComboAllowed 同一口径）；解析失败返回人话错误
fn parse_hotkey_combo(combo: &str) -> Result<(Modifiers, Code), String> {
  let mut mods = Modifiers::empty();
  let mut main: Option<Code> = None;
  for part in combo.split('+').filter(|s| !s.is_empty()) {
    match part {
      "ctrl" => mods |= Modifiers::CONTROL,
      "shift" => mods |= Modifiers::SHIFT,
      "alt" => mods |= Modifiers::ALT,
      // macOS ⌘（与前端 keybinds 的 meta 段一致）
      "meta" | "cmd" => mods |= Modifiers::META,
      _ => {
        if main.is_some() {
          return Err(format!("键位串有多个主键：{}", combo));
        }
        main = Some(parse_main_key(part)?);
      }
    }
  }
  let code = main.ok_or_else(|| format!("键位串缺少主键：{}", combo))?;
  if mods.is_empty() {
    return Err("全局键必须带 Ctrl/Alt/Shift 修饰键（单键会劫持正常输入）".to_string());
  }
  Ok((mods, code))
}

/// 主键码：字母 / 数字 / F1–F12
fn parse_main_key(part: &str) -> Result<Code, String> {
  let code = match part {
    "a" => Code::KeyA, "b" => Code::KeyB, "c" => Code::KeyC, "d" => Code::KeyD,
    "e" => Code::KeyE, "f" => Code::KeyF, "g" => Code::KeyG, "h" => Code::KeyH,
    "i" => Code::KeyI, "j" => Code::KeyJ, "k" => Code::KeyK, "l" => Code::KeyL,
    "m" => Code::KeyM, "n" => Code::KeyN, "o" => Code::KeyO, "p" => Code::KeyP,
    "q" => Code::KeyQ, "r" => Code::KeyR, "s" => Code::KeyS, "t" => Code::KeyT,
    "u" => Code::KeyU, "v" => Code::KeyV, "w" => Code::KeyW, "x" => Code::KeyX,
    "y" => Code::KeyY, "z" => Code::KeyZ,
    "0" => Code::Digit0, "1" => Code::Digit1, "2" => Code::Digit2, "3" => Code::Digit3,
    "4" => Code::Digit4, "5" => Code::Digit5, "6" => Code::Digit6, "7" => Code::Digit7,
    "8" => Code::Digit8, "9" => Code::Digit9,
    "f1" => Code::F1, "f2" => Code::F2, "f3" => Code::F3, "f4" => Code::F4,
    "f5" => Code::F5, "f6" => Code::F6, "f7" => Code::F7, "f8" => Code::F8,
    "f9" => Code::F9, "f10" => Code::F10, "f11" => Code::F11, "f12" => Code::F12,
    "`" => Code::Backquote,
    _ => return Err(format!("全局键主键只支持字母/数字/F1–F12/反引号：{}", part)),
  };
  Ok(code)
}

/// 键位自定义（0.4-3）：前端在启动/改键时调用——注销旧的全局键，注册新的。
/// 与 setup 里的默认注册共用同一套全局快捷键通道，重复启动调用幂等（先注销再注册）
#[tauri::command]
fn register_global_hotkeys(
  app: tauri::AppHandle,
  state: tauri::State<HotkeyState>,
  wheel: String,
  topmost: String,
  clipboard: String,
  clip_history: String,
) -> Result<serde_json::Value, String> {
  let shortcuts = app.global_shortcut();
  shortcuts.unregister_all().map_err(|e| format!("注销旧键位失败：{}", e))?;
  let (wheel_mods, wheel_code) = parse_hotkey_combo(&wheel).map_err(|e| format!("轮盘键位：{}", e))?;
  shortcuts
    .register(Shortcut::new(Some(wheel_mods), wheel_code))
    .map_err(|e| format!("注册轮盘键位失败（可能被其他应用占用）：{}", e))?;
  let (cap_mods, cap_code) = parse_hotkey_combo(&clipboard).map_err(|e| format!("剪贴板键位：{}", e))?;
  shortcuts
    .register(Shortcut::new(Some(cap_mods), cap_code))
    .map_err(|e| format!("注册剪贴板键位失败（可能被其他应用占用）：{}", e))?;
  let (clip_mods, clip_code) = parse_hotkey_combo(&clip_history).map_err(|e| format!("剪贴板历史键位：{}", e))?;
  shortcuts
    .register(Shortcut::new(Some(clip_mods), clip_code))
    .map_err(|e| format!("注册剪贴板历史键位失败（可能被其他应用占用）：{}", e))?;
  let mut topmost_label = String::new();
  #[cfg(windows)]
  {
    let (topmost_mods, topmost_code) = parse_hotkey_combo(&topmost).map_err(|e| format!("置顶键位：{}", e))?;
    shortcuts
      .register(Shortcut::new(Some(topmost_mods), topmost_code))
      .map_err(|e| format!("注册置顶键位失败（可能被其他应用占用）：{}", e))?;
    topmost_label = display_combo(&topmost);
  }
  *state.wheel.lock().map_err(|_| "状态锁不可用")? = Some(Shortcut::new(Some(wheel_mods), wheel_code));
  *state.capture.lock().map_err(|_| "状态锁不可用")? = Some(Shortcut::new(Some(cap_mods), cap_code));
  *state.clip.lock().map_err(|_| "状态锁不可用")? = Some(Shortcut::new(Some(clip_mods), clip_code));
  #[cfg(windows)]
  {
    let (topmost_mods, topmost_code) = parse_hotkey_combo(&topmost).map_err(|e| format!("置顶键位：{}", e))?;
    *state.topmost.lock().map_err(|_| "状态锁不可用")? = Some(Shortcut::new(Some(topmost_mods), topmost_code));
  }
  #[cfg(not(windows))]
  let _ = topmost;
  Ok(serde_json::json!({ "wheel": display_combo(&wheel), "topmost": topmost_label, "clipboard": display_combo(&clipboard), "clipHistory": display_combo(&clip_history) }))
}

/// 前端展示用：归一化串转显示格式（与 engine/keybinds displayCombo 一致）
fn display_combo(combo: &str) -> String {
  combo
    .split('+')
    .map(|p| {
      let mut c = p.chars();
      match c.next() {
        Some(f) => f.to_uppercase().collect::<String>() + c.as_str(),
        None => String::new(),
      }
    })
    .collect::<Vec<_>>()
    .join("+")
}

/// 设置 → 外部接入：读取库写入令牌（网关启动时缺失会自动生成并写回 gateway.env）
#[tauri::command]
fn get_library_token(state: tauri::State<gateway::SharedConfig>) -> String {
  state.lock().unwrap().library_token.clone()
}

/// 引导页/设置页写入网关 Key：合并进 gateway.env（保留用户手写的其它行），并热更新运行中的网关——
/// 无需重启应用，写完即可发起连接测试
#[tauri::command]
fn save_gateway_key(
    state: tauri::State<gateway::SharedConfig>,
    app: tauri::AppHandle,
    key: String,
    base_url: String,
    model: String,
) -> Result<(), String> {
    let key = key.trim().to_string();
    let base_url = base_url.trim().to_string();
    let model = model.trim().to_string();
    if key.is_empty() {
        return Err("Key 不能为空".into());
    }
    // env 文件一行一个值：换行可注入额外的键值行，必须拒绝（Key 本体常见 base64/连字符，等号合法）
    if key.contains(['\n', '\r', '\0']) || key.starts_with('#') {
        return Err("Key 含换行或注释符，不是合法的值".into());
    }
    for v in [&base_url, &model] {
        if v.contains(['\n', '\r', '\0', '"']) {
            return Err("上游地址/模型名含非法字符".into());
        }
    }
    let data_dir = db::app_data_dir(&app)?;
    let _ = std::fs::create_dir_all(&data_dir);
    let file = data_dir.join("gateway.env");
    let mut lines: Vec<String> = std::fs::read_to_string(&file)
        .unwrap_or_default()
        .lines()
        .map(|l| l.trim_end().to_string())
        .collect();
    // 三个键整组重写：先删同名的旧行（含用户手写的重复行），值非空再追加；注释行不含「键=」形态不受影响
    for (name, val) in [
        ("PWORK_LLM_API_KEY", key),
        ("PWORK_LLM_BASE_URL", base_url),
        ("PWORK_LLM_MODEL", model),
    ] {
        lines.retain(|l| l.split('=').next().map(|k| k.trim() != name).unwrap_or(true));
        if !val.is_empty() {
            lines.push(format!("{name}={val}"));
        }
    }
    std::fs::write(&file, format!("{}\n", lines.join("\n"))).map_err(|e| e.to_string())?;
    // 同目录轮换副本（复盘 3.64）：gateway.env 是 Key 的唯一落点，损坏/丢失即不可逆——
    // 副本同权限同目录，永不进导出与备份包裹
    let bak = data_dir.join("gateway.env.autobak");
    let _ = std::fs::copy(&file, &bak);
    // 热更新：重新从盘上加载（与启动时同一路径），后续请求立即用新 Key
    *state.lock().unwrap() = gateway::GatewayConfig::load(&data_dir);
    Ok(())
}

/// 引导页「一键部署」（桌面版）：在安装目录自带的 worker 资源里新开控制台窗口运行部署向导——
/// 部署源码随应用打包（bundle.resources），用户无需选择任何位置。
#[tauri::command]
fn open_deploy_wizard(app: tauri::AppHandle) -> Result<(), String> {
    let worker_dir = app
        .path()
        .resource_dir()
        .map_err(|e| format!("定位安装目录失败：{e}"))?
        .join("worker");
    // Windows 走 cmd 包装（部署向导.cmd）；macOS 走 Terminal 打开等价 shell 脚本
    #[cfg(windows)]
    let wizard_entry = "部署向导.cmd";
    #[cfg(not(windows))]
    let wizard_entry = "部署向导.sh";
    if !worker_dir.join(wizard_entry).is_file() {
        return Err("安装目录里没找到部署向导——请重新安装应用（安装包损坏或被安全软件删改）".into());
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // CREATE_NEW_CONSOLE 开独立窗口跑向导；/k 让窗口在脚本结束后保留（向导输出的端点/Token 要抄）
        std::process::Command::new("cmd")
            .args(["/k", "call 部署向导.cmd"])
            .current_dir(&worker_dir)
            .creation_flags(0x0010_0000)
            .spawn()
            .map_err(|e| format!("部署窗口启动失败：{e}"))?;
        Ok(())
    }
    #[cfg(target_os = "macos")]
    {
        // Terminal.app 打开 shell 向导（窗口保留，脚本结束不关）
        std::process::Command::new("open")
            .args(["-a", "Terminal", wizard_entry])
            .current_dir(&worker_dir)
            .spawn()
            .map_err(|e| format!("部署窗口启动失败：{e}"))?;
        Ok(())
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = worker_dir;
        Err("仅支持 Windows 与 macOS".into())
    }
}

/// 显示主窗（2026-11-16 白屏修复）：主窗以 visible:false 创建（WebView 加载期不露
/// 白底空窗），前端首帧渲染完成后调本命令——用户看到的直接是带内容的界面。
/// 单实例二次启动与托盘路径的既有 show 调用不受影响（它们各自显式 show）。
#[tauri::command]
fn show_main_window(app: tauri::AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// 主窗标题栏主题跟随（2026-11-23 用户指出：网页 data-theme 管不到原生标题栏，
/// 深色模式下标题栏仍为浅色）。theme=None 即跟随系统（对应应用「跟随系统」档）。
#[tauri::command]
fn window_set_theme(app: tauri::AppHandle, theme: Option<String>) -> Result<(), String> {
    let main = app
        .get_webview_window("main")
        .ok_or_else(|| "主窗口不存在".to_string())?;
    match theme.as_deref() {
        Some("dark") => main
            .set_theme(Some(tauri::Theme::Dark))
            .map_err(|e| e.to_string())?,
        Some("light") => main
            .set_theme(Some(tauri::Theme::Light))
            .map_err(|e| e.to_string())?,
        _ => main.set_theme(None).map_err(|e| e.to_string())?,
    }
    Ok(())
}

/// 打开外部网页（桌面版）：WebView 不处理 target=_blank 的外链，
/// 统一由这里交给系统默认浏览器。只放行 http/https，其余一律拒绝。
#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    let parsed = url::Url::parse(&url).map_err(|_| "链接格式无效".to_string())?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return Err("只支持打开网页链接（http/https）".into());
    }
    #[cfg(windows)]
    {
        // explorer 用系统默认浏览器打开 URL；URL 作为单个参数传递，不经 shell 解析
        std::process::Command::new("explorer")
            .arg(url)
            .spawn()
            .map_err(|e| format!("打开浏览器失败：{e}"))?;
        Ok(())
    }
    #[cfg(target_os = "macos")]
    {
        // macOS 系统标准：open 命令交给默认浏览器
        std::process::Command::new("open")
            .arg(url)
            .spawn()
            .map_err(|e| format!("打开浏览器失败：{e}"))?;
        Ok(())
    }
    #[cfg(target_os = "linux")]
    {
        std::process::Command::new("xdg-open")
            .arg(url)
            .spawn()
            .map_err(|e| format!("打开浏览器失败：{e}"))?;
        Ok(())
    }
    #[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
    {
        Err("仅支持 Windows 与 macOS".into())
    }
}

/// 应用内一键部署（2026-10-27 用户拍板）：不再弹终端窗口——后台跑部署向导的全自动模式，
/// 逐行输出推给前端（deploy-log），@@step/@@done/@@fail 标记解析成结构化事件；
/// 偏好参数由前端带入（本地采集配置），部署即同步口味到云端。
#[tauri::command]
fn deploy_cloud(
    app: tauri::AppHandle,
    interests: String,
    dislikes: String,
    context: String,
) -> Result<(), String> {
    let worker_dir = app
        .path()
        .resource_dir()
        .map_err(|e| format!("定位安装目录失败：{e}"))?
        .join("worker");
    if !worker_dir.join("scripts").join("deploy-wizard.mjs").is_file() {
        return Err("安装目录里没找到部署源码——请重新安装应用（安装包损坏或被安全软件删改）".into());
    }
    // 平台差异只在"是否隐藏窗口"一处：macOS 上 spawn 图形会话进程默认无终端窗口
    use std::io::BufRead;
    let mut cmd = std::process::Command::new("node");
    cmd.arg("scripts/deploy-wizard.mjs")
        .arg("--auto")
        .arg("--interests").arg(&interests)
        .arg("--dislikes").arg(&dislikes)
        .arg("--context").arg(&context)
        .current_dir(&worker_dir);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW：应用内部署，不出终端
    }
    let mut child = cmd
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map_err(|e| format!("部署进程启动失败：{e}（确认电脑装了 Node.js ≥ 20）"))?;
    let stdout = child.stdout.take().ok_or("无法读取部署输出")?;
    std::thread::spawn(move || {
        for line in std::io::BufReader::new(stdout).lines().map_while(Result::ok) {
            let _ = app.emit("deploy-log", &line);
            if let Some(rest) = line.strip_prefix("@@step ") {
                let _ = app.emit("deploy-step", rest);
            } else if let Some(rest) = line.strip_prefix("@@fail ") {
                let _ = app.emit("deploy-fail", rest);
            } else if let Some(rest) = line.strip_prefix("@@done ") {
                let mut fields = std::collections::HashMap::new();
                for part in rest.split_whitespace() {
                    if let Some((k, v)) = part.split_once('=') {
                        fields.insert(k.to_string(), v.to_string());
                    }
                }
                let _ = app.emit("deploy-done", serde_json::json!({
                    "endpoint": fields.get("endpoint").cloned().unwrap_or_default(),
                    "token": fields.get("token").cloned().unwrap_or_default(),
                    "account": fields.get("account").cloned().unwrap_or_default(),
                    "db": fields.get("db").cloned().unwrap_or_default(),
                }));
            }
        }
        let _ = child.wait();
    });
    Ok(())
}

/// 轮盘专用窗的显示/隐藏（无焦点系统工具形态）：弹出位置=鼠标光标（轮盘中心对准光标），
/// clamp 到光标所在显示器的工作区内。全程不 set_focus——foreground 始终是用户正在用的窗口，
/// 「置顶当前窗口」等系统动作因此无需记忆呼出前的前台窗口。
fn toggle_wheel_window(app: &tauri::AppHandle) {
  let Some(w) = app.get_webview_window("wheel") else { return };
  let visible = w.is_visible().unwrap_or(false);
  if visible {
    let _ = w.hide();
    return;
  }
  const SIZE: f64 = 420.0;
  let half = SIZE / 2.0;
  let mut point = app.cursor_position().unwrap_or(tauri::PhysicalPosition::new(0.0, 0.0));
  if let Ok(Some(monitor)) = app.monitor_from_point(point.x, point.y) {
    let pos = monitor.position();
    let size = monitor.size();
    point.x = point.x.clamp(pos.x as f64 + half, pos.x as f64 + size.width as f64 - half);
    point.y = point.y.clamp(pos.y as f64 + half, pos.y as f64 + size.height as f64 - half);
  }
  // 记住弹出前的前台：同进程场景（前台=PWORK 主窗）下 WebView2 渲染路径会绕过
  // NOACTIVATE 抢走前台，show 后显式归还——「不夺焦」对跨应用与同进程两场景都成立
  let fg_before = system::foreground_hwnd();
  let _ = w.set_position(tauri::PhysicalPosition::new(point.x - half, point.y - half));
  let _ = w.show();
  if let Some(h) = fg_before {
    system::restore_foreground(h);
  }
  let _ = app.emit("wheel-show", ());
}

/// 轮盘动作分发（前端 wheel 窗调用）：系统动作直接执行、应用动作先唤醒主窗再发事件。
/// wheel 窗自身永不夺焦；只有用户点了「速记/抓取/页面」这类应用动作时才唤主窗（合理夺焦）。
#[tauri::command]
fn wheel_dispatch_action(app: tauri::AppHandle, kind: String, target: String) -> Result<(), String> {
  if let Some(w) = app.get_webview_window("wheel") {
    let _ = w.hide();
  }
  match kind.as_str() {
    "url" => {
      if target.is_empty() {
        return Err("网址为空".into());
      }
      open_external_url(target)
    }
    "topmost" => {
      let r = system::toggle_topmost_window();
      let _ = app.emit("topmost-toggled", r.unwrap_or_else(|e| format!("失败：{}", e)));
      Ok(())
    }
    "quick" | "fetch" | "route" => {
      if let Some(main) = app.get_webview_window("main") {
        let _ = main.show();
        let _ = main.unminimize();
        let _ = main.set_focus();
      }
      let _ = app.emit("wheel-action", serde_json::json!({ "kind": kind, "target": target }));
      Ok(())
    }
    other => Err(format!("未知轮盘动作：{other}")),
  }
}

/// 剪贴板历史浮层的呼出/收起（主窗 overlay 形态，0.1.29 项 49）：热键把主窗提到前台
/// 并发 clip-open 事件（前端 overlay 打开）；已可见时再按热键 = 收起（toggle 语义）。
fn toggle_clip_window(app: &tauri::AppHandle) {
  let Some(w) = app.get_webview_window("main") else { return };
  // 前端 overlay 的开合状态经 clip-open/clip-close 事件对称通知；Rust 侧只负责
  // 主窗可见性与事件派发（不再维护独立窗）
  let _ = w.show();
  let _ = w.unminimize();
  let _ = w.set_focus();
  let _ = app.emit("clip-open", ());
}

/// 隐藏轮盘窗（前端点空白处/超时的关闭路径）
#[tauri::command]
fn wheel_hide(app: tauri::AppHandle) -> Result<(), String> {
  if let Some(w) = app.get_webview_window("wheel") {
    let _ = w.hide();
  }
  Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  tauri::Builder::default()
    .manage(HotkeyState {
      wheel: Mutex::new(None),
      #[cfg(windows)]
      topmost: Mutex::new(None),
      capture: Mutex::new(None),
      clip: Mutex::new(None),
    })
    // 剪贴板速记（系统工具台第二批）：全局热键读剪贴板入速记库
    .plugin(tauri_plugin_clipboard_manager::init())
    .plugin(
      tauri_plugin_global_shortcut::Builder::new()
        .with_handler(|app, shortcut, event| {
          if event.state != ShortcutState::Pressed {
            return;
          }
          // 热键分发：先判置顶（Windows 专属字段与 Win32 调用，cfg 门控）、再判剪贴板速记，最后走轮盘
          let state = app.state::<HotkeyState>();
          #[cfg(windows)]
          {
            let is_topmost = state
              .topmost
              .lock()
              .map(|t| t.as_ref() == Some(shortcut))
              .unwrap_or(false);
            if is_topmost {
              let r = system::toggle_topmost_window();
              let _ = app.emit(
                "topmost-toggled",
                r.unwrap_or_else(|e| format!("失败：{}", e)),
              );
              return;
            }
          }
          let is_capture = state
            .capture
            .lock()
            .map(|c| c.as_ref() == Some(shortcut))
            .unwrap_or(false);
          if is_capture {
            // 剪贴板速记：不唤窗口不夺焦点——读剪贴板、入库、发通知都在前端事件里完成（看到就摘）；
            // 触发瞬间的前台窗口标题随事件下发，速记里标来源（2026-11-10 用户反馈）
            let from = system::foreground_window_title();
            let _ = app.emit("clipboard-capture", serde_json::json!({ "from": from }));
            return;
          }
          let is_clip = state
            .clip
            .lock()
            .map(|c| c.as_ref() == Some(shortcut))
            .unwrap_or(false);
          if is_clip {
            // 剪贴板历史浮层：随时呼出（其他应用在前台也可用），有焦点小窗
            toggle_clip_window(app);
            return;
          }
          let is_wheel = state
            .wheel
            .lock()
            .map(|w| w.as_ref() == Some(shortcut))
            .unwrap_or(true); // 状态缺失时按轮盘处理（兼容默认注册路径）
          if !is_wheel {
            return;
          }
          // 轮盘=独立无焦点小窗（系统工具形态）：光标位置弹出、不唤主窗不夺焦——
          // foreground 始终是用户窗口，置顶等系统动作直接作用
          toggle_wheel_window(app);
        })
        .build(),
    )
    .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
      // 已在运行时聚焦主窗口，而不是再开一个实例（两个实例写同一个库有竞态）
      if let Some(w) = app.get_webview_window("main") {
        let _ = w.set_focus();
        let _ = w.unminimize();
      }
    }))
    .setup(|app| {
      // 伴生窗彻底退出任务栏/Alt-Tab/分组预览（0.1.29 用户实测「任务栏两个窗口」
      // 2026-12-16，Alt-Tab 里的伴生窗预览二次指认）：初始剥一次 WS_EX_APPWINDOW +
      // ITaskbarList 双保险，交互线程内每 1.6 秒周期维持（tao 样式重算会写回，
      // 见 isle.rs strip_all_companion_appwindow）
      isle::strip_all_companion_appwindow(app.handle());
      for label in ["wheel", "isle", "isle-anchor", "palette"] {
        if let Some(w) = app.get_webview_window(label) {
          let _ = w.set_skip_taskbar(true);
        }
      }
      // 胶囊岛锚点交互线程：悬停呼出/按住拖动全在 Rust 轮询+低级鼠标钩子驱动
      // （WebView2 对经历隐藏循环的窗不再派发 mousedown——实测，页面侧交互不可靠）
      isle::spawn_anchor_interactor(app.handle().clone());
      // 锚点尺寸常驻看护（0.1.26 首项）：创建态+DWM 隐形边的尺寸偏差可能在 show 后
      // 守卫窗口之后才落上（装机冷启动实测 116×41 持续存在），500ms 周期回读补齐
      isle::spawn_anchor_size_watcher(app.handle().clone());
      // 应用内更新（0.2）：更新包与签名清单挂 GitHub Releases，插件在设置页触发检查/下载/重启
      app.handle().plugin(tauri_plugin_updater::Builder::new().build())?;
      app.handle().plugin(tauri_plugin_process::init())?;
      // 系统通知（0.4）：待办到期/复盘节奏/日报就绪三类提醒（设置页可关）
      app.handle().plugin(tauri_plugin_notification::init())?;
      // 运行日志（复盘 3.49 教训项）：发布版也落盘——迁移/更新等关键流程偶发出问题时
      // 现场才有取证能力。日志写应用数据目录的 logs/（KeepAll 保留历史），调试另走 stdout
      // 日志字段白名单（2026-11-24 外部审核 2.9 收口，scan 起点见 lib.rs tests）：
      //   允许 = 时间戳/级别/模块名、数值（端口/行数/条数/耗时/尺寸/坐标）、枚举与
      //   状态词（形态/事件名/退出码）、配置元数据（上游地址/是否已配 Key，永不落 Key 本体）、
      //   库/OS 返回的错误原文。
      //   禁止 = 剪贴板文本、窗口标题、用户输入的正文/速记/任务名等一切内容性文本
      //   （剪贴板捕获是既有功能，日志碰内容即触敏——MiniDock 学习点⑤）。
      //   前端 console 不落盘（未接 plugin-log 前端桥），落盘面仅本仓 Rust log:: 调用点。
      app.handle().plugin(
        tauri_plugin_log::Builder::new()
          .targets([
            tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::LogDir { file_name: None }),
            tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::Stdout),
          ])
          .level(log::LevelFilter::Info)
          .rotation_strategy(tauri_plugin_log::RotationStrategy::KeepAll)
          .build(),
      )?;
      // 内嵌网关：AI Key 的安全存放点（127.0.0.1，随应用启停）。
      // 端口被占（如开发版 Node 网关在跑）时让位，但发事件告知前端——
      // 8788 也可能是恶意进程冒名占位，用户应能察觉（安全审计 F12）
      let data_dir = db::app_data_dir(&app.handle())?;
      let _ = std::fs::create_dir_all(&data_dir);
      let shared_gw = gateway::start(data_dir, app.handle().clone());
      app.manage(shared_gw);

      // 剪贴板历史（0.1.29 项 49，Windows 专属）：前端轮询 + clip_read_current 深读形态
      // （2026-12-14 定案）。监听线程的两种形态（消息窗/后台轮询）都会导致主窗挂起
      // （事件 1002 Application Hang + 转储栈实锤），已全部移除——检测在前端定时
      // clip_peek（一个 DWORD 读取），变化才 clip_read_current（async 线程池深读）。
      // 无常驻线程、无隐藏窗口、无全局注册。

      // 工具轮盘：全局快捷键呼出（桌面版专属，网页版走命令面板）；macOS 默认 ⌘+Option，其余 Ctrl+Alt
      // 置顶窗口（系统工具台第一批，Windows）：默认 Ctrl+Alt+T，键位中心可改
      // 剪贴板速记（系统工具台第二批，全平台）：默认 Ctrl+Alt+V（macOS ⌘+Option+V），键位中心可改
      // 注册失败（组合键被其他应用占用）不致命：降级为日志告警，应用照常启动，
      // 键位中心改键后即可重注册——装机 smoke 抓出过热键冲突杀死整个应用启动的案例
      #[cfg(target_os = "macos")]
      let mods = Modifiers::META | Modifiers::ALT;
      #[cfg(not(target_os = "macos"))]
      let mods = Modifiers::CONTROL | Modifiers::ALT;
      let mut hotkey_notes: Vec<&str> = Vec::new();
      let wheel_ok = app.global_shortcut().register(Shortcut::new(Some(mods), WHEEL_KEY)).is_ok();
      if !wheel_ok {
        hotkey_notes.push("轮盘");
      }
      #[cfg(windows)]
      {
        let topmost_mods = Modifiers::CONTROL | Modifiers::ALT;
        let topmost_ok = app.global_shortcut().register(Shortcut::new(Some(topmost_mods), Code::KeyT)).is_ok();
        if !topmost_ok {
          hotkey_notes.push("置顶");
        }
        if let Some(s) = app.try_state::<HotkeyState>() {
          *s.topmost.lock().map_err(|_| "热键状态锁不可用")? =
            Some(Shortcut::new(Some(topmost_mods), Code::KeyT));
        }
      }
      let cap_mods = Modifiers::CONTROL | Modifiers::ALT;
      let cap_ok = app.global_shortcut().register(Shortcut::new(Some(cap_mods), Code::KeyV)).is_ok();
      if !cap_ok {
        hotkey_notes.push("剪贴板");
      }
      // 剪贴板历史浮层（0.1.29 项 49）：默认 Ctrl+`（对标 x-Hub），键位中心可改；
      // 仅 Windows 注册（macOS 无监听实现，注册了也无内容来源）
      #[cfg(windows)]
      {
        let clip_mods = Modifiers::CONTROL;
        let clip_ok = app.global_shortcut().register(Shortcut::new(Some(clip_mods), Code::Backquote)).is_ok();
        if !clip_ok {
          hotkey_notes.push("剪贴板历史");
        }
        if let Some(s) = app.try_state::<HotkeyState>() {
          *s.clip.lock().map_err(|_| "热键状态锁不可用")? =
            Some(Shortcut::new(Some(clip_mods), Code::Backquote));
        }
      }
      if let Some(s) = app.try_state::<HotkeyState>() {
        *s.wheel.lock().map_err(|_| "热键状态锁不可用")? =
          Some(Shortcut::new(Some(mods), WHEEL_KEY));
        *s.capture.lock().map_err(|_| "热键状态锁不可用")? =
          Some(Shortcut::new(Some(cap_mods), Code::KeyV));
      }
      if hotkey_notes.is_empty() {
        log::info!("全局热键已注册：{} / 置顶切换（Windows）/ 剪贴板速记", WHEEL_LABEL);
      } else {
        log::warn!("全局热键部分注册失败（被其他应用占用）：{}——应用继续，键位中心改键后可恢复", hotkey_notes.join("、"));
      }
      // 透明小窗去系统装饰（3.2 视觉批用户两次抓出）：Win11 给所有窗口画系统边框、
      // 圆角裁切与投影——三者叠加就是透明窗上看到的「正方形边界线/矩形框」。
      // 轮盘窗与胶囊岛窗全部关闭三项，窗口只剩前端绘制的内容。
      #[cfg(windows)]
      {
        use windows::Win32::Foundation::COLORREF;
        use windows::Win32::Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_BORDER_COLOR, DWMWA_WINDOW_CORNER_PREFERENCE};
        fn strip_window_chrome(w: &tauri::WebviewWindow) {
          let _ = w.set_shadow(false);
          if let Ok(hwnd) = w.hwnd() {
            let none_color = COLORREF(0xFFFF_FFFE); // DWMWA_COLOR_NONE：不绘制系统边框
            let no_round: u32 = 1; // DWMWCP_DONOTROUND：不做圆角裁切
            unsafe {
              let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWA_BORDER_COLOR,
                &none_color as *const COLORREF as *const core::ffi::c_void,
                std::mem::size_of::<COLORREF>() as u32,
              );
              let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWA_WINDOW_CORNER_PREFERENCE,
                &no_round as *const u32 as *const core::ffi::c_void,
                std::mem::size_of::<u32>() as u32,
              );
            }
          }
        }
        if let Some(w) = app.get_webview_window("wheel") {
          strip_window_chrome(&w);
        }
        if let Some(w) = app.get_webview_window("isle") {
          strip_window_chrome(&w);
        }
        if let Some(w) = app.get_webview_window("palette") {
          strip_window_chrome(&w);
        }
        // isle-anchor（双窗批新增的收纳锚点窗）必须同列：漏授权时 Win11 系统边框、
        // 圆角裁切与投影原样画在窗框带里=用户看到的「胶囊外框线」（3.2 视觉批历史
        // 修复点未随新窗继承，2026-11-22 用户第三次抓出）——历史修复点核对必须
        // 覆盖「新增窗口」这一类变更。
        if let Some(w) = app.get_webview_window("isle-anchor") {
          strip_window_chrome(&w);
        }
      }
      Ok(())
    })
    .manage(db::DbState(std::sync::Mutex::new(None)))
    .manage(db::TxOwner(std::sync::Mutex::new(None)))
    .invoke_handler(tauri::generate_handler![
      show_main_window,
      save_gateway_key,
      get_library_token,
      open_deploy_wizard,
      open_external_url,
      deploy_cloud,
      register_global_hotkeys,
      system::toggle_topmost,
      system::shell_bridge_install,
      wheel_dispatch_action,
      wheel_hide,
      clip_history::set_clip_history_enabled,
      clip_history::get_clip_history_enabled,
      clip_history::clip_peek,
      clip_history::clip_read_current,
      clip_history::clip_image_read,
      clip_history::clip_image_remove,
      clip_history::clip_files_restore,
      clip_history::clip_image_write_back,
      clip_history::clip_text_restore,
      clip_history::clip_file_read,
      clip_history::clip_history_hide,
      isle::isle_restore,
      isle::isle_anchor_snap_top,
      isle::isle_body_drag_start,
      isle::isle_hide_all,
      isle::isle_note_goto,
      isle::isle_set_activity,
      isle::isle_set_avoid_fullscreen,
      isle::isle_open_main,
      isle::isle_open_palette,
      isle::palette_hide,
      isle::palette_goto,
      ytdlp::ytdlp_probe,
      ytdlp::ytdlp_fetch_playlist,
      db::db_probe,
      db::db_open,
      db::db_select,
      db::db_write,
      db::db_exec,
      window_set_theme,
      db::db_begin,
      db::db_commit,
      db::db_rollback,
      db::db_destroy,
      db::db_migrate_batch,
      db::db_migrate_finish,
      db::db_columns,
      db::backup_file_io,
      mirror::mirror_write_file,
      mirror::mirror_remove_file,
      mirror::mirror_list_dir,
      mirror::mirror_remove_dir,
      attachments::attachment_write,
      attachments::attachment_read,
      attachments::attachment_delete,
      attachments::attachment_stats,
      prefs::prefs_read,
      prefs::prefs_write,
    ])
    .build(tauri::generate_context!())
    .expect("error while building tauri application")
    .run(|app_handle, event| {
      // 主窗口销毁 = 整个应用退出（0.1.18 发版 smoke 发现的缺陷修复）：工具轮盘是
      // 常驻隐藏小窗（visible:false），此前主窗口关闭后它把进程留成"零窗口假活"——
      // 用户点主窗口 X 后进程残留、再点图标因单实例聚焦落空而毫无反应。
      // 用 Destroyed（窗口已销毁的终态事件）兜住所有关闭来源（点 X / WM_CLOSE / 系统关机）
      // 胶囊岛原生拖拽过程持续上报 Moved（前端据此持久化驻留点与判定上缘吸附）
      match event {
        tauri::RunEvent::WindowEvent { label, event: tauri::WindowEvent::Destroyed, .. } => {
          if label == "main" {
            log::info!("主窗口已关闭，应用退出");
            app_handle.exit(0);
            // 僵尸看门狗（0.1.25「关主窗后进程不退」backlog 修）：exit(0) 依赖向各
            // webview 投递消息，任一 webview 已销毁/挂死时 tauri 报
            // 「failed to exit: failed to send message to the webview」且退出流程可能
            // 停摆——进程残留握单实例锁，用户被迫强杀（复盘 3.64 的配置清零事故正
            // 是被迫强杀引起）。2 秒后仍在即硬退出：此时窗口已全部销毁、无用户可
            // 交互状态，唯一丢失面是被卡死 webview 里永远不会刷新的异步写（僵尸
            // 情形下本来就永远刷不出来），看门狗严格更优。
            std::thread::spawn(|| {
              std::thread::sleep(std::time::Duration::from_secs(2));
              log::warn!("优雅退出未在 2 秒内完成，硬退出（僵尸看门狗兜底）");
              std::process::exit(0);
            });
          }
        }
        tauri::RunEvent::ExitRequested { code, .. } => {
          log::info!("退出请求 ExitRequested code={:?}", code);
        }
        tauri::RunEvent::Exit => {
          log::info!("事件循环退出完成");
        }
        tauri::RunEvent::WindowEvent { label, event: tauri::WindowEvent::Moved(phys), .. } => {
          if label == "isle" {
            let _ = app_handle.emit("isle-moved", serde_json::json!({ "x": phys.x, "y": phys.y }));
          }
        }
        // 问小 P 独立窗失焦即收起（Spotlight 惯例）：点击窗格外的任何地方都会让它
        // 失去激活，立即隐藏——用户不需要先把焦点移回窗格再按 Esc
        tauri::RunEvent::WindowEvent { label, event: tauri::WindowEvent::Focused(false), .. } => {
          if label == "palette" {
            if let Some(p) = app_handle.get_webview_window("palette") {
              let _ = p.hide();
            }
          }
        }
        _ => {}
      }
    });
}

#[cfg(test)]
mod log_privacy_tests {
  /// 运行日志字段白名单门禁（2026-11-24 外部审核 2.9）：扫描全部 Rust 日志调用点，
  /// 剥掉字符串字面量后，参数段不得出现内容性来源标识符（剪贴板文本/窗口标题/
  /// 正文变量）——白名单语义见 setup 里的日志插件注释。lib.rs:581 的「剪贴板速记」
  /// 是功能名静态文案（位于字面量内，不在参数段），扫描不受影响。
  #[test]
  fn 日志触点参数段不含内容性标识符() {
    use std::fmt::Write as _;
    use std::path::PathBuf;
    let src = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut files = Vec::new();
    for entry in std::fs::read_dir(&src).unwrap() {
      let p = entry.unwrap().path();
      if p.extension().map_or(false, |e| e == "rs") {
        files.push(p);
      }
    }
    assert!(files.len() >= 8, "源文件数量骤降：{}", files.len());
    let banned = ["clipboard_text", "clipboard", "window_title", "getwindowtext", "note_body", "input_text", "content_text", "user_text"];
    for f in &files {
      let text = std::fs::read_to_string(f).unwrap();
      for (i, line) in text.lines().enumerate() {
        if !line.contains("log::info!") && !line.contains("log::warn!") && !line.contains("log::error!") {
          continue;
        }
        // 取调用区域（本行 + 至多 6 行，覆盖多行参数），剥掉字符串字面量再扫描参数段
        let rest = text.lines().skip(i).take(7).collect::<Vec<_>>().join(" ");
        let mut stripped = String::new();
        let mut in_str = false;
        let mut chars = rest.chars().peekable();
        while let Some(c) = chars.next() {
          match c {
            '"' => in_str = !in_str,
            '\\' if in_str => {
              chars.next();
            }
            _ if in_str => {}
            _ => {
              stripped.push(c);
            }
          }
        }
        let lower = stripped.to_lowercase();
        let _ = write!(stripped, "");
        let hit = banned.iter().find(|b| lower.contains(*b));
        assert!(
          hit.is_none(),
          "日志调用点 {}:{} 参数段引用内容性标识符 {:?}——违反日志字段白名单（白名单见 setup 日志插件注释）",
          f.display(),
          i + 1,
          hit
        );
      }
    }
  }
}
