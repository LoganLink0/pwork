//! 剪贴板历史（0.1.29 项 49，Windows 专属）：
//! 前端轮询驱动形态（2026-12-14 定案）——后台监听线程（消息窗/轮询两种形态）都会
//! 导致主窗挂起（事件 1002 Application Hang，dump 栈实锤），机制属 WebView2 层未明，
//! 因此改为：前端定时 invoke `clip_peek`（读系统剪贴板序号，一个 DWORD，零成本），
//! 序号变化才 invoke `clip_read_current` 深读（在 tauri 的 async 命令线程池执行，
//! 不占主线程）。主窗隐藏时浏览器节流定时器，记录随之暂停——属可接受的诚实边界。
//! 按 文件(HDROP) > 文本 > 图片 的优先级探测：文件复制时系统会同时放一份路径文本，
//! HDROP 优先才能认出「这是文件」；Excel 单元格带文本+图片双格式，文本优先存文字；
//! 截图没有文本时落到图片。图片读 RGBA 后编码 PNG 落盘数据目录 clipboard/
//! （字节驻留磁盘，不进库不进备份，前端 IndexedDB 只存元数据）。
//! 开关默认关：剪贴板会记录包括密码在内的一切复制内容，默认开启不合适
//! （微软 Win+V 系统剪贴板历史同款先例），在设置页显式开启。

use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, Ordering};

static CLIP_ENABLED: AtomicBool = AtomicBool::new(false);

pub fn clip_history_enabled() -> bool {
  CLIP_ENABLED.load(Ordering::Relaxed)
}

#[tauri::command]
pub fn set_clip_history_enabled(on: bool) {
  CLIP_ENABLED.store(on, Ordering::Relaxed);
}

#[tauri::command]
pub fn get_clip_history_enabled() -> bool {
  CLIP_ENABLED.load(Ordering::Relaxed)
}

/// 历史图片白名单：只认 clip_<纯数字>.png，且必须解析在数据目录 clipboard/ 内
/// （附件 safe_attachment_name 同思路：拦路径穿越、拦任意文件名）
#[cfg(windows)]
fn validated_clip_png(app: &tauri::AppHandle, path: &str) -> Result<std::path::PathBuf, String> {
  let name = std::path::Path::new(path)
    .file_name()
    .ok_or_else(|| "路径不合法".to_string())?
    .to_string_lossy()
    .to_string();
  let stem_ok = name
    .strip_prefix("clip_")
    .and_then(|s| s.strip_suffix(".png"))
    .map(|stem| !stem.is_empty() && stem.bytes().all(|b| b.is_ascii_digit()))
    .unwrap_or(false);
  if !stem_ok {
    return Err("文件名不合法：只认 clip_<时间戳>.png".into());
  }
  let dir = crate::db::app_data_dir(app)?.join("clipboard");
  let full = dir.join(&name);
  if full.parent() != Some(dir.as_path()) {
    return Err("路径不合法".into());
  }
  Ok(full)
}

/// 读剪贴板历史里 HDROP 文件条目中的图片文件（base64，供「存为速记」转附件）。
/// 白名单=常见图片扩展名：历史条目来自系统剪贴板的 HDROP 文件列表，路径可信，
/// 但仍按扩展名限制读取面，避免被拼路径读到任意文件。
#[tauri::command]
pub fn clip_file_read(path: String) -> Result<String, String> {
  #[cfg(windows)]
  {
    use base64::Engine as _;
    let ext = std::path::Path::new(&path)
      .extension()
      .map(|e| e.to_string_lossy().to_lowercase())
      .unwrap_or_default();
    const ALLOWED: [&str; 6] = ["png", "jpg", "jpeg", "gif", "webp", "bmp"];
    if !ALLOWED.contains(&ext.as_str()) {
      return Err("只支持读取图片文件".into());
    }
    let bytes = std::fs::read(&path).map_err(|e| format!("读取图片文件失败：{}", e))?;
    Ok(base64::engine::general_purpose::STANDARD.encode(bytes))
  }
  #[cfg(not(windows))]
  {
    let _ = path;
    Err("剪贴板历史是 Windows 专属能力".into())
  }
}

