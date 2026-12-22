//! Portable config & 3-tier local disk cache manager (audio / images / meta).
//! 100% compatible with the Python v1 client (`data/client_config.json` & `cache/`).

use parking_lot::RwLock;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha1::{Digest, Sha1};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

const DEFAULT_CUSTOM_CSS: &str = "/* 自定义皮肤覆写文件 (custom.css)\n * 在这里写任何 CSS，点击设置中的「重新加载」或按 Ctrl+R 即可实时刷新界面！\n * 示例：\n * :root { --accent-red: #ff2d55; }\n */\n";

pub fn app_root() -> PathBuf {
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            return dir.to_path_buf();
        }
    }
    std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."))
}

pub fn is_writable_dir(path: &Path) -> bool {
    if fs::create_dir_all(path).is_err() {
        return false;
    }
    let probe = path.join(".write_probe");
    if fs::write(&probe, b"ok").is_ok() {
        let _ = fs::remove_file(&probe);
        true
    } else {
        false
    }
}

pub fn app_data_dir() -> PathBuf {
    let portable = app_root().join("data");
    if is_writable_dir(&portable) {
        return portable;
    }
    let base = std::env::var("APPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("."))
        .join("AppleNeteaseMusic");
    let _ = fs::create_dir_all(&base);
    base
}

pub fn default_cache_dir() -> PathBuf {
    let portable = app_root().join("cache");
    if is_writable_dir(&portable) {
        return portable;
    }
    let fb = app_data_dir().join("cache");
    let _ = fs::create_dir_all(&fb);
    fb
}

pub fn custom_css_path() -> PathBuf {
    let root_css = app_root().join("custom.css");
    if !root_css.exists() {
        let _ = fs::write(&root_css, DEFAULT_CUSTOM_CSS);
    }
    if root_css.exists() {
        return root_css;
    }
    let data_css = app_data_dir().join("custom.css");
    if !data_css.exists() {
        let _ = fs::write(&data_css, DEFAULT_CUSTOM_CSS);
    }
    data_css
}

pub fn unix_now() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs_f64())
        .unwrap_or(0.0)
}

pub fn detect_image_ctype(data: &[u8], fallback: &str) -> &'static str {
    if data.starts_with(b"\xff\xd8\xff") {
        return "image/jpeg";
    }
    if data.starts_with(b"\x89PNG\r\n\x1a\n") {
        return "image/png";
    }
    if data.len() >= 12 && data.starts_with(b"RIFF") && &data[8..12] == b"WEBP" {
        return "image/webp";
    }
    if data.starts_with(b"GIF87a") || data.starts_with(b"GIF89a") {
        return "image/gif";
    }
    match fallback.to_ascii_lowercase().split(';').next().unwrap_or("") {
        "image/png" => "image/png",
        "image/webp" => "image/webp",
        "image/gif" => "image/gif",
        _ => "image/jpeg",
    }
}

pub fn audio_ext_for(ctype: &str, url: &str) -> &'static str {
    let base = ctype.split(';').next().unwrap_or("").trim().to_ascii_lowercase();
    match base.as_str() {
        "audio/flac" | "audio/x-flac" => ".flac",
        "audio/mpeg" | "audio/mp3" => ".mp3",
        "audio/mp4" | "audio/x-m4a" => ".m4a",
        "audio/aac" => ".aac",
        "audio/ogg" => ".ogg",
        "audio/wav" | "audio/x-wav" => ".wav",
        _ => {
            let low = url.split('?').next().unwrap_or("").to_ascii_lowercase();
            for ext in [".flac", ".m4a", ".mp3", ".aac", ".ogg", ".wav"] {
                if low.ends_with(ext) {
                    return ext;
                }
            }
            ".mp3"
        }
    }
}

