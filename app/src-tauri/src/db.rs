//! 本地主库（08 设计 S2）：桌面版 SQLite 存储后端。
//! 单文件 pwork.db 落应用数据目录（与 backups 同级）；SQL 全部由 JS 侧适配器生成
//! （表/字段名来自固定清单并在此校验，值一律绑定参数），Rust 提供通用执行器 +
//! 事务 + 迁移分批写入 + 快照。时间戳一律按 TEXT 原样存取（R6：禁止 datetime 函数加工）。

use rusqlite::types::Value as SqlValue;
use rusqlite::Connection;
use serde_json::{json, Map, Value as Json};
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{AppHandle, Manager, State};

pub struct DbState(pub Mutex<Option<Connection>>);

/// 事务属主（2026-11-24 命令面收口）：记录当前开启事务的窗口 label。此前事务期内
/// 他窗的 db_write/db_begin 会静默并入持锁窗的事务——A 窗回滚会连带丢弃 B 窗已确认
/// 的写入（2026-11-15 外部研读报告 §4.4 的残余路径）。现按窗口身份校验，异窗即快败。
pub struct TxOwner(pub Mutex<Option<String>>);

/// 属主校验纯函数（单测覆盖，不依赖 Tauri 类型）：自动提交态不设防；
/// 事务期内必须与持锁窗口一致，异窗或属主缺失一律拒绝
fn tx_guard(owner: &Option<String>, caller: &str, autocommit: bool) -> Result<(), String> {
  if autocommit {
    return Ok(());
  }
  match owner {
    Some(w) if w == caller => Ok(()),
    _ => Err("另一个窗口正在处理数据，请稍后再试".to_string()),
  }
}

