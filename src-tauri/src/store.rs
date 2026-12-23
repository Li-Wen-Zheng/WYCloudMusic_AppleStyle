//! Portable, account-separated listening history & queue snapshots.
//! Uses a persistent WAL SQLite connection with cached prepared statements.
use parking_lot::Mutex;
use rusqlite::{params, Connection, OptionalExtension, Result};
use serde_json::{json, Value};
use std::sync::LazyLock;

static DB: LazyLock<Mutex<Option<Connection>>> = LazyLock::new(|| Mutex::new(None));

fn init_db(db: &Connection) -> Result<()> {
    db.busy_timeout(std::time::Duration::from_secs(2))?;
    db.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA synchronous = NORMAL;
         PRAGMA temp_store = MEMORY;
         PRAGMA cache_size = -4000;
         CREATE TABLE IF NOT EXISTS history(
             seq INTEGER PRIMARY KEY, uid INTEGER NOT NULL, track TEXT NOT NULL, song TEXT NOT NULL);
         CREATE INDEX IF NOT EXISTS by_owner ON history(uid, seq);
         CREATE TABLE IF NOT EXISTS imported(uid INTEGER PRIMARY KEY);
         CREATE TABLE IF NOT EXISTS plays(uid INTEGER, track TEXT, count INTEGER NOT NULL, PRIMARY KEY(uid,track));
         CREATE TABLE IF NOT EXISTS songs(key TEXT PRIMARY KEY, info TEXT, offset_ms INTEGER DEFAULT 0);
         CREATE TABLE IF NOT EXISTS snapshots(name TEXT PRIMARY KEY, data TEXT NOT NULL);",
    )
}

fn run(db: &mut Connection, req: &Value) -> Result<Value> {
    let uid = req["uid"].as_i64().unwrap_or(0);
    let action = req["action"].as_str().unwrap_or("");
    let mut result = json!({"ok":true});
    if action == "song" {
        let Some(key) = req["key"]
            .as_str()
            .filter(|k| !k.is_empty() && k.len() <= 2048)
        else {
            return Ok(json!({"ok":false}));
        };
        if let Some(info) = req["info"].as_object() {
            let mut stmt = db.prepare_cached(
                "INSERT INTO songs(key,info) VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET info=excluded.info",
            )?;
            stmt.execute(params![key, Value::Object(info.clone()).to_string()])?;
        }
        if let Some(ms) = req["offset"].as_i64() {
            let mut stmt = db.prepare_cached(
                "INSERT INTO songs(key,offset_ms) VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET offset_ms=excluded.offset_ms",
            )?;
            stmt.execute(params![key, ms.clamp(-5000, 5000)])?;
        }
        let mut stmt = db.prepare_cached("SELECT offset_ms FROM songs WHERE key=?1")?;
        let offset = stmt
            .query_row([key], |r| r.get::<_, i64>(0))
            .optional()?
            .unwrap_or_default();
        return Ok(json!({"ok":true,"offset":offset}));
    }
    if action == "queue" {
        let name = match req["key"].as_str() {
            Some(k @ ("saved" | "auto" | "auto_state")) => k,
            _ => return Ok(json!({"ok":false})),
        };
        if let Some(data) = req.get("data") {
            if data.is_null() {
                let mut del = db.prepare_cached("DELETE FROM snapshots WHERE name=?1")?;
                del.execute([name])?;
                if name == "auto" {
                    del.execute(["auto_state"])?;
                }
            } else {
                let mut ins = db.prepare_cached("INSERT OR REPLACE INTO snapshots VALUES(?1,?2)")?;
                ins.execute(params![name, data.to_string()])?;
                if name == "auto" {
                    let mut del = db.prepare_cached("DELETE FROM snapshots WHERE name=?1")?;
                    del.execute(["auto_state"])?;
                }
            }
        } else {
            let mut get = db.prepare_cached("SELECT data FROM snapshots WHERE name=?1")?;
            if let Some(raw) = get.query_row([name], |r| r.get::<_, String>(0)).optional()? {
                let mut val: Value = serde_json::from_str(&raw).unwrap_or(Value::Null);
                if name == "auto" {
                    if let Some(state_raw) = get
                        .query_row(["auto_state"], |r| r.get::<_, String>(0))
                        .optional()?
                    {
                        if let Ok(state_val) = serde_json::from_str::<Value>(&state_raw) {
                            if let (Some(obj), Some(st)) = (val.as_object_mut(), state_val.as_object()) {
                                if obj.get("inBrowser") == Some(&Value::Bool(true)) {
                                    obj.insert("_state".into(), Value::Object(st.clone()));
                                } else {
                                    for (k, v) in st {
                                        obj.insert(k.clone(), v.clone());
                                    }
                                }
                            }
                        }
                    }
                }
                result["data"] = val;
            }
        }
        return Ok(result);
    }
    let tx = db.transaction()?;
    match action {
        "history" | "record" => {
            let first = tx
                .prepare_cached("INSERT OR IGNORE INTO imported VALUES(?1)")?
                .execute([uid])?
                == 1;
            let insert = |song: &Value| -> Result<()> {
                if !song.is_object() {
                    return Ok(());
                }
                let key = if song["isLocal"] == true {
                    json!(["local", song["title"], song["fileSize"]]).to_string()
                } else {
                    song["id"].to_string()
                };
                tx.prepare_cached("INSERT INTO history(uid,track,song) VALUES(?1,?2,?3)")?
                    .execute(params![uid, key, song.to_string()])?;
                tx.prepare_cached(
                    "INSERT INTO plays VALUES(?1,?2,1) ON CONFLICT(uid,track) DO UPDATE SET count=count+1",
                )?
                .execute(params![uid, key])?;
                Ok(())
            };
            if first {
                for song in req["legacy"]
                    .as_array()
                    .map(Vec::as_slice)
                    .unwrap_or_default()
                    .iter()
                    .take(1000)
                    .rev()
                {
                    insert(song)?;
                }
            }
            if action == "record" {
                insert(&req["song"])?;
            }
            tx.prepare_cached(
                "DELETE FROM history WHERE uid=?1 AND seq <= (SELECT seq FROM history WHERE uid=?1 ORDER BY seq DESC LIMIT 1 OFFSET 1000)",
            )?
            .execute([uid])?;
            if action == "history" {
                let mut stmt = tx.prepare_cached(
                    "SELECT h.song,p.count FROM history h JOIN plays p USING(uid,track) WHERE uid=?1 ORDER BY seq DESC",
                )?;
                let rows = stmt.query_map([uid], |r| {
                    let mut song: Value =
                        serde_json::from_str(&r.get::<_, String>(0)?).unwrap_or(json!({}));
                    song["playCount"] = json!(r.get::<_, i64>(1)?);
                    Ok(song)
                })?;
                result["songs"] = json!(rows.collect::<Result<Vec<Value>>>()?);
            }
        }
        "clear" => {
            tx.prepare_cached("INSERT OR IGNORE INTO imported VALUES(?1)")?
                .execute([uid])?;
            tx.prepare_cached("DELETE FROM history WHERE uid=?1")?
                .execute([uid])?;
            tx.prepare_cached("DELETE FROM plays WHERE uid=?1")?
                .execute([uid])?;
        }
        _ => return Ok(json!({"ok":false})),
    }
    tx.commit()?;
    Ok(result)
}