pub fn audio_ctype_for_path(path: &Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase().as_str() {
        "flac" => "audio/flac",
        "m4a" => "audio/mp4",
        "aac" => "audio/aac",
        "ogg" => "audio/ogg",
        "wav" => "audio/wav",
        _ => "audio/mpeg",
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(default)]
pub struct WindowGeom {
    pub width: i32,
    pub height: i32,
    pub x: Option<i32>,
    pub y: Option<i32>,
    pub maximized: bool,
}

impl Default for WindowGeom {
    fn default() -> Self {
        Self {
            width: 1280,
            height: 800,
            x: None,
            y: None,
            maximized: false,
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(default, rename_all = "camelCase")]
pub struct ClientConfig {
    pub cache_dir: String,
    #[serde(rename = "cacheMaxMB")]
    pub cache_max_mb: u64,
    pub cache_audio: bool,
    pub cache_images: bool,
    pub cache_lyrics: bool,
    pub preload_next: bool,
    pub close_behavior: String,
    pub remember_playback: bool,
    pub perf_mode: String,
    pub window: WindowGeom,
}

impl Default for ClientConfig {
    fn default() -> Self {
        Self {
            cache_dir: String::new(),
            cache_max_mb: 1024,
            cache_audio: true,
            cache_images: true,
            cache_lyrics: true,
            preload_next: true,
            close_behavior: "tray".to_string(),
            remember_playback: true,
            perf_mode: "balanced".to_string(),
            window: WindowGeom::default(),
        }
    }
}

struct Inner {
    config: ClientConfig,
    cache_dir: PathBuf,
    stats_cache: Option<(Instant, Value)>,
}

#[derive(Clone)]
pub struct CacheManager {
    config_file: PathBuf,
    inner: Arc<RwLock<Inner>>,
    evict_running: Arc<AtomicBool>,
}

impl CacheManager {
    pub fn new() -> Self {
        let data = app_data_dir();
        let config_file = data.join("client_config.json");
        let mut cfg = fs::read_to_string(&config_file)
            .ok()
            .and_then(|t| serde_json::from_str::<ClientConfig>(&t).ok())
            .unwrap_or_default();
        if cfg.close_behavior != "tray" && cfg.close_behavior != "exit" {
            cfg.close_behavior = "tray".into();
        }
        if !matches!(cfg.perf_mode.as_str(), "ultra" | "balanced" | "cinema") {
            cfg.perf_mode = "balanced".into();
        }
        cfg.window.width = cfg.window.width.clamp(920, 3840);
        cfg.window.height = cfg.window.height.clamp(620, 2160);

        let cache_dir = Self::resolve_cache_dir(&cfg.cache_dir);
        Self::ensure_subdirs(&cache_dir);
        Self::cleanup_stale_parts(&cache_dir);

        Self {
            config_file,
            inner: Arc::new(RwLock::new(Inner {
                config: cfg,
                cache_dir,
                stats_cache: None,
            })),
            evict_running: Arc::new(AtomicBool::new(false)),
        }
    }

    fn save_config_locked(&self, cfg: &ClientConfig) {
        let tmp = self.config_file.with_extension("tmp");
        if let Ok(json_s) = serde_json::to_string_pretty(cfg) {
            if fs::write(&tmp, json_s).is_ok() {
                let _ = fs::rename(&tmp, &self.config_file);
            }
        }
    }

    fn resolve_cache_dir(raw: &str) -> PathBuf {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            let p = PathBuf::from(trimmed);
            if is_writable_dir(&p) {
                return clean_path(p);
            }
        }
        clean_path(default_cache_dir())
    }

    fn ensure_subdirs(base: &Path) {
        for sub in ["audio", "images", "meta"] {
            let _ = fs::create_dir_all(base.join(sub));
        }
    }

    fn cleanup_stale_parts(base: &Path) {
        let now = SystemTime::now();
        for sub in ["audio", "images", "meta"] {
            if let Ok(rd) = fs::read_dir(base.join(sub)) {
                for entry in rd.flatten() {
                    if entry.file_name().to_string_lossy().contains(".part") {
                        if let Ok(meta) = entry.metadata() {
                            if let Ok(modified) = meta.modified() {
                                if now.duration_since(modified).map(|d| d.as_secs() > 300).unwrap_or(false) {
                                    let _ = fs::remove_file(entry.path());
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    pub fn config(&self) -> ClientConfig {
        self.inner.read().config.clone()
    }

    pub fn cache_dir(&self) -> PathBuf {
        self.inner.read().cache_dir.clone()
    }

    pub fn config_json(&self) -> Value {
        let (cfg, dir) = {
            let g = self.inner.read();
            (g.config.clone(), g.cache_dir.clone())
        };
        let mut val = serde_json::to_value(&cfg).unwrap_or_else(|_| json!({}));
        if let Some(obj) = val.as_object_mut() {
            obj.insert("resolvedCacheDir".into(), json!(clean_path(dir).to_string_lossy()));
            obj.insert("defaultCacheDir".into(), json!(clean_path(default_cache_dir()).to_string_lossy()));
            obj.insert("dataDir".into(), json!(clean_path(app_data_dir()).to_string_lossy()));
            obj.insert("appRoot".into(), json!(clean_path(app_root()).to_string_lossy()));
        }
        val
    }

    pub fn update_config_patch(&self, patch: &Value) -> Result<Value, String> {
        {
            let mut g = self.inner.write();
            let migrate = patch.get("migrateCache").and_then(|v| v.as_bool()).unwrap_or(false);
            if patch.get("resetCacheDir").and_then(|v| v.as_bool()).unwrap_or(false) {
                let target = clean_path(default_cache_dir());
                Self::change_dir_locked(&mut g, target, migrate, String::new());
            } else if let Some(cd) = patch.get("cacheDir") {
                let raw = cd.as_str().unwrap_or("").trim();
                if raw.is_empty() {
                    let target = clean_path(default_cache_dir());
                    Self::change_dir_locked(&mut g, target, migrate, String::new());
                } else {
                    let p = PathBuf::from(raw);
                    if !is_writable_dir(&p) {
                        return Err(format!("无法写入该目录：{}", raw));
                    }
                    let target = clean_path(p);
                    let store = target.to_string_lossy().to_string();
                    Self::change_dir_locked(&mut g, target, migrate, store);
                }
            }
            if let Some(mb) = patch.get("cacheMaxMB").and_then(|v| v.as_u64()) {
                g.config.cache_max_mb = mb;
            }
            if let Some(b) = patch.get("cacheAudio").and_then(|v| v.as_bool()) {
                g.config.cache_audio = b;
            }
            if let Some(b) = patch.get("cacheImages").and_then(|v| v.as_bool()) {
                g.config.cache_images = b;
            }
            if let Some(b) = patch.get("cacheLyrics").and_then(|v| v.as_bool()) {
                g.config.cache_lyrics = b;
            }
            if let Some(b) = patch.get("preloadNext").and_then(|v| v.as_bool()) {
                g.config.preload_next = b;
            }
            if let Some(b) = patch.get("rememberPlayback").and_then(|v| v.as_bool()) {
                g.config.remember_playback = b;
            }
            if let Some(cb) = patch.get("closeBehavior").and_then(|v| v.as_str()) {
                if cb == "tray" || cb == "exit" {
                    g.config.close_behavior = cb.to_string();
                }
            }
            if let Some(pm) = patch.get("perfMode").and_then(|v| v.as_str()) {
                if matches!(pm, "ultra" | "balanced" | "cinema") {
                    g.config.perf_mode = pm.to_string();
                }
            }
            if let Some(wobj) = patch.get("window").and_then(|v| v.as_object()) {
                if let Some(w) = wobj.get("width").and_then(|v| v.as_i64()) {
                    g.config.window.width = (w as i32).clamp(920, 3840);
                }
                if let Some(h) = wobj.get("height").and_then(|v| v.as_i64()) {
                    g.config.window.height = (h as i32).clamp(620, 2160);
                }
                if let Some(x) = wobj.get("x") {
                    g.config.window.x = x.as_i64().map(|v| v as i32);
                }
                if let Some(y) = wobj.get("y") {
                    g.config.window.y = y.as_i64().map(|v| v as i32);
                }
                if let Some(m) = wobj.get("maximized").and_then(|v| v.as_bool()) {
                    g.config.window.maximized = m;
                }
            }
            let cfg_clone = g.config.clone();
            self.save_config_locked(&cfg_clone);
            g.stats_cache = None;
        }
        self.maybe_evict_async();
        Ok(self.config_json())
    }

    fn change_dir_locked(g: &mut Inner, target: PathBuf, migrate: bool, store_raw: String) {
        Self::ensure_subdirs(&target);
        let old = g.cache_dir.clone();
        if migrate && old != target && old.exists() {
            for sub in ["audio", "images", "meta"] {
                let sdir = old.join(sub);
                let ddir = target.join(sub);
                if let Ok(rd) = fs::read_dir(&sdir) {
                    for entry in rd.flatten() {
                        let name = entry.file_name();
                        if name.to_string_lossy().contains(".part") {
                            continue;
                        }
                        let dst = ddir.join(&name);
                        if !dst.exists() {
                            if fs::rename(entry.path(), &dst).is_err() {
                                if fs::copy(entry.path(), &dst).is_ok() {
                                    let _ = fs::remove_file(entry.path());
                                }
                            }
                        }
                    }
                }
            }
        }
        g.cache_dir = target;
        g.config.cache_dir = store_raw;
        g.stats_cache = None;
    }

    pub fn invalidate_stats(&self) {
        self.inner.write().stats_cache = None;
    }

    pub fn get_stats(&self, force: bool) -> Value {
        let (base, max_mb) = {
            let g = self.inner.read();
            if !force {
                if let Some((ts, ref st)) = g.stats_cache {
                    if ts.elapsed().as_secs() < 4 {
                        return st.clone();
                    }
                }
            }
            (g.cache_dir.clone(), g.config.cache_max_mb)
        };
        let scan = |sub: &str| -> (u64, u64) {
            let mut bytes = 0u64;
            let mut count = 0u64;
            if let Ok(rd) = fs::read_dir(base.join(sub)) {
                for e in rd.flatten() {
                    if e.file_name().to_string_lossy().contains(".part") {
                        continue;
                    }
                    if let Ok(m) = e.metadata() {
                        if m.is_file() {
                            bytes += m.len();
                            count += 1;
                        }
                    }
                }
            }
            (bytes, count)
        };
        let (audio_bytes, audio_count) = scan("audio");
        let (image_bytes, image_count) = scan("images");
        let (meta_bytes, meta_count) = scan("meta");
        let stats = json!({
            "cacheDir": clean_path(base).to_string_lossy(),
            "maxMB": max_mb,
            "audioBytes": audio_bytes,
            "audioCount": audio_count,
            "imageBytes": image_bytes,
            "imageCount": image_count,
            "metaBytes": meta_bytes,
            "metaCount": meta_count,
            "totalBytes": audio_bytes + image_bytes + meta_bytes,
            "totalFiles": audio_count + image_count + meta_count,
        });
        self.inner.write().stats_cache = Some((Instant::now(), stats.clone()));
        stats
    }

    pub fn clear_cache(&self, category: &str) -> Value {
        let base = self.cache_dir();
        let cats: Vec<&str> = if category == "all" {
            vec!["audio", "images", "meta"]
        } else {
            vec![category]
        };
        let mut removed = 0u64;
        for sub in cats {
            if !matches!(sub, "audio" | "images" | "meta") {
                continue;
            }
            if let Ok(rd) = fs::read_dir(base.join(sub)) {
                for e in rd.flatten() {
                    if fs::remove_file(e.path()).is_ok() {
                        removed += 1;
                    }
                }
            }
        }
        self.invalidate_stats();
        json!({
            "ok": true,
            "removed": removed,
            "stats": self.get_stats(true),
        })
    }

    pub fn maybe_evict_async(&self) {
        let (base, max_mb) = {
            let g = self.inner.read();
            (g.cache_dir.clone(), g.config.cache_max_mb)
        };
        if max_mb == 0 || self.evict_running.swap(true, Ordering::SeqCst) {
            return;
        }
        let flag = self.evict_running.clone();
        let mgr = self.clone();
        std::thread::spawn(move || {
            let cap = max_mb.saturating_mul(1024 * 1024);
            let mut entries: Vec<(SystemTime, u64, PathBuf)> = Vec::new();
            let mut total = 0u64;
            for sub in ["audio", "images", "meta"] {
                if let Ok(rd) = fs::read_dir(base.join(sub)) {
                    for e in rd.flatten() {
                        if e.file_name().to_string_lossy().contains(".part") {
                            continue;
                        }
                        if let Ok(m) = e.metadata() {
                            if m.is_file() {
                                total += m.len();
                                entries.push((m.modified().unwrap_or(UNIX_EPOCH), m.len(), e.path()));
                            }
                        }
                    }
                }
            }
            if total > cap {
                let target = (cap as f64 * 0.85) as u64;
                entries.sort_by_key(|e| e.0);
                for (_, sz, path) in entries {
                    if total <= target {
                        break;
                    }
                    if fs::remove_file(path).is_ok() {
                        total = total.saturating_sub(sz);
                    }
                }
                mgr.invalidate_stats();
            }
            flag.store(false, Ordering::SeqCst);
        });
    }

    fn image_path(&self, url: &str) -> PathBuf {
        let mut h = Sha1::new();
        h.update(url.as_bytes());
        self.cache_dir().join("images").join(format!("{}.img", hex::encode(h.finalize())))
    }

    pub fn get_image(&self, url: &str) -> Option<(Vec<u8>, &'static str)> {
        if !self.config().cache_images {
            return None;
        }
        let p = self.image_path(url);
        let data = fs::read(&p).ok()?;
        if data.is_empty() {
            return None;
        }
        let ctype = detect_image_ctype(&data, "image/jpeg");
        Some((data, ctype))
    }

    pub fn put_image(&self, url: &str, data: &[u8]) {
        if !self.config().cache_images || data.is_empty() || data.len() > 4 * 1024 * 1024 {
            return;
        }
        let p = self.image_path(url);
        if let Some(parent) = p.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let tmp = p.with_extension(format!("img.{}.part", std::process::id()));
        if fs::write(&tmp, data).is_ok() {
            let _ = fs::rename(&tmp, &p);
            self.invalidate_stats();
            self.maybe_evict_async();
        } else {
            let _ = fs::remove_file(&tmp);
        }
    }

    pub fn find_audio(&self, song_id: i64, level: &str) -> Option<PathBuf> {
        if song_id <= 0 || !self.config().cache_audio {
            return None;
        }
        let safe_lvl: String = level.chars().filter(|c| c.is_ascii_alphanumeric()).collect();
        let folder = self.cache_dir().join("audio");
        for ext in [".flac", ".m4a", ".mp3", ".aac", ".ogg", ".wav"] {
            let p = folder.join(format!("{}_{}{}", song_id, safe_lvl, ext));
            if let Ok(m) = fs::metadata(&p) {
                if m.is_file() && m.len() > 16384 {
                    return Some(p);
                }
            }
        }
        None
    }

    pub fn audio_target_path(&self, song_id: i64, level: &str, ctype: &str, url: &str) -> PathBuf {
        let safe_lvl: String = level.chars().filter(|c| c.is_ascii_alphanumeric()).collect();
        let ext = audio_ext_for(ctype, url);
        let folder = self.cache_dir().join("audio");
        let _ = fs::create_dir_all(&folder);
        folder.join(format!("{}_{}{}", song_id, safe_lvl, ext))
    }

    pub fn finalize_audio_part(&self, part: &Path, target: &Path) {
        if fs::metadata(part).map(|m| m.is_file() && m.len() > 16384).unwrap_or(false) {
            if fs::rename(part, target).is_ok() {
                self.invalidate_stats();
                self.maybe_evict_async();
                return;
            }
        }
        let _ = fs::remove_file(part);
    }

    fn meta_path(&self, key: &str) -> PathBuf {
        let safe: String = key
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
            .collect();
        self.cache_dir().join("meta").join(format!("{}.json", safe))
    }

    pub fn get_meta(&self, key: &str, max_age_sec: f64) -> (Option<Value>, bool) {
        if !self.config().cache_lyrics {
            return (None, false);
        }
        let Ok(text) = fs::read_to_string(self.meta_path(key)) else {
            return (None, false);
        };
        let Ok(val) = serde_json::from_str::<Value>(&text) else {
            return (None, false);
        };
        let ts = val.get("ts").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let age = unix_now() - ts;
        (val.get("data").cloned(), age <= max_age_sec)
    }

    pub fn put_meta(&self, key: &str, data: &Value) {
        if !self.config().cache_lyrics {
            return;
        }
        let p = self.meta_path(key);
        if let Some(parent) = p.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let wrapped = json!({ "ts": unix_now(), "data": data });
        let tmp = p.with_extension("json.part");
        if let Ok(txt) = serde_json::to_string(&wrapped) {
            if fs::write(&tmp, txt).is_ok() {
                let _ = fs::rename(&tmp, &p);
                self.invalidate_stats();
            } else {
                let _ = fs::remove_file(&tmp);
            }
        }
    }

    pub fn delete_meta_prefix(&self, prefix: &str) {
        if let Ok(rd) = fs::read_dir(self.cache_dir().join("meta")) {
            for e in rd.flatten() {
                if e.file_name().to_string_lossy().starts_with(prefix) {
                    let _ = fs::remove_file(e.path());
                }
            }
        }
        self.invalidate_stats();
    }
}

fn clean_path(p: PathBuf) -> PathBuf {
    let s = p.canonicalize().unwrap_or(p).to_string_lossy().to_string();
    if let Some(stripped) = s.strip_prefix(r"\\?\") {
        PathBuf::from(stripped)
    } else {
        PathBuf::from(s)
    }
}