const DDL: &str = r#"
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, payload TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS notes (id TEXT PRIMARY KEY, "source" TEXT, "deletedAt" TEXT, "updatedAt" TEXT, payload TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_notes_source ON notes("source");
CREATE INDEX IF NOT EXISTS idx_notes_deletedAt ON notes("deletedAt");
CREATE INDEX IF NOT EXISTS idx_notes_updatedAt ON notes("updatedAt");
CREATE TABLE IF NOT EXISTS sources (id TEXT PRIMARY KEY, "url" TEXT, "active" INTEGER, "updatedAt" TEXT, payload TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_sources_url ON sources("url");
CREATE INDEX IF NOT EXISTS idx_sources_updatedAt ON sources("updatedAt");
CREATE TABLE IF NOT EXISTS items (id TEXT PRIMARY KEY, "sourceId" TEXT, "stage" TEXT, "fingerprint" TEXT, "fetchedAt" TEXT, "otFlag" TEXT, payload TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_items_sourceId ON items("sourceId");
CREATE INDEX IF NOT EXISTS idx_items_stage ON items("stage");
CREATE INDEX IF NOT EXISTS idx_items_fingerprint ON items("fingerprint");
CREATE INDEX IF NOT EXISTS idx_items_fetchedAt ON items("fetchedAt");
CREATE INDEX IF NOT EXISTS idx_items_otFlag ON items("otFlag");
CREATE TABLE IF NOT EXISTS reviews (id TEXT PRIMARY KEY, "scenario" TEXT, "type" TEXT, "status" TEXT, "updatedAt" TEXT, "createdAt" TEXT, payload TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_reviews_scenario ON reviews("scenario");
CREATE INDEX IF NOT EXISTS idx_reviews_type ON reviews("type");
CREATE INDEX IF NOT EXISTS idx_reviews_status ON reviews("status");
CREATE INDEX IF NOT EXISTS idx_reviews_updatedAt ON reviews("updatedAt");
CREATE INDEX IF NOT EXISTS idx_reviews_createdAt ON reviews("createdAt");
CREATE TABLE IF NOT EXISTS actions (id TEXT PRIMARY KEY, "reviewId" TEXT, "status" TEXT, "due" TEXT, payload TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_actions_reviewId ON actions("reviewId");
CREATE INDEX IF NOT EXISTS idx_actions_status ON actions("status");
CREATE INDEX IF NOT EXISTS idx_actions_due ON actions("due");
CREATE TABLE IF NOT EXISTS insights (id TEXT PRIMARY KEY, "reviewId" TEXT, "verified" INTEGER, "patternGroup" TEXT, payload TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_insights_reviewId ON insights("reviewId");
CREATE INDEX IF NOT EXISTS idx_insights_verified ON insights("verified");
CREATE INDEX IF NOT EXISTS idx_insights_patternGroup ON insights("patternGroup");
CREATE TABLE IF NOT EXISTS tasks (id TEXT PRIMARY KEY, "status" TEXT, "due" TEXT, payload TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks("status");
CREATE INDEX IF NOT EXISTS idx_tasks_due ON tasks("due");
CREATE TABLE IF NOT EXISTS goals (id TEXT PRIMARY KEY, "status" TEXT, "due" TEXT, payload TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_goals_status ON goals("status");
CREATE INDEX IF NOT EXISTS idx_goals_due ON goals("due");
CREATE TABLE IF NOT EXISTS snapshots (id TEXT PRIMARY KEY, "day" TEXT, "createdAt" TEXT, payload TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_snapshots_day ON snapshots("day");
CREATE INDEX IF NOT EXISTS idx_snapshots_createdAt ON snapshots("createdAt");
CREATE TABLE IF NOT EXISTS blocks (id TEXT PRIMARY KEY, "updatedAt" TEXT, "extId" TEXT, "profileId" TEXT, payload TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_blocks_updatedAt ON blocks("updatedAt");
CREATE INDEX IF NOT EXISTS idx_blocks_extId ON blocks("extId");
CREATE INDEX IF NOT EXISTS idx_blocks_profileId ON blocks("profileId");
CREATE TABLE IF NOT EXISTS profiles (id TEXT PRIMARY KEY, "updatedAt" TEXT, payload TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_profiles_updatedAt ON profiles("updatedAt");
CREATE TABLE IF NOT EXISTS caseFiles (id TEXT PRIMARY KEY, "caseId" TEXT, "kind" TEXT, "createdAt" TEXT, payload TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_caseFiles_caseId ON caseFiles("caseId");
CREATE INDEX IF NOT EXISTS idx_caseFiles_kind ON caseFiles("kind");
CREATE INDEX IF NOT EXISTS idx_caseFiles_createdAt ON caseFiles("createdAt");
CREATE TABLE IF NOT EXISTS aiCache (id TEXT PRIMARY KEY, "createdAt" TEXT, payload TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_aiCache_createdAt ON aiCache("createdAt");
CREATE TABLE IF NOT EXISTS errorLog (id TEXT PRIMARY KEY, "at" TEXT, payload TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_errorLog_at ON errorLog("at");
CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, payload TEXT NOT NULL);
INSERT OR IGNORE INTO meta (key, payload) VALUES ('schema_version', '1');
"#;

/// 每表除主键外的索引列（写入时从记录提取这些列；与 DDL 一一对应）。
/// meta/kv 无附加列；主键字段名由 key_field 决定（kv/meta 为 key，其余为 id）。
fn columns(table: &str) -> Option<&'static [&'static str]> {
  match table {
    "notes" => Some(&["source", "deletedAt", "updatedAt"]),
    "sources" => Some(&["url", "active", "updatedAt"]),
    "items" => Some(&["sourceId", "stage", "fingerprint", "fetchedAt", "otFlag"]),
    "reviews" => Some(&["scenario", "type", "status", "updatedAt", "createdAt"]),
    "actions" => Some(&["reviewId", "status", "due"]),
    "insights" => Some(&["reviewId", "verified", "patternGroup"]),
    "tasks" => Some(&["status", "due"]),
    "goals" => Some(&["status", "due"]),
    "snapshots" => Some(&["day", "createdAt"]),
    "blocks" => Some(&["updatedAt", "extId", "profileId"]),
    "profiles" => Some(&["updatedAt"]),
    "caseFiles" => Some(&["caseId", "kind", "createdAt"]),
    "aiCache" => Some(&["createdAt"]),
    "errorLog" => Some(&["at"]),
    "meta" | "kv" => Some(&[]),
    _ => None,
  }
}

fn key_field(table: &str) -> &'static str {
  if table == "kv" || table == "meta" { "key" } else { "id" }
}

fn json_to_sql(v: &Json) -> SqlValue {
  match v {
    Json::Null => SqlValue::Null,
    Json::Bool(b) => SqlValue::Integer(if *b { 1 } else { 0 }),
    Json::Number(n) => {
      if let Some(i) = n.as_i64() {
        SqlValue::Integer(i)
      } else {
        SqlValue::Real(n.as_f64().unwrap_or(0.0))
      }
    }
    Json::String(s) => SqlValue::Text(s.clone()),
    other => SqlValue::Text(other.to_string()),
  }
}

fn sql_to_json(v: SqlValue) -> Json {
  match v {
    SqlValue::Null => Json::Null,
    SqlValue::Integer(i) => json!(i),
    SqlValue::Real(f) => json!(f),
    SqlValue::Text(s) => json!(s),
    SqlValue::Blob(_) => Json::Null,
  }
}

/// 应用数据目录（gateway.env / pwork.db / backups 的家）。
/// PWORK_DATA_DIR 环境变量可覆盖——测试/多实例隔离用（隔离实例不碰真实库，2026-11-10 随 2.1 批）
pub fn app_data_dir(app: &AppHandle) -> Result<PathBuf, String> {
  if let Ok(dir) = std::env::var("PWORK_DATA_DIR") {
    if !dir.trim().is_empty() {
      return Ok(PathBuf::from(dir.trim()));
    }
  }
  app
    .path()
    .app_data_dir()
    .map_err(|e| format!("定位应用数据目录失败：{}", e))
}

fn db_path(app: &AppHandle) -> Result<PathBuf, String> {
  app_data_dir(app).map(|d| d.join("pwork.db"))
}

/// 备份文件夹文件操作（backups/ 内裸文件名，边界与 capabilities fs 权限审计④一致：
/// 只许碰数据目录的 backups 文件夹）。统一走 app_data_dir（尊重 PWORK_DATA_DIR），
/// 替代前端 plugin-fs 的 BaseDirectory.AppData——后者不认该隔离变量，隔离演练实例的
/// 守卫基准 / 自动备份 / 隔离副本会写进真实数据目录（0.1.18 恢复演练发现的缺陷）。
#[tauri::command]
pub fn backup_file_io(
  app: AppHandle,
  op: String,
  name: String,
  content: Option<String>,
) -> Result<Json, String> {
  if name.is_empty() && op != "list"
    || name.contains('/')
    || name.contains('\\')
    || name.contains("..")
    || name.starts_with('.')
  {
    return Err("文件名必须是备份文件夹内的裸文件名".into());
  }
  let dir = app_data_dir(&app)?.join("backups");
  match op.as_str() {
    "write" => {
      std::fs::create_dir_all(&dir).map_err(|e| format!("创建备份文件夹失败：{}", e))?;
      let text = content.ok_or_else(|| "write 操作缺少内容".to_string())?;
      std::fs::write(dir.join(&name), text).map_err(|e| format!("备份文件写入失败：{}", e))?;
      Ok(json!(null))
    }
    "read" => match std::fs::read_to_string(dir.join(&name)) {
      Ok(text) => Ok(json!(text)),
      // 不存在/读不出按 null（调用方自行兜底，与原 plugin-fs 失败语义一致）
      Err(_) => Ok(json!(null)),
    },
    "list" => {
      let mut names: Vec<String> = Vec::new();
      if let Ok(entries) = std::fs::read_dir(&dir) {
        for e in entries.flatten() {
          if e.path().is_file() {
            if let Some(n) = e.file_name().to_str() {
              names.push(n.to_string());
            }
          }
        }
      }
      names.sort();
      Ok(json!(names))
    }
    // 已不存在视为删除成功（自动备份轮换幂等）
    "remove" => match std::fs::remove_file(dir.join(&name)) {
      Ok(()) => Ok(json!(null)),
      Err(_) => Ok(json!(null)),
    },
    _ => Err("未知操作：read / write / list / remove".into()),
  }
}

fn open_conn(path: &PathBuf) -> Result<Connection, String> {
  if let Some(dir) = path.parent() {
    std::fs::create_dir_all(dir).map_err(|e| format!("创建数据目录失败：{}", e))?;
  }
  let conn = Connection::open(path).map_err(|e| format!("打开 pwork.db 失败：{}", e))?;
  conn
    .pragma_update(None, "journal_mode", "WAL")
    .map_err(|e| format!("设置 WAL 失败：{}", e))?;
  conn
    .pragma_update(None, "synchronous", "NORMAL")
    .map_err(|e| format!("设置 synchronous 失败：{}", e))?;
  // 忙等 5 秒（3.2 安全批加固）：杀软实时扫描/备份软件短暂锁文件时写操作等待而非立即报
  // BUSY——真实用户迁移失败（14 条小批过、286 条大批超 120 秒）的最可能环境因素
  conn
    .busy_timeout(std::time::Duration::from_secs(5))
    .map_err(|e| format!("设置 busy_timeout 失败：{}", e))?;
  conn.execute_batch(DDL).map_err(|e| format!("初始化表结构失败：{}", e))?;
  init_fts(&conn).map_err(|e| format!("初始化全文索引失败：{}", e))?;
  Ok(conn)
}

/// 条目全文索引（性能批 P0-3）：FTS5 trigram 分词——支持中文子串匹配（与原 searchAll
/// 子串语义对齐，unicode61 对中文是整段 token 会 miss 子串）。title/summary/content 从
/// payload JSON 提取（json_extract），三触发器保持与 items 表实时同步。
/// 存量回填一次性（meta 键 fts_backfilled 守卫，首次建索引时灌全表）。
fn init_fts(conn: &Connection) -> Result<(), String> {
  // 结构版本化：FTS 列变化时递增 FTS_VER，旧结构 DROP 重建+全量回填
  // （v2=加 notes 列对齐 searchAll 的批注搜索语义；此前 v1 只有 title/summary/content）
  const FTS_VER: i64 = 2;
  let current: i64 = conn
    .query_row(
      "SELECT COUNT(*) FROM meta WHERE key = 'fts_ver' AND json_extract(payload, '$.ver') = ?1",
      [FTS_VER],
      |r| r.get(0),
    )
    .map_err(|e| e.to_string())?;
  if current == 0 {
    conn
      .execute_batch("DROP TABLE IF EXISTS items_fts;")
      .map_err(|e| format!("清理旧 FTS 结构失败：{}", e))?;
  }
  conn
    .execute_batch(
      r#"
CREATE VIRTUAL TABLE IF NOT EXISTS items_fts USING fts5(
  title, summary, content, notes,
  item_id UNINDEXED,
  tokenize = 'trigram'
);
CREATE TRIGGER IF NOT EXISTS items_fts_ai AFTER INSERT ON items BEGIN
  INSERT INTO items_fts(item_id, title, summary, content, notes)
  VALUES (new.id, COALESCE(json_extract(new.payload,'$.title'),''),
          COALESCE(json_extract(new.payload,'$.summary'),''),
          COALESCE(json_extract(new.payload,'$.content'),''),
          COALESCE(json_extract(new.payload,'$.annotation.notes'),''));
END;
CREATE TRIGGER IF NOT EXISTS items_fts_au AFTER UPDATE ON items BEGIN
  DELETE FROM items_fts WHERE item_id = old.id;
  INSERT INTO items_fts(item_id, title, summary, content, notes)
  VALUES (new.id, COALESCE(json_extract(new.payload,'$.title'),''),
          COALESCE(json_extract(new.payload,'$.summary'),''),
          COALESCE(json_extract(new.payload,'$.content'),''),
          COALESCE(json_extract(new.payload,'$.annotation.notes'),''));
END;
CREATE TRIGGER IF NOT EXISTS items_fts_ad AFTER DELETE ON items BEGIN
  DELETE FROM items_fts WHERE item_id = old.id;
END;
"#,
    )
    .map_err(|e| format!("建 FTS 虚表失败：{}", e))?;
  let backfilled: i64 = conn
    .query_row("SELECT COUNT(*) FROM meta WHERE key = 'fts_ver'", [], |r| r.get(0))
    .map_err(|e| e.to_string())?;
  if backfilled == 0 || current == 0 {
    conn
      .execute_batch(
        r#"
INSERT INTO items_fts(item_id, title, summary, content, notes)
SELECT id, COALESCE(json_extract(payload,'$.title'),''),
       COALESCE(json_extract(payload,'$.summary'),''),
       COALESCE(json_extract(payload,'$.content'),''),
       COALESCE(json_extract(payload,'$.annotation.notes'),'')
FROM items;
INSERT OR REPLACE INTO meta (key, payload) VALUES ('fts_ver', '{"key":"fts_ver","ver":2}');
"#,
      )
      .map_err(|e| format!("FTS 存量回填失败：{}", e))?;
  }
  init_notes_fts(conn)
}

/// 速记全文索引（知识库批·任务 2，2026-12-26 用户拍板）：检索量最大的实体进 FTS——
/// 与 items_fts 同构（FTS5 trigram + 三触发器 + meta 版本键回填守卫）。
/// 索引列 title/body（速记搜索语义即标题+正文）；reviews/insights 条数远小于速记，
/// 维持全量路径（searchAll 注释说明），避免为低量级实体加索引复杂度。
fn init_notes_fts(conn: &Connection) -> Result<(), String> {
  const NOTES_FTS_VER: i64 = 1;
  let current: i64 = conn
    .query_row(
      "SELECT COUNT(*) FROM meta WHERE key = 'notes_fts_ver' AND json_extract(payload, '$.ver') = ?1",
      [NOTES_FTS_VER],
      |r| r.get(0),
    )
    .map_err(|e| e.to_string())?;
  if current == 0 {
    conn
      .execute_batch("DROP TABLE IF EXISTS notes_fts;")
      .map_err(|e| format!("清理旧速记 FTS 结构失败：{}", e))?;
  }
  conn
    .execute_batch(
      r#"
CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts USING fts5(
  title, body,
  note_id UNINDEXED,
  tokenize = 'trigram'
);
CREATE TRIGGER IF NOT EXISTS notes_fts_ai AFTER INSERT ON notes BEGIN
  INSERT INTO notes_fts(note_id, title, body)
  VALUES (new.id, COALESCE(json_extract(new.payload,'$.title'),''),
          COALESCE(json_extract(new.payload,'$.body'),''));
END;
CREATE TRIGGER IF NOT EXISTS notes_fts_au AFTER UPDATE ON notes BEGIN
  DELETE FROM notes_fts WHERE note_id = old.id;
  INSERT INTO notes_fts(note_id, title, body)
  VALUES (new.id, COALESCE(json_extract(new.payload,'$.title'),''),
          COALESCE(json_extract(new.payload,'$.body'),''));
END;
CREATE TRIGGER IF NOT EXISTS notes_fts_ad AFTER DELETE ON notes BEGIN
  DELETE FROM notes_fts WHERE note_id = old.id;
END;
"#,
    )
    .map_err(|e| format!("建速记 FTS 虚表失败：{}", e))?;
  let backfilled: i64 = conn
    .query_row("SELECT COUNT(*) FROM meta WHERE key = 'notes_fts_ver'", [], |r| r.get(0))
    .map_err(|e| e.to_string())?;
  if backfilled == 0 || current == 0 {
    conn
      .execute_batch(
        r#"
INSERT INTO notes_fts(note_id, title, body)
SELECT id, COALESCE(json_extract(payload,'$.title'),''),
       COALESCE(json_extract(payload,'$.body'),'')
FROM notes;
INSERT OR REPLACE INTO meta (key, payload) VALUES ('notes_fts_ver', '{"key":"notes_fts_ver","ver":1}');
"#,
      )
      .map_err(|e| format!("速记 FTS 存量回填失败：{}", e))?;
  }
  Ok(())
}

fn put_sql(table: &str) -> Result<String, String> {
  let cols = columns(table).ok_or_else(|| format!("未知的表：{}", table))?;
  let key = key_field(table);
  let mut all = vec![key.to_string()];
  all.extend(cols.iter().map(|c| c.to_string()));
  all.push("payload".to_string());
  let placeholders: Vec<&str> = all.iter().map(|_| "?").collect();
  let mut updates: Vec<String> = cols
    .iter()
    .map(|c| format!("\"{}\"=excluded.\"{}\"", c, c))
    .collect();
  updates.push("payload=excluded.payload".to_string());
  Ok(format!(
    "INSERT INTO \"{}\" ({}) VALUES ({}) ON CONFLICT(\"{}\") DO UPDATE SET {}",
    table,
    all.iter().map(|c| format!("\"{}\"", c)).collect::<Vec<_>>().join(", "),
    placeholders.join(", "),
    key,
    updates.join(", ")
  ))
}

fn apply_write_op(conn: &Connection, op: &Json) -> Result<(), String> {
  let kind = op.get("kind").and_then(|v| v.as_str()).ok_or("写操作缺 kind")?;
  let table = op.get("table").and_then(|v| v.as_str()).ok_or("写操作缺 table")?;
  columns(table).ok_or_else(|| format!("未知的表：{}", table))?;
  let key = key_field(table);
  match kind {
    "put" => {
      let record = op.get("record").ok_or("put 缺 record")?;
      let id = record
        .get(key)
        .and_then(|v| v.as_str())
        .ok_or_else(|| format!("表 {} 的记录缺主键 {}", table, key))?;
      let sql = put_sql(table)?;
      let mut params: Vec<SqlValue> = vec![SqlValue::Text(id.to_string())];
      for c in columns(table).unwrap_or(&[]) {
        params.push(json_to_sql(record.get(*c).unwrap_or(&Json::Null)));
      }
      let payload = serde_json::to_string(record).map_err(|e| format!("记录序列化失败：{}", e))?;
      params.push(SqlValue::Text(payload));
      conn
        .execute(&sql, rusqlite::params_from_iter(params))
        .map_err(|e| format!("写入表 {} 失败：{}", table, e))?;
      Ok(())
    }
    "del" => {
      let id = op.get("id").and_then(|v| v.as_str()).ok_or("del 缺 id")?;
      conn
        .execute(&format!("DELETE FROM \"{}\" WHERE \"{}\" = ?1", table, key), [id])
        .map_err(|e| format!("删除表 {} 记录失败：{}", table, e))?;
      Ok(())
    }
    "clear" => {
      conn
        .execute(&format!("DELETE FROM \"{}\"", table), [])
        .map_err(|e| format!("清空表 {} 失败：{}", table, e))?;
      Ok(())
    }
    other => Err(format!("未知写操作类型：{}", other)),
  }
}

fn with_conn<T>(state: &State<DbState>, f: impl FnOnce(&Connection) -> Result<T, String>) -> Result<T, String> {
  let guard = state.0.lock().map_err(|_| "数据库状态锁不可用")?;
  let conn = guard.as_ref().ok_or("数据库未打开（后端未就绪）")?;
  f(conn)
}

#[tauri::command]
pub fn db_probe(app: AppHandle) -> Result<Json, String> {
  let path = db_path(&app)?;
  Ok(json!({ "exists": path.exists(), "path": path.to_string_lossy() }))
}

#[tauri::command]
pub fn db_open(app: AppHandle, state: State<DbState>, owner: State<TxOwner>) -> Result<Json, String> {
  let path = db_path(&app)?;
  // 幂等：连接已在（其他窗口先开）直接返回现状，不换连接——四个窗口启动各调一次
  // db_open，无条件覆盖会让 db_begin/db_commit 跨命令期间 A 窗的连接被 B 窗换掉
  // （事务丢失级竞态，2026-11-15 外部研读报告 §4.4）；db_destroy 置 None 后可正常重开
  {
    let guard = state.0.lock().map_err(|_| "数据库状态锁不可用")?;
    if guard.is_some() {
      let started: i64 = guard
        .as_ref()
        .unwrap()
        .query_row("SELECT COUNT(*) FROM meta WHERE key = 'migration_started'", [], |r| r.get(0))
        .unwrap_or(0);
      let complete: i64 = guard
        .as_ref()
        .unwrap()
        .query_row("SELECT COUNT(*) FROM meta WHERE key = 'migration_complete'", [], |r| r.get(0))
        .unwrap_or(0);
      return Ok(json!({
        "fresh": false,
        "incompleteMigration": started > 0 && complete == 0,
        "path": path.to_string_lossy(),
      }));
    }
  }
  let fresh = !path.exists();
  let conn = open_conn(&path)?;
  let started: i64 = conn
    .query_row("SELECT COUNT(*) FROM meta WHERE key = 'migration_started'", [], |r| r.get(0))
    .map_err(|e| e.to_string())?;
  let complete: i64 = conn
    .query_row("SELECT COUNT(*) FROM meta WHERE key = 'migration_complete'", [], |r| r.get(0))
    .map_err(|e| e.to_string())?;
  *state.0.lock().map_err(|_| "数据库状态锁不可用")? = Some(conn);
  // 新连接无在途事务，属主一并复位（db_destroy 后重开路径）
  *owner.0.lock().map_err(|_| "状态锁不可用")? = None;
  Ok(json!({
    "fresh": fresh,
    "incompleteMigration": started > 0 && complete == 0,
    "path": path.to_string_lossy(),
  }))
}

#[tauri::command]
pub fn db_select(state: State<DbState>, sql: String, params: Vec<Json>) -> Result<Vec<Json>, String> {
  with_conn(&state, |conn| {
    let mut stmt = conn.prepare(&sql).map_err(|e| format!("SQL 准备失败：{}", e))?;
    let col_names: Vec<String> = stmt.column_names().map(|c| c.to_string()).collect();
    let mut rows = stmt
      .query(rusqlite::params_from_iter(params.iter().map(json_to_sql)))
      .map_err(|e| format!("SQL 执行失败：{}", e))?;
    let mut out: Vec<Json> = Vec::new();
    while let Some(row) = rows.next().map_err(|e| e.to_string())? {
      let mut obj = Map::new();
      for (i, name) in col_names.iter().enumerate() {
        let v: SqlValue = row.get(i).map_err(|e| e.to_string())?;
        obj.insert(name.clone(), sql_to_json(v));
      }
      out.push(Json::Object(obj));
    }
    Ok(out)
  })
}

#[tauri::command]
pub fn db_write(state: State<DbState>, owner: State<TxOwner>, window: tauri::WebviewWindow, ops: Vec<Json>) -> Result<Json, String> {
  let caller = window.label().to_string();
  with_conn(&state, |conn| {
    let in_tx = !conn.is_autocommit();
    if in_tx {
      // 事务期内他窗写入此前会静默并入持锁窗的事务（A 回滚连带丢弃 B 的写入）——快败
      tx_guard(&*owner.0.lock().map_err(|_| "状态锁不可用")?, &caller, false)?;
    } else {
      conn.execute_batch("BEGIN IMMEDIATE").map_err(|e| format!("开启事务失败：{}", e))?;
      *owner.0.lock().map_err(|_| "状态锁不可用")? = Some(caller.clone());
    }
    let mut puts = 0i64;
    let mut dels = 0i64;
    for op in &ops {
      let kind = op.get("kind").and_then(|v| v.as_str()).unwrap_or("").to_string();
      match apply_write_op(conn, op) {
        Ok(()) => match kind.as_str() {
          "put" => puts += 1,
          "del" => dels += 1,
          _ => {}
        },
        Err(e) => {
          if !in_tx {
            let _ = conn.execute_batch("ROLLBACK");
            *owner.0.lock().map_err(|_| "状态锁不可用")? = None;
          }
          return Err(e);
        }
      }
    }
    if !in_tx {
      if let Err(e) = conn.execute_batch("COMMIT") {
        let _ = conn.execute_batch("ROLLBACK");
        if let Ok(mut o) = owner.0.lock() {
          *o = None;
        }
        return Err(format!("事务提交失败：{}", e));
      }
      if let Ok(mut o) = owner.0.lock() {
        *o = None;
      }
    }
    Ok(json!({ "puts": puts, "dels": dels }))
  })
}

#[tauri::command]
pub fn db_exec(state: State<DbState>, sql: String, params: Vec<Json>) -> Result<u64, String> {
  with_conn(&state, |conn| {
    let n = conn
      .execute(&sql, rusqlite::params_from_iter(params.iter().map(json_to_sql)))
      .map_err(|e| format!("SQL 执行失败：{}", e))?;
    Ok(n as u64)
  })
}

#[tauri::command]
pub fn db_begin(state: State<DbState>, owner: State<TxOwner>, window: tauri::WebviewWindow) -> Result<(), String> {
  let caller = window.label().to_string();
  with_conn(&state, |conn| {
    if !conn.is_autocommit() {
      // 已在事务中：同窗嵌套并入外层；异窗一律拒绝（此前会静默并入他窗事务）
      return tx_guard(&*owner.0.lock().map_err(|_| "状态锁不可用")?, &caller, false);
    }
    conn.execute_batch("BEGIN IMMEDIATE").map_err(|e| format!("开启事务失败：{}", e))?;
    *owner.0.lock().map_err(|_| "状态锁不可用")? = Some(caller);
    Ok(())
  })
}

#[tauri::command]
pub fn db_commit(state: State<DbState>, owner: State<TxOwner>, window: tauri::WebviewWindow) -> Result<(), String> {
  let caller = window.label().to_string();
  with_conn(&state, |conn| {
    if conn.is_autocommit() {
      return Ok(());
    }
    tx_guard(&*owner.0.lock().map_err(|_| "状态锁不可用")?, &caller, false)?;
    conn.execute_batch("COMMIT").map_err(|e| format!("提交事务失败：{}", e))?;
    *owner.0.lock().map_err(|_| "状态锁不可用")? = None;
    Ok(())
  })
}

#[tauri::command]
pub fn db_rollback(state: State<DbState>, owner: State<TxOwner>, window: tauri::WebviewWindow) -> Result<(), String> {
  let caller = window.label().to_string();
  with_conn(&state, |conn| {
    if conn.is_autocommit() {
      return Ok(());
    }
    // 他窗无权回滚本窗事务——此前 B 窗的 rollback 会连带丢弃 A 窗事务里已确认的写入
    tx_guard(&*owner.0.lock().map_err(|_| "状态锁不可用")?, &caller, false)?;
    conn.execute_batch("ROLLBACK").map_err(|e| format!("回滚事务失败：{}", e))?;
    *owner.0.lock().map_err(|_| "状态锁不可用")? = None;
    Ok(())
  })
}

/// 关闭连接并删除库文件（含 WAL 伴生文件）——迁移中断恢复用（08 §R9）
#[tauri::command]
pub fn db_destroy(app: AppHandle, state: State<DbState>, owner: State<TxOwner>) -> Result<(), String> {
  if let Ok(mut guard) = state.0.lock() {
    *guard = None;
  }
  if let Ok(mut o) = owner.0.lock() {
    *o = None;
  }
  let path = db_path(&app)?;
  let base = path.to_string_lossy().to_string();
  for suffix in ["", "-wal", "-shm"] {
    let p = PathBuf::from(format!("{}{}", base, suffix));
    if p.exists() {
      std::fs::remove_file(&p).map_err(|e| format!("删除 {} 失败：{}", p.to_string_lossy(), e))?;
    }
  }
  Ok(())
}

/// 迁移分批写入：一批 500 行内在一个事务内完成（INSERT OR REPLACE，重跑安全）
#[tauri::command]
pub fn db_migrate_batch(state: State<DbState>, table: String, rows: Vec<Json>) -> Result<i64, String> {
  let n_rows = rows.len();
  let started = std::time::Instant::now();
  let result = with_conn(&state, |conn| {
    if !conn.is_autocommit() {
      return Err("迁移期间不应有其他事务".to_string());
    }
    conn.execute_batch("BEGIN IMMEDIATE").map_err(|e| format!("开启事务失败：{}", e))?;
    let mut n: i64 = 0;
    for row in &rows {
      let op = json!({ "kind": "put", "table": table, "record": row });
      match apply_write_op(conn, &op) {
        Ok(()) => n += 1,
        Err(e) => {
          let _ = conn.execute_batch("ROLLBACK");
          return Err(format!("迁移表 {} 失败：{}", table, e));
        }
      }
    }
    conn.execute_batch("COMMIT").map_err(|e| {
      let _ = conn.execute_batch("ROLLBACK");
      format!("迁移事务提交失败：{}", e)
    })?;
    Ok(n)
  });
  // 迁移关键流程落盘（复盘 3.49）：发布版有日志，偶发挂起/失败才有取证能力
  log::info!(
    "migrate_batch table={} rows={} took_ms={} ok={}",
    table,
    n_rows,
    started.elapsed().as_millis(),
    result.is_ok()
  );
  result
}

/// 迁移收尾对账：返回全部表的行数（JS 侧与来源逐一核对）
#[tauri::command]
pub fn db_migrate_finish(state: State<DbState>) -> Result<Json, String> {
  let result = with_conn(&state, |conn| {
    let tables = [
      "notes", "sources", "items", "tasks", "goals", "reviews", "actions", "insights",
      "snapshots", "blocks", "profiles", "caseFiles", "aiCache", "errorLog", "kv",
    ];
    let mut counts = Map::new();
    for t in tables {
      let n: i64 = conn
        .query_row(&format!("SELECT COUNT(*) FROM \"{}\"", t), [], |r| r.get(0))
        .map_err(|e| format!("统计表 {} 失败：{}", t, e))?;
      counts.insert(t.to_string(), json!(n));
    }
    Ok(Json::Object(counts))
  });
  if let Ok(Json::Object(ref counts)) = result {
    log::info!("migrate_finish 对账行数 {:?}", counts);
  }
  result
}

/// 表 → 索引列清单（JS 侧建表写入用；与 Rust DDL 单一事实同源）
#[tauri::command]
pub fn db_columns() -> Result<Json, String> {
  let tables = [
    "notes", "sources", "items", "reviews", "actions", "insights", "tasks", "goals",
    "snapshots", "blocks", "profiles", "caseFiles", "aiCache", "errorLog", "meta", "kv",
  ];
  let mut m = Map::new();
  for t in tables {
    m.insert(t.to_string(), json!(columns(t)));
  }
  Ok(json!({ "columns": m, "keyFields": { "meta": "key", "kv": "key" } }))
}

#[cfg(test)]
mod tests {
  use super::{init_fts, init_notes_fts, tx_guard};
  use rusqlite::Connection;

  #[test]
  fn fts_trigram_中文子串匹配与触发器同步() {
    let conn = Connection::open_in_memory().unwrap();
    conn
      .execute_batch(
        "CREATE TABLE meta (key TEXT PRIMARY KEY, payload TEXT NOT NULL);
         CREATE TABLE items (id TEXT PRIMARY KEY, payload TEXT NOT NULL);
         CREATE TABLE notes (id TEXT PRIMARY KEY, payload TEXT NOT NULL);",
      )
      .unwrap();
    init_fts(&conn).unwrap();
    init_fts(&conn).unwrap(); // 二次调用：结构版本化幂等（不重复回填不重建）
    // 速记 FTS（知识库批·任务 2）：INSERT 触发器 + 中文子串 + UPDATE/DELETE 同步 + 幂等
    init_notes_fts(&conn).unwrap();
    init_notes_fts(&conn).unwrap(); // 二次调用幂等（notes_fts_ver 标记在位不重复回填）
    conn
      .execute(
        "INSERT INTO notes (id, payload) VALUES (?1, ?2)",
        rusqlite::params!["note_1", r#"{"title":"项目复盘想法","body":"正文提到独立开发的工作流"}"#],
      )
      .unwrap();
    let note_hit: i64 = conn
      .query_row(
        "SELECT COUNT(*) FROM notes_fts WHERE notes_fts MATCH ?",
        [rusqlite::params!["\"独立开\""][0]],
        |r| r.get(0),
      )
      .unwrap();
    assert!(note_hit >= 1, "速记 trigram 子串匹配失败：命中 {note_hit} 条");
    conn
      .execute(
        "UPDATE notes SET payload = ?1 WHERE id = 'note_1'",
        rusqlite::params![r#"{"title":"改名后的速记","body":"换成了别的内容"}"#],
      )
      .unwrap();
    let note_gone: i64 = conn
      .query_row(
        "SELECT COUNT(*) FROM notes_fts WHERE notes_fts MATCH ?",
        [rusqlite::params!["\"独立开\""][0]],
        |r| r.get(0),
      )
      .unwrap();
    assert_eq!(note_gone, 0, "速记 UPDATE 后旧词应被重新索引掉");
    // 灌三条（走 INSERT 触发器：title/summary/content 由 payload 提取）
    for (id, kw) in [("itm_1", "独立开发"), ("itm_2", "融资动态"), ("itm_3", "AI 应用工具")] {
      conn
        .execute(
          "INSERT INTO items (id, payload) VALUES (?1, ?2)",
          rusqlite::params![id, format!(r#"{{"title":"关于{}的报告","summary":"s","content":"正文提到{}与细节"}}"#, kw, kw)],
        )
        .unwrap();
    }
    // 中文子串匹配（trigram 最小 3 字符；「独立开」是 itm_1 标题与正文的子串——
    // 2 字符查询不走 FTS（前端接线时短词回落原路径），此处验证 ≥3 字形态）
    let n: i64 = conn
      .query_row(
        "SELECT COUNT(*) FROM items_fts WHERE items_fts MATCH ?",
        [rusqlite::params!["\"独立开\""][0]],
        |r| r.get(0),
      )
      .unwrap();
    assert!(n >= 1, "trigram 子串匹配失败：命中 {n} 条");
    // UPDATE 触发器：改 payload 后旧词消失、新词命中
    conn
      .execute(
        "UPDATE items SET payload = ?1 WHERE id = 'itm_1'",
        rusqlite::params![r#"{"title":"改名为融资研究报告","summary":"s","content":""}"#],
      )
      .unwrap();
    let after: i64 = conn
      .query_row(
        "SELECT COUNT(*) FROM items_fts WHERE items_fts MATCH ?",
        [rusqlite::params!["\"独立开\""][0]],
        |r| r.get(0),
      )
      .unwrap();
    assert_eq!(after, 0, "UPDATE 后旧词应被重新索引掉");
    // DELETE 触发器
    conn.execute("DELETE FROM items WHERE id = 'itm_2'", []).unwrap();
    let gone: i64 = conn
      .query_row("SELECT COUNT(*) FROM items_fts WHERE item_id = 'itm_2'", [], |r| r.get(0))
      .unwrap();
    assert_eq!(gone, 0, "DELETE 后 FTS 行应同步删除");
    // 结构版本化幂等：二次调用不重建（fts_ver 标记在位）
    let marked: i64 = conn
      .query_row("SELECT COUNT(*) FROM meta WHERE key = 'fts_ver'", [], |r| r.get(0))
      .unwrap();
    assert_eq!(marked, 1);
  }

  #[test]
  fn 属主缺失一律拒绝_防止旧状态放行() {
    assert!(tx_guard(&None, "main", false).is_err());
  }

  #[test]
  fn 事务期内异窗写入被拒() {
    // 此前该场景静默并入持锁窗事务（A 回滚连带丢弃 B 的写入）——现在必须报错
    assert!(tx_guard(&Some("main".into()), "palette", false).is_err());
  }

  #[test]
  fn 自动提交态不设防_常规并发写不受影响() {
    assert!(tx_guard(&None, "main", true).is_ok());
    assert!(tx_guard(&Some("palette".into()), "main", true).is_ok());
  }
}