pub fn command(req: &Value) -> Value {
    let mut guard = DB.lock();
    if guard.is_none() {
        let path = crate::cache::app_data_dir().join("library.sqlite3");
        match Connection::open(path).and_then(|db| {
            init_db(&db)?;
            Ok(db)
        }) {
            Ok(db) => *guard = Some(db),
            Err(_) => return json!({"ok":false,"error":"资料库读写失败"}),
        }
    }
    let db = guard.as_mut().unwrap();
    match run(db, req) {
        Ok(v) => v,
        Err(_) => {
            *guard = None;
            json!({"ok":false,"error":"资料库读写失败"})
        }
    }
}

pub fn checkpoint() {
    if let Some(mut guard) = DB.try_lock() {
        if let Some(db) = guard.as_ref() {
            let _ = db.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
        }
        *guard = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn migration_scope_and_clear() {
        let mut db = Connection::open_in_memory().unwrap();
        init_db(&db).unwrap();
        let mut call = |v: Value| run(&mut db, &v).unwrap();
        call(json!({"action":"song","key":"file-A","offset":-450}));
        assert_eq!(
            call(json!({"action":"song","key":"file-A","info":{"title":"new"}}))["offset"],
            -450
        );
        assert_eq!(call(json!({"action":"song","key":"file-B"}))["offset"], 0);
        let read = json!({"uid":7,"action":"history","legacy":[{"id":3}]});
        assert_eq!(call(read.clone())["songs"][0]["playCount"], 1);
        call(json!({"uid":7,"action":"record","song":{"id":3}}));
        assert_eq!(call(read.clone())["songs"][0]["playCount"], 2);
        assert_eq!(
            call(json!({"uid":8,"action":"history"}))["songs"],
            json!([])
        );
        call(json!({"uid":7,"action":"clear"}));
        assert_eq!(call(read)["songs"], json!([]));
        call(json!({"action":"queue","key":"auto","data":{"tracks":[{"id":9}],"index":4,"time":10}}));
        call(json!({"action":"queue","key":"auto_state","data":{"index":7,"time":42,"volume":0.5}}));
        let merged = call(json!({"action":"queue","key":"auto"}));
        assert_eq!(merged["data"]["index"], 7);
        assert_eq!(merged["data"]["time"], 42);
        assert_eq!(merged["data"]["tracks"][0]["id"], 9);
        // Full auto write clears stale auto_state
        call(json!({"action":"queue","key":"auto","data":{"tracks":[{"id":1}],"index":0}}));
        assert_eq!(call(json!({"action":"queue","key":"auto"}))["data"]["index"], 0);
    }
}