/// 读历史图片字节（base64，前端回贴与存为速记按需取）
#[tauri::command]
pub fn clip_image_read(app: tauri::AppHandle, path: String) -> Result<String, String> {
  #[cfg(windows)]
  {
    use base64::Engine as _;
    let full = validated_clip_png(&app, &path)?;
    let bytes = std::fs::read(&full).map_err(|e| format!("读取剪贴板图片失败：{}", e))?;
    Ok(base64::engine::general_purpose::STANDARD.encode(bytes))
  }
  #[cfg(not(windows))]
  {
    let _ = (app, path);
    Err("剪贴板历史是 Windows 专属能力".into())
  }
}

/// 删除历史条目时删对应图片文件（文件不存在静默成功，清理可重复调用）
#[tauri::command]
pub fn clip_image_remove(app: tauri::AppHandle, path: String) -> Result<(), String> {
  #[cfg(windows)]
  {
    let full = validated_clip_png(&app, &path)?;
    match std::fs::remove_file(&full) {
      Ok(()) => Ok(()),
      Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
      Err(e) => Err(format!("删除剪贴板图片失败：{}", e)),
    }
  }
  #[cfg(not(windows))]
  {
    let _ = (app, path);
    Err("剪贴板历史是 Windows 专属能力".into())
  }
}

/// 回贴文件：把历史条目的文件列表写回剪贴板（CF_HDROP），用户 Ctrl+V 即粘贴这批文件
#[tauri::command]
pub fn clip_files_restore(paths: Vec<String>) -> Result<(), String> {
  #[cfg(windows)]
  {
    let paths: Vec<String> = paths
      .into_iter()
      .map(|p| p.trim().to_string())
      .filter(|p| !p.is_empty())
      .collect();
    if paths.is_empty() {
      return Err("没有可回贴的文件".into());
    }
    // DROPFILES 头 20 字节（pFiles=20, fWide=1）+ 路径列表（UTF-16，逐路径 NUL 结尾 + 末尾再一个 NUL）
    let mut wide: Vec<u16> = paths
      .iter()
      .flat_map(|p| p.encode_utf16().chain(std::iter::once(0)))
      .collect();
    wide.push(0);
    unsafe { write_hdrop(&wide) }
  }
  #[cfg(not(windows))]
  {
    let _ = paths;
    Err("剪贴板历史是 Windows 专属能力".into())
  }
}

/// 回贴图片：读历史 PNG → 解码 RGBA → 插件 write_image（与截图工具粘贴等价）
#[tauri::command]
pub fn clip_image_write_back(app: tauri::AppHandle, path: String) -> Result<(), String> {
  #[cfg(windows)]
  {
    use tauri_plugin_clipboard_manager::ClipboardExt;
    let full = validated_clip_png(&app, &path)?;
    let bytes = std::fs::read(&full).map_err(|e| format!("读取剪贴板图片失败：{}", e))?;
    let img = image::load_from_memory(&bytes).map_err(|e| format!("解码剪贴板图片失败：{}", e))?;
    let rgba = img.to_rgba8();
    let (w, h) = (rgba.width(), rgba.height());
    let payload = tauri::image::Image::new_owned(rgba.into_raw(), w, h);
    app
      .clipboard()
      .write_image(&payload)
      .map_err(|e| format!("写回剪贴板失败：{}", e))
  }
  #[cfg(not(windows))]
  {
    let _ = (app, path);
    Err("剪贴板历史是 Windows 专属能力".into())
  }
}

