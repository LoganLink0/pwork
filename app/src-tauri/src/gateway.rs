//! PWORK 内嵌网关（app/tools/gateway.mjs 的 Rust 版，2026-10 桌面版内嵌）。
//!
//! 架构：前端(WebView) → 本地网关(127.0.0.1) → 上游 LLM API。
//! Key 的读取顺序（先到先得）：
//!   ① %APPDATA%/<identifier>/gateway.env（桌面版正式位置，用户手放）
//!   ② ./.env.local、./.env（开发时沿用 app 目录的既有文件）
//! 安全边界与 Node 版一致：仅绑定 127.0.0.1；CORS 只放行 localhost/127.0.0.1；
//! 日志与响应永不回显 Key；/health 只返回布尔状态。
//! 记账：JSONL 落 %APPDATA%/<identifier>/gateway-usage.log，滚动上限 2MB（保最近 5000 条）。

use std::fs;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::thread;

use serde_json::{json, Value};
use tauri::Emitter;
use tiny_http::{Header, Method, Response, Server};

#[derive(Clone)]
pub struct GatewayConfig {
    pub port: u16,
    pub chat_url: String,
    pub chat_key: String,
    pub chat_model: String,
    /// 按用途配模型（与 Node 版一致）：重活/轻活两组，映射表固定、组键未设则回落 chat_model
    pub heavy_model: String,
    pub light_model: String,
    pub search_url: String,
    pub search_model: String,
    pub search_key: String,
    /// 外部接入令牌（2.1 批）：其他项目/外部 AI 客户端经 /api/v1/library/* 写速记与待办时
    /// 必须携带（Authorization: Bearer 或 X-PWORK-Token）。缺失时启动自动生成并写回 gateway.env
    pub library_token: String,
    pub usage_log: PathBuf,
}

/// 运行中网关的共享配置：save_gateway_key 命令写入后热更新（无需重启应用），请求线程每次取快照
pub type SharedConfig = std::sync::Arc<Mutex<GatewayConfig>>;

/// 解析 .env 形式的文件（KEY=VALUE，支持行注释与成对引号）
fn parse_env_file(path: &PathBuf, out: &mut Vec<(String, String)>) {
    if let Ok(text) = fs::read_to_string(path) {
        for line in text.lines() {
            let line = line.trim();
            if line.is_empty() || line.starts_with('#') {
                continue;
            }
            if let Some((k, v)) = line.split_once('=') {
                let k = k.trim().to_string();
                let mut v = v.trim().to_string();
                if v.len() >= 2
                    && ((v.starts_with('"') && v.ends_with('"')) || (v.starts_with('\'') && v.ends_with('\'')))
                {
                    v = v[1..v.len() - 1].to_string();
                }
                out.push((k, v));
            }
        }
    }
}

fn var_from(list: &[(String, String)], key: &str) -> Option<String> {
    list.iter().find(|(k, _)| k == key).map(|(_, v)| v.clone())
}

impl GatewayConfig {
    pub fn load(data_dir: &PathBuf) -> Self {
        // 读取顺序：AppData/gateway.env → 环境变量。
        // 开发构建额外允许 app 目录的 .env.local/.env（沿用开发流程）；发行构建不再读
        // 工作目录——从下载目录等位置启动时，工作目录下预置的 .env 可劫持上游地址（安全审计 F10）
        let mut vars: Vec<(String, String)> = Vec::new();
        parse_env_file(&data_dir.join("gateway.env"), &mut vars);
        // Key 兜底（复盘 3.64）：gateway.env 缺失/无 Key 时回落同目录轮换副本 gateway.env.autobak
        if var_from(&vars, "PWORK_LLM_API_KEY").map(|v| v.is_empty()).unwrap_or(true) {
            parse_env_file(&data_dir.join("gateway.env.autobak"), &mut vars);
        }
        if cfg!(debug_assertions) {
            parse_env_file(&PathBuf::from(".env.local"), &mut vars);
            parse_env_file(&PathBuf::from(".env"), &mut vars);
        }
        for (k, v) in std::env::vars() {
            vars.push((k, v));
        }

        let port = var_from(&vars, "PWORK_GATEWAY_PORT")
            .and_then(|p| p.parse().ok())
            .unwrap_or(8788);
        let chat_url = var_from(&vars, "PWORK_LLM_BASE_URL")
            .unwrap_or_else(|| "https://api.deepseek.com".to_string());
        let chat_key = var_from(&vars, "PWORK_LLM_API_KEY").unwrap_or_default();
        // 模型固定（与 Node 版一致）：设了就以网关为准替换请求体里的 model
        let chat_model = var_from(&vars, "PWORK_LLM_MODEL").unwrap_or_default();
        // 联网搜索（与 Node 版一致）：默认跟随 LLM 上游——DeepSeek 用自研 Search API，智谱用 tools 端点
        let search_url_default = if chat_url.contains("bigmodel") {
            "https://open.bigmodel.cn/api/paas/v4/tools".to_string()
        } else {
            "https://api.deepseek.com/v1/tools/search".to_string()
        };
        let search_url = var_from(&vars, "PWORK_SEARCH_BASE_URL").unwrap_or(search_url_default);
        let search_model =
            var_from(&vars, "PWORK_SEARCH_MODEL").unwrap_or_else(|| "web-search-pro".to_string());
        let search_key = var_from(&vars, "PWORK_SEARCH_API_KEY")
            .or_else(|| if chat_key.is_empty() { None } else { Some(chat_key.clone()) })
            .unwrap_or_default();
        let usage_log = data_dir.join("gateway-usage.log");
        let heavy_model = var_from(&vars, "PWORK_LLM_MODEL_HEAVY").unwrap_or_default();
        let light_model = var_from(&vars, "PWORK_LLM_MODEL_LIGHT").unwrap_or_default();
        let library_token = var_from(&vars, "PWORK_LIBRARY_TOKEN").unwrap_or_default();
        Self { port, chat_url, chat_key, chat_model, heavy_model, light_model, search_url, search_model, search_key, library_token, usage_log }
    }
}

/** 外部接入令牌生成：RandomState 每实例随机种子 + 时间/线程/进程熵，拼 32 位十六进制。
 *  本机回环用的接入令牌，不承担跨网加密职责（网关只听 127.0.0.1）。 */
fn generate_library_token() -> String {
    use std::hash::{BuildHasher, Hash, Hasher};
    let mut h1 = std::collections::hash_map::RandomState::new().build_hasher();
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0)
        .hash(&mut h1);
    std::thread::current().id().hash(&mut h1);
    let a = h1.finish();
    let mut h2 = std::collections::hash_map::RandomState::new().build_hasher();
    a.hash(&mut h2);
    std::process::id().hash(&mut h2);
    format!("{a:016x}{:016x}", h2.finish())
}

