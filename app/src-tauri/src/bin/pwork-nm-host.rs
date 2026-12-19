// PWORK Native Messaging host（0.1.29 浏览器插件自动配对）：Chrome/Edge 扩展通过
// Native Messaging 与本机程序双向通信（4 字节 little-endian 长度前缀 + UTF-8 JSON）。
// 本程序读扩展的 {cmd:"token"} 请求，回 {ok:true, token}——令牌来自 gateway.env
// （与 PWORK 主程序同一数据目录规则）。装机时由安装器写 NM manifest 注册表键，
// 手动装机轮次用 local/register-nm.ps1 写键。只回令牌，不执行任何其他操作。
use std::io::{Read, Write};

fn main() {
    // 读一条扩展请求（4 字节 LE 长度 + JSON）
    let mut len_buf = [0u8; 4];
    if std::io::stdin().read_exact(&mut len_buf).is_err() {
        return;
    }
    let len = u32::from_le_bytes(len_buf) as usize;
    if len == 0 || len > 64 * 1024 {
        return;
    }
    let mut req = vec![0u8; len];
    if std::io::stdin().read_exact(&mut req).is_err() {
        return;
    }
    let _ = String::from_utf8(req);

    // 令牌：与主程序同一数据目录规则（PWORK_DATA_DIR 可覆盖，默认 %APPDATA%/com.pwork.workbench）
    let dir = std::env::var("PWORK_DATA_DIR")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| {
            std::env::var("APPDATA")
                .map(|a| format!("{}\\com.pwork.workbench", a))
                .unwrap_or_default()
        });
    let token = std::fs::read_to_string(format!("{}\\gateway.env", dir))
        .ok()
        .and_then(|text| {
            text.lines()
                .find(|l| l.starts_with("PWORK_LIBRARY_TOKEN="))
                .map(|l| l.splitn(2, '=').nth(1).unwrap_or("").trim().to_string())
        })
        .unwrap_or_default();

    let reply = if token.is_empty() {
        serde_json::json!({ "ok": false, "error": "gateway.env 里没有令牌" })
    } else {
        serde_json::json!({ "ok": true, "token": token })
    };
    let body = serde_json::to_string(&reply).unwrap_or_default();

    // 回一条 NM 应答（4 字节 LE 长度 + JSON）
    let mut out = std::io::stdout();
    let _ = out.write_all(&(body.len() as u32).to_le_bytes());
    let _ = out.write_all(body.as_bytes());
    let _ = out.flush();
}