/// 回贴文本：插件 write_text 的命令封装——统一走自定义命令（capability 最小面）
#[tauri::command]
pub fn clip_text_restore(app: tauri::AppHandle, text: String) -> Result<(), String> {
  #[cfg(windows)]
  {
    use tauri_plugin_clipboard_manager::ClipboardExt;
    app
      .clipboard()
      .write_text(text)
      .map_err(|e| format!("写回剪贴板失败：{}", e))
  }
  #[cfg(not(windows))]
  {
    let _ = (app, text);
    Err("剪贴板历史是 Windows 专属能力".into())
  }
}

/// 隐藏剪贴板历史浮层（前端 Esc/点空白/回贴完成的关闭路径）：overlay 由前端关，
/// 这里保留命令形态供前端统一调用（与 palette_hide 同款职责）
#[tauri::command]
pub fn clip_history_hide(app: tauri::AppHandle) -> Result<(), String> {
  use tauri::Emitter;
  app.emit("clip-close", ()).map_err(|e| format!("{}", e))
}

/// 读系统剪贴板序号（零成本：一个 DWORD）。前端据此判断剪贴板是否变化，
/// 变化了才调用深读命令——序号检测留在前端轮询里，避免常驻线程。
#[tauri::command]
pub fn clip_peek() -> u32 {
  #[cfg(windows)]
  {
    use windows::Win32::System::DataExchange::GetClipboardSequenceNumber;
    unsafe { GetClipboardSequenceNumber() }
  }
  #[cfg(not(windows))]
  {
    0
  }
}

/// 深读当前剪贴板（async 命令：跑在 tauri 线程池，不占主线程）。
/// 返回与 clipboard-changed 同构的 payload（kind/text/files/path/width/height/bytes），
/// 无可记录内容返回 null；剪贴板被其他程序锁定返回 Busy 错误（前端下一轮重试）。
#[tauri::command]
pub async fn clip_read_current(app: tauri::AppHandle) -> Result<Option<Value>, String> {
  #[cfg(windows)]
  {
    match tauri::async_runtime::spawn_blocking(move || read_current_blocking(&app)).await {
      Ok(Ok(Some(payload))) => Ok(Some(payload)),
      Ok(Ok(None)) => Ok(None),
      Ok(Err(ClipProbeError::Busy)) => Err("剪贴板被其他程序占用".into()),
      Ok(Err(ClipProbeError::Failed(e))) => Err(e),
      Err(e) => Err(format!("深读任务失败：{}", e)),
    }
  }
  #[cfg(not(windows))]
  {
    let _ = app;
    Err("剪贴板历史是 Windows 专属能力".into())
  }
}

/// 深读图片落盘的统一入口（回贴/入库共用会另有包装）
#[cfg(windows)]
fn read_current_blocking(app: &tauri::AppHandle) -> Result<Option<Value>, ClipProbeError> {
  use windows::Win32::System::DataExchange::{
    CloseClipboard, IsClipboardFormatAvailable, OpenClipboard,
  };
  unsafe {
    // 剪贴板是全系统单锁，前台应用写入瞬间会 Open 失败——重试 5 次 ×10ms；
    // 仍失败视为 Busy（调用方下一轮重试，内容不丢）
    let mut opened = false;
    for _ in 0..5 {
      if OpenClipboard(None).is_ok() {
        opened = true;
        break;
      }
      std::thread::sleep(std::time::Duration::from_millis(10));
    }
    if !opened {
      return Err(ClipProbeError::Busy);
    }
    let has_hdrop = IsClipboardFormatAvailable(clipboard_format::CF_HDROP).is_ok();
    let has_text = IsClipboardFormatAvailable(clipboard_format::CF_UNICODETEXT).is_ok();
    let has_image = IsClipboardFormatAvailable(clipboard_format::CF_DIB).is_ok()
      || IsClipboardFormatAvailable(clipboard_format::CF_DIBV5).is_ok()
      || IsClipboardFormatAvailable(clipboard_format::CF_BITMAP).is_ok();
    let _ = CloseClipboard();

    if has_hdrop {
      if let Some(files) = read_clip_files() {
        return Ok(Some(json!({ "kind": "files", "files": files })));
      }
      return Ok(None);
    }
    if has_text {
      if let Some(text) = read_clip_text() {
        return Ok(Some(json!({ "kind": "text", "text": text })));
      }
      return Ok(None);
    }
    if has_image {
      if let Some(img) = read_clip_image(app) {
        return Ok(Some(json!({ "kind": "image", "path": img.path, "width": img.width, "height": img.height, "bytes": img.bytes })));
      }
    }
    Ok(None)
  }
}