/** gateway.env 单键插入/替换：保留其余行（与 lib.rs save_gateway_key 的合并语义一致） */
fn upsert_env_file(path: &PathBuf, key: &str, value: &str) {
    let prefix = format!("{key}=");
    let mut lines: Vec<String> = fs::read_to_string(path)
        .unwrap_or_default()
        .lines()
        .map(|l| l.trim_end().to_string())
        .filter(|l| !l.starts_with(&prefix))
        .collect();
    lines.push(format!("{key}={value}"));
    let _ = fs::write(path, lines.join("\n") + "\n");
}

/// 场景 → 轻重分组（与 Node 版 PURPOSE_GROUP 一致）：重活要推理与长输出，轻活短平快
fn purpose_group(purpose: &str) -> Option<&'static str> {
    match purpose {
        "review-coach" | "research-ask" | "research-framework" | "article-analysis" | "ppt-outline" | "article-draft" | "library-ask" => Some("heavy"),
        "interest-profile" | "report-summary" | "review-reframe" | "research-web" | "item-aisummary" => Some("light"),
        _ => None,
    }
}

/// 请求该用哪个模型：分组命中且组键已设 → 组模型；否则全局默认
fn model_for<'a>(cfg: &'a GatewayConfig, purpose: Option<&str>) -> &'a str {
    match purpose.and_then(purpose_group) {
        Some("heavy") if !cfg.heavy_model.is_empty() => &cfg.heavy_model,
        Some("light") if !cfg.light_model.is_empty() => &cfg.light_model,
        _ => &cfg.chat_model,
    }
}

/* --------------------- 外部库写入（2.1 批）：校验器 + 限速 ---------------------
 * 只增白名单（速记追加 / 待办创建），字段白名单逐一清洗——多余字段丢弃、类型不符拒绝。
 * 令牌校验与写入频率限制在路由层；写库由前端 library-write 监听器走既有 normalize/store 完成。 */

#[derive(Debug, PartialEq)]
pub struct LibraryNoteInput {
    pub title: String,
    pub body: String,
    pub tags: Vec<String>,
}

pub fn validate_note_payload(v: &Value) -> Result<LibraryNoteInput, String> {
    let body = v.get("body").and_then(|x| x.as_str()).unwrap_or("").trim().to_string();
    if body.is_empty() {
        return Err("body 不能为空（外部写入的速记至少要有正文）".into());
    }
    if body.chars().count() > 20_000 {
        return Err("body 超过 2 万字符上限".into());
    }
    let mut title = v.get("title").and_then(|x| x.as_str()).unwrap_or("").trim().to_string();
    if title.is_empty() {
        title = body.lines().next().unwrap_or("外部速记").trim().chars().take(24).collect();
    }
    if title.chars().count() > 60 {
        title = title.chars().take(60).collect();
    }
    let mut tags: Vec<String> = Vec::new();
    if let Some(arr) = v.get("tags").and_then(|x| x.as_array()) {
        for t in arr {
            let s = t.as_str().unwrap_or("").trim().trim_start_matches('#').trim().to_string();
            if s.is_empty() || s.chars().count() > 16 {
                continue;
            }
            if tags.len() >= 10 {
                break;
            }
            if !tags.contains(&s) {
                tags.push(s);
            }
        }
    }
    Ok(LibraryNoteInput { title, body, tags })
}

#[derive(Debug, PartialEq)]
pub struct LibraryTaskInput {
    pub title: String,
    pub due: Option<String>,
    pub recurrence_days: Option<u8>,
}

/** due 形状校验：YYYY-MM-DD，月 1–12、日 1–31（深度合法性由前端 normalize 与展示层兜底） */
fn due_shape_ok(s: &str) -> bool {
    let b = s.as_bytes();
    if b.len() != 10 || b[4] != b'-' || b[7] != b'-' {
        return false;
    }
    let digits = |p: &[u8]| -> Option<u32> {
        if !p.iter().all(|c| c.is_ascii_digit()) {
            return None;
        }
        Some(p.iter().fold(0u32, |acc, c| acc * 10 + (c - b'0') as u32))
    };
    let (y, m, d) = (digits(&b[0..4]), digits(&b[5..7]), digits(&b[8..10]));
    match (y, m, d) {
        (Some(_), Some(m), Some(d)) => (1..=12).contains(&m) && (1..=31).contains(&d),
        _ => false,
    }
}

pub fn validate_task_payload(v: &Value) -> Result<LibraryTaskInput, String> {
    let title = v.get("title").and_then(|x| x.as_str()).unwrap_or("").trim().to_string();
    if title.is_empty() {
        return Err("title 不能为空".into());
    }
    if title.chars().count() > 120 {
        return Err("title 超过 120 字上限".into());
    }
    let due = match v.get("due").and_then(|x| x.as_str()) {
        None | Some("") => None,
        Some(s) => {
            if !due_shape_ok(s) {
                return Err(format!("due 必须是 YYYY-MM-DD 格式（收到 {s}）"));
            }
            Some(s.to_string())
        }
    };
    let recurrence_days = match v.get("recurrenceDays") {
        None | Some(Value::Null) => None,
        Some(x) => match x.as_u64() {
            Some(n) if n == 1 || n == 7 || n == 14 || n == 30 || n == 90 => Some(n as u8),
            _ => return Err("recurrenceDays 只接受 1 / 7 / 14 / 30 / 90".into()),
        },
    };
    Ok(LibraryTaskInput { title, due, recurrence_days })
}

#[derive(Debug, PartialEq)]
pub struct LibraryItemInput {
    pub url: String,
    pub title: String,
    pub author: String,
    pub description: String,
    pub content: String,
}

/// 条目剪藏校验（0.1.29 项⑤）：url 必填且只收 http/https；title 缺省取 url；
/// 其余字段可选，超限直接报错（字段白名单之外的键丢弃）
pub fn validate_item_payload(v: &Value) -> Result<LibraryItemInput, String> {
    let url = v.get("url").and_then(|x| x.as_str()).unwrap_or("").trim().to_string();
    if url.is_empty() {
        return Err("url 不能为空（剪藏的是哪个网页？）".into());
    }
    let parsed = url::Url::parse(&url).map_err(|_| format!("url 格式无效（收到 {url}）"))?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return Err(format!("url 只接受 http/https（收到 {}）", parsed.scheme()));
    }
    if url.chars().count() > 2048 {
        return Err("url 超过 2048 字符上限".into());
    }
    let mut title = v.get("title").and_then(|x| x.as_str()).unwrap_or("").trim().to_string();
    if title.is_empty() {
        title = parsed
            .host_str()
            .map(|h| h.to_string())
            .unwrap_or_else(|| "剪藏链接".to_string());
    }
    if title.chars().count() > 120 {
        title = title.chars().take(120).collect();
    }
    let clean = |key: &str, cap: usize| -> Result<String, String> {
        let s = v.get(key).and_then(|x| x.as_str()).unwrap_or("").trim().to_string();
        if s.chars().count() > cap {
            return Err(format!("{key} 超过 {cap} 字符上限"));
        }
        Ok(s)
    };
    let author = clean("author", 60)?;
    let description = clean("description", 2000)?;
    let content = clean("content", 20_000)?;
    Ok(LibraryItemInput { url, title, author, description, content })
}