/// 探测/深读的可区分失败（Busy=锁定需重试，Failed=真失败）
#[cfg(windows)]
enum ClipProbeError {
  Busy,
  Failed(String),
}

impl From<String> for ClipProbeError {
  fn from(e: String) -> Self {
    ClipProbeError::Failed(e)
  }
}

#[cfg(windows)]
fn read_clip_files() -> Option<Vec<String>> {
  use windows::Win32::System::DataExchange::{CloseClipboard, GetClipboardData, OpenClipboard};
  use windows::Win32::UI::Shell::DragQueryFileW;
  unsafe {
    if OpenClipboard(None).is_err() {
      return None;
    }
    if let Ok(h) = GetClipboardData(clipboard_format::CF_HDROP) {
      // GetClipboardData 给 HANDLE，DragQueryFileW 收 HDROP（同指针）
      let hdrop = windows::Win32::UI::Shell::HDROP(h.0);
      let count = DragQueryFileW(hdrop, u32::MAX, None);
      let mut files = Vec::with_capacity(count as usize);
      for i in 0..count {
        let len = DragQueryFileW(hdrop, i, None) as usize;
        if len == 0 {
          continue;
        }
        let mut buf = vec![0u16; len + 1];
        let written = DragQueryFileW(hdrop, i, Some(&mut buf)) as usize;
        files.push(String::from_utf16_lossy(&buf[..written]));
      }
      let _ = CloseClipboard();
      if files.is_empty() {
        return None;
      }
      return Some(files);
    }
    let _ = CloseClipboard();
    None
  }
}

#[cfg(windows)]
fn read_clip_text() -> Option<String> {
  use windows::Win32::Foundation::HGLOBAL;
  use windows::Win32::System::DataExchange::{CloseClipboard, GetClipboardData, OpenClipboard};
  use windows::Win32::System::Memory::{GlobalLock, GlobalSize, GlobalUnlock};
  unsafe {
    if OpenClipboard(None).is_err() {
      return None;
    }
    let result = GetClipboardData(clipboard_format::CF_UNICODETEXT).ok().map(|h| {
      let g = HGLOBAL(h.0);
      let size_bytes = GlobalSize(g);
      let ptr = GlobalLock(g);
      if ptr.is_null() {
        return String::new();
      }
      let u16_len = size_bytes / 2;
      let slice = std::slice::from_raw_parts(ptr as *const u16, u16_len);
      let mut s = String::from_utf16_lossy(slice);
      // 尾部 NUL 去除（剪贴板文本以双 NUL 结尾是惯例）
      while s.ends_with('\0') {
        s.pop();
      }
      GlobalUnlock(g).ok();
      s
    });
    let _ = CloseClipboard();
    let text = result.unwrap_or_default();
    if text.is_empty() {
      return None;
    }
    // 历史文本上限 10 万字符：剪贴板历史是「找回刚才复制的内容」，整本书量级的
    // 内容没有历史价值还拖慢列表（速记的 5 万截断是另一条链路，口径独立）
    const MAX_TEXT_CHARS: usize = 100_000;
    if text.chars().count() > MAX_TEXT_CHARS {
      let truncated: String = text.chars().take(MAX_TEXT_CHARS).collect();
      return Some(format!("{}…（超过 10 万字，已截断）", truncated));
    }
    Some(text)
  }
}

#[cfg(windows)]
struct CapturedImage {
  path: String,
  width: u32,
  height: u32,
  bytes: usize,
}

#[cfg(windows)]
fn read_clip_image(app: &tauri::AppHandle) -> Option<CapturedImage> {
  use tauri_plugin_clipboard_manager::ClipboardExt;
  // 插件内部自行开关剪贴板；读失败（独占锁竞争/格式不支持）按「没有图片」处理
  let img = app.clipboard().read_image().ok()?;
  let width = img.width();
  let height = img.height();
  if width == 0 || height == 0 {
    return None;
  }
  let rgba = image::RgbaImage::from_raw(width, height, img.rgba().to_vec())?;
  let mut png: Vec<u8> = Vec::new();
  image::DynamicImage::ImageRgba8(rgba)
    .write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png)
    .ok()?;
  let bytes = png.len();
  let dir = crate::db::app_data_dir(app).ok()?.join("clipboard");
  let _ = std::fs::create_dir_all(&dir);
  let stamp = chrono::Utc::now().timestamp_millis();
  let path = format!("clip_{}.png", stamp);
  std::fs::write(dir.join(&path), &png).ok()?;
  Some(CapturedImage { path, width, height, bytes })
}

/// 文件回贴：EmptyClipboard + SetClipboardData(CF_HDROP)——写成功后系统接管内存块
#[cfg(windows)]
unsafe fn write_hdrop(wide: &[u16]) -> Result<(), String> {
  use windows::Win32::Foundation::{GlobalFree, HANDLE, HGLOBAL};
  use windows::Win32::System::DataExchange::{
    CloseClipboard, EmptyClipboard, OpenClipboard, SetClipboardData,
  };
  use windows::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE};
  use windows::Win32::UI::Shell::DROPFILES;
  unsafe {
    let total = std::mem::size_of::<DROPFILES>() + wide.len() * 2;
    let h: HGLOBAL = GlobalAlloc(GMEM_MOVEABLE, total).map_err(|_| "分配剪贴板内存失败")?;
    let ptr = GlobalLock(h);
    if ptr.is_null() {
      let _ = GlobalFree(Some(h));
      return Err("锁定剪贴板内存失败".into());
    }
    let header = ptr as *mut DROPFILES;
    std::ptr::write(
      header,
      DROPFILES {
        pFiles: std::mem::size_of::<DROPFILES>() as u32,
        pt: windows::Win32::Foundation::POINT::default(),
        fNC: windows::core::BOOL::default(),
        fWide: windows::core::BOOL::from(true),
      },
    );
    std::ptr::copy_nonoverlapping(wide.as_ptr(), ptr.add(std::mem::size_of::<DROPFILES>()) as *mut u16, wide.len());
    let _ = GlobalUnlock(h);
    let mut opened = false;
    for _ in 0..5 {
      if OpenClipboard(None).is_ok() {
        opened = true;
        break;
      }
      std::thread::sleep(std::time::Duration::from_millis(10));
    }
    if !opened {
      let _ = GlobalFree(Some(h));
      return Err("打开剪贴板失败——被其他程序占用".into());
    }
    let _ = EmptyClipboard();
    let ok = SetClipboardData(clipboard_format::CF_HDROP, Some(HANDLE(h.0)));
    let _ = CloseClipboard();
    if ok.is_err() {
      let _ = GlobalFree(Some(h));
      return Err("写入剪贴板失败".into());
    }
    Ok(())
  }
}

/// CF_ 常量集中处：clipboard format 是 u32 标识，集中一处便于对齐
#[cfg(windows)]
mod clipboard_format {
  pub const CF_BITMAP: u32 = 2;
  pub const CF_DIB: u32 = 8;
  pub const CF_HDROP: u32 = 15;
  pub const CF_UNICODETEXT: u32 = 13;
  pub const CF_DIBV5: u32 = 17;
}