/** 写入限速（每分钟全端点合计上限）：网关循环单线程，用一个 (分钟窗口, 计数) 元组即可 */
fn rate_ok(state: &mut (u64, u32), now_minute: u64, cap: u32) -> bool {
    if now_minute != state.0 {
        *state = (now_minute, 0);
    }
    if state.1 >= cap {
        return false;
    }
    state.1 += 1;
    true
}

/// 归一上游地址：允许填基础地址、带 /v1、或完整端点（与 Node 版一致）
fn normalize_upstream(base: &str) -> String {
    let u = base.trim().trim_end_matches('/').to_string();
    if u.ends_with("/chat/completions") {        return u;
    }
    if regex_free_ends_with_version(&u) {
        return format!("{u}/chat/completions");
    }
    format!("{u}/v1/chat/completions")
}

/// 避免 regex 依赖：判断是否以 /v1 /v2 … /v1beta 这类版本段结尾
fn regex_free_ends_with_version(u: &str) -> bool {
    let Some(idx) = u.rfind('/') else { return false };
    let seg = &u[idx + 1..];
    if seg.len() < 2 || !seg.starts_with('v') {
        return false;
    }
    seg[1..].chars().all(|c| c.is_ascii_alphanumeric())
}

/// D1 直连代理入参校验：账户 ID = 32 位十六进制；数据库 ID = 标准 UUID（8-4-4-4-12）
fn valid_account_id(s: &str) -> bool {
    s.len() == 32 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

fn valid_database_id(s: &str) -> bool {
    s.len() == 36
        && s.bytes().enumerate().all(|(i, b)| match i {
            8 | 13 | 18 | 23 => b == b'-',
            _ => b.is_ascii_hexdigit(),
        })
}

/// 拆出 host 与端口段（支持 [::1]:port 形态）
fn split_host_port(s: &str) -> Option<(String, String)> {
    if let Some(rest) = s.strip_prefix('[') {
        let end = rest.find(']')?;
        return Some((format!("[{}]", &rest[..end]), rest[end + 1..].strip_prefix(':').unwrap_or("").to_string()));
    }
    match s.rsplit_once(':') {
        Some((h, p)) => Some((h.to_string(), p.to_string())),
        None => Some((s.to_string(), String::new())),
    }
}

/// 浏览器来源白名单：本机开发源 + 桌面 WebView 源（tauri.localhost，Windows 打包版的页面源）。
/// 精确匹配 host，杜绝前缀拼接绕过（如 localhost.evil.com）
fn origin_allowed(origin: &str) -> bool {
    let Some(rest) = origin.trim().strip_prefix("http://").or_else(|| origin.trim().strip_prefix("https://")) else {
        return false;
    };
    let Some((host, port)) = split_host_port(rest) else { return false };
    let host_ok = matches!(host.to_lowercase().as_str(), "localhost" | "127.0.0.1" | "tauri.localhost" | "[::1]");
    let port_ok = port.is_empty() || port.chars().all(|c| c.is_ascii_digit());
    host_ok && port_ok
}

/// Host 校验（防 DNS rebinding）：网关的标准地址只有本机回环三种形态
fn host_allowed(host: &str, port: u16) -> bool {
    let Some((hostname, port_str)) = split_host_port(host.trim().to_lowercase().as_str()) else {
        return false;
    };
    let host_ok = matches!(hostname.as_str(), "localhost" | "127.0.0.1" | "[::1]");
    let port_ok = port_str.is_empty() || port_str == port.to_string();
    host_ok && port_ok
}

/// RSS 代理的 URL 守卫：只放行 http/https，且解析出的地址不落在内网/回环/保留段。
/// 域名先做 DNS 解析再校验全部地址（防解析到内网 IP 的 rebinding）；解析失败按拒绝处理。
pub(crate) fn guard_public_http_url(target: &str) -> Result<String, String> {
    use std::net::ToSocketAddrs;
    let u = url::Url::parse(target).map_err(|_| "链接格式无效".to_string())?;
    if u.scheme() != "http" && u.scheme() != "https" {
        return Err("只支持 http/https".to_string());
    }
    let host = u.host_str().ok_or("链接缺少主机名")?.to_string();
    let port = u.port_or_known_default().ok_or("链接端口无效")?;
    let addrs = (host.as_str(), port)
        .to_socket_addrs()
        .map_err(|_| "主机名解析失败".to_string())?
        .collect::<Vec<_>>();
    if addrs.is_empty() {
        return Err("主机名解析失败".to_string());
    }
    for a in &addrs {
        let blocked = match a.ip() {
            std::net::IpAddr::V4(v) => {
                v.is_private() || v.is_loopback() || v.is_link_local() || v.is_unspecified() || v.is_broadcast()
            }
            std::net::IpAddr::V6(v) => v.is_loopback() || v.is_unique_local() || v.is_unspecified(),
        };
        if blocked {
            return Err("内网或保留地址不允许".to_string());
        }
    }
    Ok(u.to_string())
}

fn cors_headers(origin: &str) -> Vec<Header> {
    let mut hs = Vec::new();
    if origin_allowed(origin) && !origin.is_empty() {
        if let (Ok(a), Ok(b), Ok(c)) = (
            Header::from_bytes("Access-Control-Allow-Origin", origin),
            Header::from_bytes("Access-Control-Allow-Headers", "Content-Type, Authorization"),
            Header::from_bytes("Access-Control-Allow-Methods", "GET, POST, OPTIONS"),
        ) {
            hs.extend([a, b, c]);
        }
    }
    hs
}

/// 库写入路由的 CORS（0.1.29 项⑤书签脚本）：任意来源预检放行+响应可读——
/// 书签脚本在第三方网页上执行（Origin 非白名单），必须放行它带令牌头的跨站 POST；
/// 响应体只有 {ok:true} 或错误文案，无敏感数据，可读无风险；写权限由令牌+限速把守
fn library_cors_headers() -> Vec<Header> {
    let hs = [
        ("Access-Control-Allow-Origin", "*"),
        ("Access-Control-Allow-Headers", "Content-Type, Authorization, X-PWORK-Token"),
        ("Access-Control-Allow-Methods", "POST, OPTIONS"),
    ];
    hs.iter()
        .filter_map(|(k, v)| Header::from_bytes(*k, *v).ok())
        .collect()
}

fn usage_summary(cfg: &GatewayConfig) -> Value {
    let empty = json!({ "calls": 0, "tokens": 0, "byModel": {}, "byPurpose": {}, "since": null, "until": null });
    let Ok(text) = fs::read_to_string(&cfg.usage_log) else {
        return empty;
    };
    let cutoff = chrono::Utc::now() - chrono::Duration::days(30);
    let mut calls = 0u64;
    let mut tokens = 0u64;
    let mut by_model: std::collections::BTreeMap<String, u64> = std::collections::BTreeMap::new();
    let mut by_purpose: std::collections::BTreeMap<String, u64> = std::collections::BTreeMap::new();
    let mut since: Option<String> = None;
    let mut until: Option<String> = None;
    for line in text.lines().filter(|l| !l.is_empty()) {
        let Ok(row) = serde_json::from_str::<Value>(line) else { continue };
        let t = row.get("t").and_then(|v| v.as_str()).unwrap_or("");
        let Ok(ts) = chrono::DateTime::parse_from_rfc3339(t) else { continue };
        if ts.with_timezone(&chrono::Utc) < cutoff {
            continue;
        }
        calls += 1;
        let tok = row.get("tokens").and_then(|v| v.as_u64()).unwrap_or(0);
        tokens += tok;
        let model = row.get("model").and_then(|v| v.as_str()).unwrap_or("unknown");
        *by_model.entry(model.to_string()).or_insert(0) += tok;
        let purpose = row.get("purpose").and_then(|v| v.as_str()).filter(|s| !s.is_empty()).unwrap_or("未标记");
        *by_purpose.entry(purpose.to_string()).or_insert(0) += tok;
        if since.is_none() {
            since = Some(t.to_string());
        }
        until = Some(t.to_string());
    }
    json!({ "calls": calls, "tokens": tokens, "byModel": by_model, "byPurpose": by_purpose, "since": since, "until": until })
}

fn log_usage(cfg: &GatewayConfig, req_body: &str, resp_text: &str, lock: &Mutex<()>, purpose: Option<&str>) {
    let _g = lock.lock().unwrap();
    let Ok(req) = serde_json::from_str::<Value>(req_body) else { return };
    let Ok(resp) = serde_json::from_str::<Value>(resp_text) else { return };
    let Some(usage) = resp.get("usage") else { return };
    let model = req.get("model").and_then(|v| v.as_str()).unwrap_or("unknown");
    let line = json!({
        "t": chrono::Utc::now().to_rfc3339(),
        "model": model,
        "purpose": purpose.unwrap_or(""),
        "tokens": usage.get("total_tokens").and_then(|v| v.as_u64()).unwrap_or(0),
        "prompt": usage.get("prompt_tokens").and_then(|v| v.as_u64()).unwrap_or(0),
        "completion": usage.get("completion_tokens").and_then(|v| v.as_u64()).unwrap_or(0),
    });
    if let Some(parent) = cfg.usage_log.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let _ = fs::OpenOptions::new().create(true).append(true).open(&cfg.usage_log)
        .and_then(|mut f| writeln!(f, "{line}"));
    // 滚动：超 2MB 保留最近 5000 行
    if let Ok(meta) = fs::metadata(&cfg.usage_log) {
        if meta.len() > 2_000_000 {
            if let Ok(text) = fs::read_to_string(&cfg.usage_log) {
                let lines: Vec<&str> = text.lines().filter(|l| !l.is_empty()).collect();
                let keep: Vec<&str> = if lines.len() > 5000 { lines[lines.len() - 5000..].to_vec() } else { lines };
                let _ = fs::write(&cfg.usage_log, keep.iter().map(|l| format!("{l}\n")).collect::<String>());
            }
        }
    }
}

/// 启动内嵌网关（独立线程，随应用退出而终止）。端口被占（比如开发时 Node 版在跑）时静默让位，
/// 并向前端发 gateway-conflict 事件——占用者也可能是在冒名（安全审计 F12），用户应能察觉。
/// 返回共享配置句柄：save_gateway_key 写入 gateway.env 后热更新，无需重启应用。
pub fn start(data_dir: PathBuf, app: tauri::AppHandle) -> SharedConfig {
    let shared: SharedConfig = Mutex::new(GatewayConfig::load(&data_dir)).into();
    let state = shared.clone();
    thread::spawn(move || {
        // 外部接入令牌缺失即自动生成并写回 gateway.env（同目录同权限；合并写不覆盖其他键）
        {
            let mut cfg = state.lock().unwrap();
            if cfg.library_token.is_empty() {
                let token = generate_library_token();
                upsert_env_file(&data_dir.join("gateway.env"), "PWORK_LIBRARY_TOKEN", &token);
                cfg.library_token = token;
                log::info!("[PWORK 网关] 外部接入令牌已生成并写入 gateway.env（设置 → 外部接入 可复制）");
            }
        }
        let port = state.lock().unwrap().port;
        let addr = format!("127.0.0.1:{port}");
        let Ok(server) = Server::http(&addr) else {
            // 让位前探测占用者身份：同仓库开发版 Node 网关的 /health 带 dev:true（随 npm run dev 启动，
            // 属可信同源），只留日志不弹安全告警；其余占用者（陌生进程=可能在冒名截获对话）照旧报警
            let dev_gateway = ureq::get(&format!("http://127.0.0.1:{port}/health"))
                .timeout(std::time::Duration::from_secs(2))
                .call()
                .ok()
                .and_then(|r| r.into_json::<Value>().ok())
                .and_then(|v| v.get("dev").and_then(|d| d.as_bool()))
                .unwrap_or(false);
            if dev_gateway {
                log::info!("[PWORK 网关] 端口 {port} 由开发版 Node 网关（npm run dev 随启）提供服务，内嵌网关不启动");
                return;
            }
            log::info!("[PWORK 网关] 端口 {port} 已被占用（占用者身份不明），内嵌网关不启动");
            let _ = app.emit("gateway-conflict", ());
            return;
        };
        {
            let cfg = state.lock().unwrap();
            log::info!(
                "[PWORK 网关] http://127.0.0.1:{} ｜ 上游：{} ｜ Key：{}",
                cfg.port,
                normalize_upstream(&cfg.chat_url),
                if cfg.chat_key.is_empty() { "未配置（/health 可用，对话返回 503）" } else { "已配置" }
            );
        }
        let usage_lock = Arc::new(Mutex::new(()));
        // 外部库写入限速状态（每分钟窗口，全 /api/v1/library 端点合计）——并发化后跨线程共享
        let library_rate = Arc::new(Mutex::new((0u64, 0u32)));
        // 每请求一线程（性能批 P0-3）：此前单线程顺序处理，注释自认「阻塞同线程的
        // /health /rss /search 全部端点」——前端抓取的并发 5 在第一通路就被串行化抵消。
        // tiny_http Request 为 Send，per-request spawn 是其标准用法
        for req in server.incoming_requests() {
            let state2 = state.clone();
            let usage2 = usage_lock.clone();
            let rate2 = library_rate.clone();
            let app2 = app.clone();
            thread::spawn(move || {
                handle_request(req, state2, &usage2, &rate2, app2);
            });
        }
    });
    shared
    }

    /// 处理单个网关请求（自原主循环体原样提取；并发化后每请求一线程执行）。
    /// 语义保持：准入三道闸 → 路由 → 端点处理；usage_lock/library_rate 经 Arc 跨线程共享，
    /// 限速窗口语义不变（30 次/分钟全局合计）。
    fn handle_request(
        mut req: tiny_http::Request,
        state: SharedConfig,
        usage_lock: &Mutex<()>,
        library_rate: &Mutex<(u64, u32)>,
        app: tauri::AppHandle,
    ) {
            // 每个请求取配置快照：save_gateway_key 的热更新立即对后续请求生效
            let cfg = state.lock().unwrap().clone();
            let method = req.method().clone();
            let url = req.url().to_string();
            let origin = req
                .headers()
                .iter()
                .find(|h| h.field.equiv("Origin"))
                .map(|h| h.value.as_str().to_string())
                .unwrap_or_default();
            let path = url.split('?').next().unwrap_or("").to_string();

            // 准入闸（安全审计 2026-10-26 + 0.1.29 项⑤书签脚本放行）：Host 必须是本机回环
            // 标准地址（防 DNS rebinding）；带 Origin 的请求必须在白名单内（阻断恶意网页的
            // text/plain 简单请求直接刷 Key）——库写入路由除外：该组由令牌+限速把守、不接触
            // 上游 Key，且书签脚本在第三方网页上执行（Origin 非白名单）需跨站带令牌写入；
            // 非 Origin 客户端（curl 冒烟、本机脚本）照常放行
            let is_library = path.starts_with("/api/v1/library/");
            let ct = Header::from_bytes("Content-Type", "application/json; charset=utf-8").unwrap();
            let host = req
                .headers()
                .iter()
                .find(|h| h.field.equiv("Host"))
                .map(|h| h.value.as_str().to_string())
                .unwrap_or_default();
            let forbidden = |req: tiny_http::Request| {
                let h = Header::from_bytes("Content-Type", "application/json; charset=utf-8").unwrap();
                let _ = req.respond(
                    Response::from_string("{\"error\":\"forbidden\"}")
                        .with_status_code(403)
                        .with_header(h),
                );
            };
            if !host_allowed(&host, cfg.port) {
                forbidden(req);
                return;
            }
            if !is_library && !origin.is_empty() && !origin_allowed(&origin) {
                forbidden(req);
                return;
            }

            // CORS 预检：库路由任意来源放行（library_cors_headers），其余维持白名单回显
            if method == Method::Options {
                let mut r = Response::empty(204);
                let hs = if is_library { library_cors_headers() } else { cors_headers(&origin) };
                for h in hs {
                    r.add_header(h);
                }
                let _ = req.respond(r);
                return;
            }

            let mut resp_headers = if is_library { library_cors_headers() } else { cors_headers(&origin) };

            // 读请求体：非 UTF-8 / 读取失败必须如实报 400——静默转发空体会让上游报
            // "body missing"，排查方向全错（2026-10-11 真实踩坑：GBK 终端的 curl）
            let reads_body = path.ends_with("/chat/completions") || path == "/search" || path == "/d1/query" || path == "/notify" || path.starts_with("/api/v1/library/");
            const MAX_BODY: usize = 1_048_576;
            let content_length = req
                .headers()
                .iter()
                .find(|h| h.field.equiv("Content-Length"))
                .and_then(|h| h.value.as_str().trim().parse::<usize>().ok());
            if reads_body && content_length.map(|n| n > MAX_BODY).unwrap_or(false) {
                let _ = req.respond(
                    Response::from_string("{\"error\":\"request body too large\"}")
                        .with_status_code(413)
                        .with_header(ct.clone()),
                );
                return;
            }
            let body: Result<String, String> = if reads_body {
                let mut b = String::new();
                match req.as_reader().take((MAX_BODY + 1) as u64).read_to_string(&mut b) {
                    Ok(_) if b.len() > MAX_BODY => Err("请求体超过 1MB 上限".to_string()),
                    Ok(_) => Ok(b),
                    Err(e) => Err(format!("请求体读取失败（必须是 UTF-8）：{e}")),
                }
            } else {
                Ok(String::new())
            };

            let (status, payload): (u16, Value) = if path == "/health" {
                (200, json!({
                    "ok": true,
                    "chatConfigured": !cfg.chat_key.is_empty(),
                    "searchConfigured": !cfg.search_key.is_empty(),
                    "model": if cfg.chat_model.is_empty() { Value::Null } else { json!(cfg.chat_model) },
                    "models": {
                        "default": if cfg.chat_model.is_empty() { Value::Null } else { json!(cfg.chat_model) },
                        "heavy": if cfg.heavy_model.is_empty() { Value::Null } else { json!(cfg.heavy_model) },
                        "light": if cfg.light_model.is_empty() { Value::Null } else { json!(cfg.light_model) },
                    },
                    "upstream": normalize_upstream(&cfg.chat_url).trim_end_matches("/chat/completions"),
                }))
            } else if path == "/notify" && method == Method::Post {
                // Shell 通知桥（系统工具台第二批）：长命令结束后一行 curl 弹通知，不用盯着终端。
                // 只进不出——把 {title, body} 转成前端事件（toast + 系统通知），不接触任何上游
                match body.as_deref() {
                    Err(msg) => (400, json!({ "ok": false, "error": msg })),
                    Ok("") => (
                        400,
                        json!({ "ok": false, "error": "请求体为空——用法：curl -s http://127.0.0.1:8788/notify -H \"Content-Type: application/json\" -d '{\"title\":\"构建完成\",\"body\":\"耗时 3 分\"}'" }),
                    ),
                    Ok(b) => match serde_json::from_str::<Value>(b) {
                        Err(_) => (400, json!({ "ok": false, "error": "请求体不是 JSON" })),
                        Ok(v) => {
                            let title = v.get("title").and_then(|x| x.as_str()).unwrap_or("命令结束").trim().to_string();
                            let text = v.get("body").and_then(|x| x.as_str()).unwrap_or("").trim().to_string();
                            if title.is_empty() && text.is_empty() {
                                (400, json!({ "ok": false, "error": "title 与 body 至少写一个" }))
                            } else {
                                let _ = app.emit("shell-notify", json!({ "title": title, "body": text }));
                                (200, json!({ "ok": true }))
                            }
                        }
                    },
                }
            } else if path.starts_with("/api/v1/library/") && method == Method::Post {
                // 外部库写入（2.1 批）：其他项目 / 外部 AI 客户端在令牌授权下追加速记、创建待办。
                // 只增白名单；字段校验后发 library-write 事件，前端监听器走既有 normalize/store 落库
                //（与剪贴板速记同款通路）——网关线程不直接触碰 SQLite 连接。
                let kind = if path == "/api/v1/library/notes" {
                    "note"
                } else if path == "/api/v1/library/tasks" {
                    "task"
                } else if path == "/api/v1/library/items" {
                    "item"
                } else {
                    let _ = req.respond(
                        Response::from_string(json!({ "ok": false, "error": "未知接口——可用：/api/v1/library/notes | tasks | items" }).to_string())
                            .with_status_code(404)
                            .with_header(ct.clone()),
                    );
                    return;
                };
                let mut token = String::new();
                for h in req.headers().iter() {
                    if h.field.equiv("Authorization") {
                        let v = h.value.as_str().trim();
                        token = v.strip_prefix("Bearer ").map(|t| t.trim().to_string()).unwrap_or_else(|| v.to_string());
                        break;
                    }
                    if h.field.equiv("X-PWORK-Token") {
                        token = h.value.as_str().trim().to_string();
                        break;
                    }
                }
                let now_minute = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_secs() / 60)
                    .unwrap_or(0);
                if cfg.library_token.is_empty() {
                    (503, json!({ "ok": false, "error": "外部接入未就绪（令牌生成失败）——重启应用" }))
                } else if token != cfg.library_token {
                    (401, json!({ "ok": false, "error": "令牌缺失或不匹配——外部写入需要 Bearer Token（PWORK 设置 → 外部接入 可复制）" }))
                } else if !rate_ok(&mut library_rate.lock().unwrap(), now_minute, 30) {
                    (429, json!({ "ok": false, "error": "写入太频繁（每分钟上限 30 次），稍后再试" }))
                } else {
                    match body.as_deref() {
                        Err(msg) => (400, json!({ "ok": false, "error": msg })),
                        Ok("") => (400, json!({ "ok": false, "error": "请求体为空——notes 传 {body, title?, tags?}；tasks 传 {title, due?, recurrenceDays?}；items 传 {url, title?, author?, description?, content?}" })),
                        Ok(b) => match serde_json::from_str::<Value>(b) {
                            Err(_) => (400, json!({ "ok": false, "error": "请求体不是 JSON" })),
                            Ok(v) => {
                                let validated = match kind {
                                    "note" => validate_note_payload(&v).map(|n| json!({ "kind": "note", "title": n.title, "body": n.body, "tags": n.tags })),
                                    "task" => validate_task_payload(&v).map(|t| json!({ "kind": "task", "title": t.title, "due": t.due, "recurrenceDays": t.recurrence_days })),
                                    _ => validate_item_payload(&v).map(|i| json!({ "kind": "item", "url": i.url, "title": i.title, "author": i.author, "description": i.description, "content": i.content })),
                                };
                                match validated {
                                    Err(msg) => (400, json!({ "ok": false, "error": msg })),
                                    Ok(payload) => {
                                        let _ = app.emit("library-write", payload);
                                        (200, json!({ "ok": true }))
                                    }
                                }
                            }
                        },
                    }
                }
            } else if path == "/rss" && method == Method::Get {
                // RSS 代理：网关服务端直抓源站，无 CORS/浏览器指纹限制——前端抓取的第一通路，
                // 公共转接（rss2json 等免费服务会被 Cloudflare 人机验证挡住）只做无网关时的兜底。
                // 注意 req.url() 是请求行（/rss?url=…，无 scheme/host）——url::Url::parse 只吃
                // 绝对地址，先拼一个绝对形态再取 query（2026-10-28 修复：此前直接 parse 请求行
                // 必失败，target 恒空，桌面版抓取全部走死兜底）
                let target = url::Url::parse(&format!("http://localhost{url}"))
                    .ok()
                    .and_then(|u| u.query_pairs().find(|(k, _)| k == "url").map(|(_, v)| v.to_string()))
                    .unwrap_or_default();
                match guard_public_http_url(&target) {
                    Err(msg) => (400, json!({ "ok": false, "error": msg })),
                    Ok(t) => {
                        match ureq::get(&t)
                            .set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 PWORK/0.1")
                            .timeout(std::time::Duration::from_secs(15))
                            .call()
                        {
                            Ok(up) if up.status() == 200 => {
                                let mut body = String::new();
                                let read_ok = up
                                    .into_reader()
                                    .take(4 * 1024 * 1024)
                                    .read_to_string(&mut body)
                                    .is_ok();
                                if read_ok && !body.trim().is_empty() {
                                    (200, json!({ "ok": true, "url": t, "body": body }))
                                } else {
                                    (502, json!({ "ok": false, "error": "源站返回空内容或读取失败" }))
                                }
                            }
                            Ok(up) => (502, json!({ "ok": false, "error": format!("源站 HTTP {}", up.status()) })),
                            Err(e) => (502, json!({ "ok": false, "error": format!("源站连接失败：{e}") })),
                        }
                    }
                }
            } else if path == "/search" && method == Method::Post {
                match body.as_deref() {
                    Err(msg) => (400, json!({ "ok": false, "error": msg })),
                    Ok("") => (400, json!({ "ok": false, "error": "请求体为空" })),
                    Ok(_) if cfg.search_key.is_empty() => (
                        503,
                        json!({ "ok": false, "error": "网关未配置搜索 Key——在 gateway.env 写 PWORK_SEARCH_API_KEY（智谱 Key；LLM 上游为智谱时自动复用）后重启应用" }),
                    ),
                    Ok(body) => {
                        let req_v: Value = match serde_json::from_str(body) {
                            Ok(v) => v,
                            Err(_) => {
                                let _ = req.respond(Response::from_string("{\"ok\":false,\"error\":\"请求体不是 JSON\"}").with_status_code(400));
                                return;
                            }
                        };
                        let query = req_v.get("query").and_then(|v| v.as_str()).unwrap_or("").to_string();
                        let count = req_v.get("count").and_then(|v| v.as_u64()).unwrap_or(6).min(10) as usize;
                        if query.is_empty() {
                            (400, json!({ "ok": false, "error": "缺少 query" }))
                        } else {
                            // DeepSeek Search API：{query,count} → results[].{title,url,summary}；智谱：tools 格式
                            let up_body = if cfg.search_url.contains("deepseek") {
                                json!({ "query": query, "count": count.min(50) }).to_string()
                            } else {
                                json!({
                                    "model": cfg.search_model,
                                    "messages": [{ "role": "user", "content": query }],
                                    "stream": false
                                })
                                .to_string()
                            };
                            match ureq::post(&cfg.search_url)
                                .set("content-type", "application/json")
                                .set("authorization", &format!("Bearer {}", cfg.search_key))
                                // 检索上游挂死防线：单线程网关一个卡住的调用会阻塞全部端点（对照 /rss 的 15 秒、/d1 的 30 秒）
                                .timeout(std::time::Duration::from_secs(45))
                                .send_string(&up_body)
                            {
                                Ok(up) => {
                                    let status = up.status();
                                    let text = up.into_string().unwrap_or_default();
                                    log_usage(&cfg, &up_body, &text, &usage_lock, None);
                                    if status != 200 {
                                        let msg = serde_json::from_str::<Value>(&text)
                                            .ok()
                                            .and_then(|v| {
                                                v.get("error").and_then(|e| e.get("message")).and_then(|m| m.as_str()).map(|s| s.to_string())
                                            })
                                            .unwrap_or_else(|| text.chars().take(200).collect());
                                        (502, json!({ "ok": false, "error": format!("搜索上游 {status}：{msg}") }))
                                    } else {
                                        // 归一化：DeepSeek results[].{title,url,summary}；智谱 choices[].tool_calls[].search_result[]
                                        let v: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
                                        let mut hits: Vec<Value> = Vec::new();
                                        if cfg.search_url.contains("deepseek") {
                                            if let Some(results) = v.get("results").and_then(|x| x.as_array()) {
                                                for sr in results {
                                                    let link = sr.get("url").and_then(|l| l.as_str()).unwrap_or("");
                                                    if link.is_empty() {
                                                        continue;
                                                    }
                                                    let summary = sr
                                                        .get("summary")
                                                        .and_then(|c| c.as_str())
                                                        .or_else(|| sr.get("snippet").and_then(|c| c.as_str()))
                                                        .unwrap_or("");
                                                    hits.push(json!({
                                                        "title": sr.get("title").and_then(|t| t.as_str()).unwrap_or(""),
                                                        "link": link,
                                                        "content": summary,
                                                    }));
                                                }
                                            }
                                        } else if let Some(tcs) = v.pointer("/choices/0/message/tool_calls").and_then(|x| x.as_array()) {
                                            for tc in tcs {
                                                if let Some(srs) = tc.get("search_result").and_then(|x| x.as_array()) {
                                                    for sr in srs {
                                                        let link = sr.get("link").and_then(|l| l.as_str()).unwrap_or("");
                                                        if link.is_empty() {
                                                            continue;
                                                        }
                                                        hits.push(json!({
                                                            "title": sr.get("title").and_then(|t| t.as_str()).unwrap_or(""),
                                                            "link": link,
                                                            "content": sr.get("content").and_then(|c| c.as_str()).unwrap_or(""),
                                                        }));
                                                    }
                                                }
                                            }
                                        }
                                        hits.truncate(count);
                                        (200, json!({ "ok": true, "results": hits }))
                                    }
                                }
                                Err(err) => {
                                    let msg = format!("{err}");
                                    if let Some(up) = err.into_response() {
                                        let status = up.status();
                                        let text = up.into_string().unwrap_or_default();
                                        (502, json!({ "ok": false, "error": format!("搜索上游 {status}：{text}") }))
                                    } else {
                                        (502, json!({ "ok": false, "error": format!("搜索上游请求失败：{msg}") }))
                                    }
                                }
                            }
                        }
                    }
                }
            } else if path == "/d1/query" && method == Method::Post {
                // D1 直连代理（与 Node 版一致）：api.cloudflare.com 无 CORS 头，浏览器经此转发。
                // Token 随请求带来，不落盘不记账。
                match body.as_deref() {
                    Err(msg) => (400, json!({ "ok": false, "error": msg })),
                    Ok("") => (400, json!({ "ok": false, "error": "请求体为空" })),
                    Ok(body) => {
                        let req_v: Value = match serde_json::from_str(body) {
                            Ok(v) => v,
                            Err(_) => {
                                let _ = req.respond(Response::from_string("{\"ok\":false,\"error\":\"请求体不是 JSON\"}").with_status_code(400));
                                return;
                            }
                        };
                        let account = req_v.get("accountId").and_then(|v| v.as_str()).unwrap_or("");
                        let database = req_v.get("databaseId").and_then(|v| v.as_str()).unwrap_or("");
                        let token = req_v.get("token").and_then(|v| v.as_str()).unwrap_or("");
                        let sql = req_v.get("sql").and_then(|v| v.as_str()).unwrap_or("");
                        if !valid_account_id(account) || !valid_database_id(database) || token.is_empty() || sql.is_empty() {
                            (400, json!({ "ok": false, "error": "账户 ID / 数据库 ID / Token / SQL 缺失或格式不对" }))
                        } else {
                            let up_body = json!({ "sql": sql, "params": req_v.get("params").cloned().unwrap_or(json!([])) }).to_string();
                            let url = format!("https://api.cloudflare.com/client/v4/accounts/{account}/d1/database/{database}/query");
                            match ureq::post(&url)
                                .set("content-type", "application/json")
                                .set("authorization", &format!("Bearer {token}"))
                                .timeout(std::time::Duration::from_secs(30))
                                .send_string(&up_body)
                            {
                                Ok(up) => {
                                    let status = up.status();
                                    let text = up.into_string().unwrap_or_default();
                                    // Cloudflare 响应原样透传（status + JSON）
                                    match serde_json::from_str::<Value>(&text) {
                                        Ok(v) => (status, v),
                                        Err(_) => (502, json!({ "ok": false, "error": "上游返回非 JSON" })),
                                    }
                                }
                                Err(err) => {
                                    let msg = format!("{err}");
                                    if let Some(up) = err.into_response() {
                                        let status = up.status();
                                        let text = up.into_string().unwrap_or_default();
                                        (status, json!({ "ok": false, "error": format!("D1 上游返回 {status}：{text}") }))
                                    } else {
                                        (502, json!({ "ok": false, "error": format!("D1 上游请求失败：{msg}") }))
                                    }
                                }
                            }
                        }
                    }
                }
            } else if path.ends_with("/chat/completions") && method == Method::Post {
                match body.as_deref() {
                    Err(msg) => (400, json!({ "error": msg })),
                    Ok("") => (400, json!({ "error": "请求体为空" })),
                    Ok(_body) if cfg.chat_key.is_empty() => {
                        (503, json!({ "error": "网关未配置 PWORK_LLM_API_KEY——把 Key 放到应用数据目录的 gateway.env（PWORK_LLM_API_KEY=…）后重启应用" }))
                    }
                    Ok(body) => {
                        // 提取并剥离 purpose（前端场景标记，只用于记账，不转发上游）；
                        // 模型固定：设了 PWORK_LLM_MODEL 就替换请求体里的 model（与 Node 版一致）
                        let mut purpose: Option<String> = None;
                        let out_body = match serde_json::from_str::<Value>(body) {
                            Ok(mut v) => {
                                if let Some(obj) = v.as_object_mut() {
                                    purpose = obj.remove("purpose").and_then(|p| p.as_str().map(String::from));
                                    let m = model_for(&cfg, purpose.as_deref());
                                    if !m.is_empty() {
                                        obj.insert("model".to_string(), json!(m));
                                    }
                                }
                                v.to_string()
                            }
                            Err(_) => body.to_string(),
                        };
                        match ureq::post(&normalize_upstream(&cfg.chat_url))
                            .set("content-type", "application/json")
                            .set("authorization", &format!("Bearer {}", cfg.chat_key))
                            // chat 上游挂死防线（前端 llm.ts 20 秒先行放弃，但网关线程会一直吊在
                            // 无超时调用上，阻塞同线程的 /health /rss /search 全部端点）
                            .timeout(std::time::Duration::from_secs(90))
                            .send_string(&out_body)
                        {
                            Ok(up) => {
                                let status = up.status();
                                let text = up.into_string().unwrap_or_default();
                                log_usage(&cfg, &out_body, &text, &usage_lock, purpose.as_deref());
                                // 上游 JSON 原样透传（status + body，与 Node 版行为一致）
                                match serde_json::from_str::<Value>(&text) {
                                    Ok(v) => (status, v),
                                    Err(_) => (502, json!({ "error": "上游返回非 JSON" })),
                                }
                            }
                            Err(err) => {
                                // ureq 对非 2xx 也走 Err：响应体里有上游的具体错误，必须透传而不是只留状态码
                                let msg = format!("{err}");
                                if let Some(up) = err.into_response() {
                                    let status = up.status();
                                    let text = up.into_string().unwrap_or_default();
                                    (status, json!({ "error": format!("上游返回 {status}：{text}") }))
                                } else {
                                    (502, json!({ "error": format!("上游请求失败：{msg}") }))
                                }
                            }
                        }
                    }
                }
            } else if path == "/usage" && method == Method::Get {
                (200, usage_summary(&cfg))
            } else {
                (404, json!({ "error": "not found" }))
            };

            // chat/completions 的上游 JSON 需要原样字符串返回（status 200 + body）
            let mut r = Response::from_string(payload.to_string()).with_status_code(status);
            r.add_header(ct);
            for h in resp_headers.drain(..) {
                r.add_header(h);
            }
            let _ = req.respond(r);
    }

#[cfg(test)]
mod library_tests {
    use super::{due_shape_ok, generate_library_token, rate_ok, validate_item_payload, validate_note_payload, validate_task_payload};
    use serde_json::json;

    #[test]
    fn 条目校验_url必填与http白名单() {
        assert!(validate_item_payload(&json!({ "title": "只有标题" })).unwrap_err().contains("url 不能为空"));
        assert!(validate_item_payload(&json!({ "url": "ftp://example.com/a" })).unwrap_err().contains("http/https"));
        assert!(validate_item_payload(&json!({ "url": "不是网址" })).unwrap_err().contains("格式无效"));
        assert!(validate_item_payload(&json!({ "url": format!("https://example.com/{}", "x".repeat(2100)) })).unwrap_err().contains("2048"));
    }

    #[test]
    fn 条目校验_缺省标题与字段白名单() {
        let ok = validate_item_payload(&json!({ "url": "https://example.com/article", "description": "页面描述" })).unwrap();
        assert_eq!(ok.title, "example.com"); // title 缺省取域名
        assert_eq!(ok.author, ""); // 未传字段落在空串，不发事件缺字段
        assert_eq!(ok.description, "页面描述");
        let long = "标".repeat(121);
        let t = validate_item_payload(&json!({ "url": "https://e.com", "title": long })).unwrap();
        assert_eq!(t.title.chars().count(), 120); // 超长标题截断（与速记同款宽松策略）
        assert!(validate_item_payload(&json!({ "url": "https://e.com", "content": "x".repeat(20_001) })).unwrap_err().contains("20000"));
    }

    #[test]
    fn 速记校验_正文必填与截断() {
        let err = validate_note_payload(&json!({ "title": "只有标题" })).unwrap_err();
        assert!(err.contains("body 不能为空"));
        let long = "x".repeat(20_001);
        assert!(validate_note_payload(&json!({ "body": long })).unwrap_err().contains("上限"));
        let long_tag = "标".repeat(17);
        let ok = validate_note_payload(&json!({ "body": "第一行正文\n第二行", "tags": ["#外部", "外部", "", long_tag] })).unwrap();
        assert_eq!(ok.title, "第一行正文");
        assert_eq!(ok.tags, vec!["外部"]); // # 前缀剥离、去重、空与超长（>16 字）丢弃
    }

    #[test]
    fn 待办校验_期限形状与循环白名单() {
        let err = validate_task_payload(&json!({ "title": "x", "due": "2026/11/01" })).unwrap_err();
        assert!(err.contains("YYYY-MM-DD"));
        assert!(validate_task_payload(&json!({ "title": "x", "due": "2026-13-01" })).is_err());
        assert!(validate_task_payload(&json!({ "title": "x", "recurrenceDays": 5 })).unwrap_err().contains("1 / 7 / 14 / 30 / 90"));
        let ok = validate_task_payload(&json!({ "title": "  整理发票  ", "due": "2026-11-17", "recurrenceDays": 7 })).unwrap();
        assert_eq!(ok.title, "整理发票");
        assert_eq!(ok.due.as_deref(), Some("2026-11-17"));
        assert_eq!(ok.recurrence_days, Some(7));
    }

    #[test]
    fn due_形状边界() {
        assert!(due_shape_ok("2026-01-01"));
        assert!(!due_shape_ok("2026-1-1"));
        assert!(!due_shape_ok("2026-00-10"));
        assert!(!due_shape_ok("2026-01-32"));
        assert!(!due_shape_ok(""));
    }

    #[test]
    fn 限速_窗口切换重置() {
        let mut st = (100u64, 30u32);
        assert!(!rate_ok(&mut st, 100, 30)); // 同窗口已满
        assert!(rate_ok(&mut st, 101, 30)); // 新窗口重置
    }

    #[test]
    fn 令牌生成_非空且长度形状() {
        let a = generate_library_token();
        let b = generate_library_token();
        assert_eq!(a.len(), 32);
        assert_ne!(a, b);
    }
}
