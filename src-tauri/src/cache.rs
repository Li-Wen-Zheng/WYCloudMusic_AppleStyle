//! Portable config & 3-tier local disk cache manager (audio / images / meta).
//! 100% compatible with the Python v1 client (`data/client_config.json` & `cache/`).

use parking_lot::RwLock;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha1::{Digest, Sha1};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

#[path = "offline.rs"]
mod offline;

const DEFAULT_CUSTOM_CSS: &str = "/* 自定义皮肤覆写文件 (custom.css)\n * 在这里写任何 CSS，点击设置中的「重新加载」或按 Ctrl+R 即可实时刷新界面！\n * 示例：\n * :root { --accent-red: #ff2d55; }\n */\n";

pub fn app_root() -> PathBuf {
    static ROOT: OnceLock<PathBuf> = OnceLock::new();
    ROOT.get_or_init(|| {
        if let Ok(exe) = std::env::current_exe() {
            if let Some(dir) = exe.parent() {
                return dir.to_path_buf();
            }
        }
        std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."))
    })
    .clone()
}

pub fn is_writable_dir(path: &Path) -> bool {
    if fs::create_dir_all(path).is_err() {
        return false;
    }
    let probe = path.join(format!(".write_probe.{}", rand::random::<u32>()));
    if fs::write(&probe, b"ok").is_ok() {
        let _ = fs::remove_file(&probe);
        true
    } else {
        false
    }
}

pub fn app_data_dir() -> PathBuf {
    static DIR: OnceLock<PathBuf> = OnceLock::new();
    DIR.get_or_init(|| {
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
    })
    .clone()
}

pub fn default_cache_dir() -> PathBuf {
    static DIR: OnceLock<PathBuf> = OnceLock::new();
    DIR.get_or_init(|| {
        let portable = app_root().join("cache");
        if is_writable_dir(&portable) {
            return portable;
        }
        let fb = app_data_dir().join("cache");
        let _ = fs::create_dir_all(&fb);
        fb
    })
    .clone()
}

pub fn custom_css_path() -> PathBuf {
    static PATH: OnceLock<PathBuf> = OnceLock::new();
    PATH.get_or_init(|| {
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
    })
    .clone()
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
    revision: u64,
    usage_upper_bound: Option<(Instant, u64)>,
    eviction_running: bool,
    audio_hints: HashMap<(i64, String), PathBuf>,
    stream_info_cache: HashMap<(String, u64, u64), Value>,
}

#[derive(Clone)]
pub struct CacheManager {
    config_file: PathBuf,
    inner: Arc<RwLock<Inner>>,
}

impl CacheManager {
    #[cfg(test)]
    pub fn temporary(base: &Path) -> Self {
        Self::ensure_subdirs(base);
        Self {
            config_file: base.join("client_config.json"),
            inner: Arc::new(RwLock::new(Inner {
                config: ClientConfig { cache_max_mb: 0, ..Default::default() },
                cache_dir: base.to_path_buf(),
                stats_cache: None,
                revision: 0,
                usage_upper_bound: None,
                eviction_running: false,
                audio_hints: HashMap::new(),
                stream_info_cache: HashMap::new(),
            })),
        }
    }

    pub fn data_dir(&self) -> &Path {
        self.config_file.parent().expect("configuration directory")
    }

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
        // Stale partial downloads are never served. Don't gate startup on a
        // directory walk, especially for a large library on a slower drive.
        let cleanup_dir = cache_dir.clone();
        std::thread::spawn(move || Self::cleanup_stale_parts(&cleanup_dir));

        Self {
            config_file,
            inner: Arc::new(RwLock::new(Inner {
                config: cfg,
                cache_dir,
                stats_cache: None,
                revision: 0,
                usage_upper_bound: None,
                eviction_running: false,
                audio_hints: HashMap::new(),
                stream_info_cache: HashMap::new(),
            })),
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

    /// Release rebuildable in-memory metadata caches while hidden or minimized.
    pub fn trim_memory(&self) {
        let mut g = self.inner.write();
        g.stream_info_cache.clear();
        g.stream_info_cache.shrink_to_fit();
        g.audio_hints.clear();
        g.audio_hints.shrink_to_fit();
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
        let check_limit;
        {
            let mut g = self.inner.write();
            let previous_dir = g.cache_dir.clone();
            let previous_limit = g.config.cache_max_mb;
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
            self.save_config_locked(&g.config);
            check_limit = previous_dir != g.cache_dir || previous_limit != g.config.cache_max_mb;
            if check_limit {
                g.stats_cache = None;
                g.revision += 1;
                g.usage_upper_bound = None;
            }
        }
        if check_limit {
            self.record_write(0);
        }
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
        g.audio_hints.clear();
        g.stream_info_cache.clear();
    }

    fn invalidate_stats(&self) {
        let mut g = self.inner.write();
        g.stats_cache = None;
        g.revision += 1;
    }

    pub fn get_stats(&self, force: bool) -> Value {
        let (base, max_mb, revision) = {
            let g = self.inner.read();
            if !force {
                if let Some((ts, ref st)) = g.stats_cache {
                    if ts.elapsed().as_secs() < 4 {
                        return st.clone();
                    }
                }
            }
            (g.cache_dir.clone(), g.config.cache_max_mb, g.revision)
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
        let mut g = self.inner.write();
        if g.revision == revision {
            g.stats_cache = Some((Instant::now(), stats.clone()));
            g.usage_upper_bound = Some((Instant::now(), audio_bytes + image_bytes + meta_bytes));
        }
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
        if category == "all" || category == "audio" {
            let mut g = self.inner.write();
            g.audio_hints.clear();
            g.stream_info_cache.clear();
        }
        self.invalidate_stats();
        json!({
            "ok": true,
            "removed": removed,
            "stats": self.get_stats(true),
        })
    }

    // Count full replacements as additions. This can cause an early check,
    // but only an actual directory scan can authorize eviction.
    fn record_write(&self, bytes: u64) {
        let mut g = self.inner.write();
        g.revision += 1;
        g.stats_cache = None;
        let cap = g.config.cache_max_mb.saturating_mul(1024 * 1024);
        if let Some((ts, total)) = &mut g.usage_upper_bound {
            *total = total.saturating_add(bytes);
            if ts.elapsed() < Duration::from_secs(60) && *total <= cap {
                return;
            }
        }
        if cap == 0 || g.eviction_running {
            return;
        }
        g.eviction_running = true;
        drop(g);
        let mgr = self.clone();
        std::thread::spawn(move || mgr.check_budget());
    }

    fn check_budget(&self) {
        loop {
            // Coalesce the cover writes triggered by opening a single view.
            std::thread::sleep(Duration::from_millis(100));
            let (base, cap, revision) = {
                let mut g = self.inner.write();
                if g.config.cache_max_mb == 0 {
                    g.eviction_running = false;
                    return;
                }
                (g.cache_dir.clone(), g.config.cache_max_mb.saturating_mul(1024 * 1024), g.revision)
            };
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
                    let g = self.inner.read();
                    if g.revision != revision {
                        break;
                    }
                    if fs::remove_file(path).is_ok() {
                        total = total.saturating_sub(sz);
                    }
                }
            }
            let mut g = self.inner.write();
            if g.revision != revision {
                continue;
            }
            g.stats_cache = None;
            g.revision += 1;
            g.usage_upper_bound = Some((Instant::now(), total));
            g.eviction_running = false;
            return;
        }
    }

    fn image_path(&self, url: &str) -> PathBuf {
        let mut h = Sha1::new();
        h.update(url.as_bytes());
        self.cache_dir().join("images").join(format!("{}.img", hex::encode(h.finalize())))
    }

    pub fn get_image(&self, url: &str) -> Option<(Vec<u8>, &'static str)> {
        if !self.inner.read().config.cache_images {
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
        if !self.inner.read().config.cache_images || data.is_empty() || data.len() > 4 * 1024 * 1024 {
            return;
        }
        let p = self.image_path(url);
        if let Some(parent) = p.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let tmp = p.with_extension(format!("img.{}.part", rand::random::<u64>()));
        if fs::write(&tmp, data).and_then(|_| fs::rename(&tmp, &p)).is_ok() {
            self.record_write(data.len() as u64);
        } else {
            let _ = fs::remove_file(&tmp);
        }
    }

    pub fn find_audio(&self, song_id: i64, level: &str) -> Option<PathBuf> {
        if song_id <= 0 {
            return None;
        }
        let safe_lvl: String = level.chars().filter(|c| c.is_ascii_alphanumeric()).collect();
        if let Some(hint) = self.inner.read().audio_hints.get(&(song_id, safe_lvl.clone())).cloned() {
            if fs::metadata(&hint).is_ok_and(|m| m.is_file() && m.len() > 16384) {
                return Some(hint);
            }
            self.inner.write().audio_hints.remove(&(song_id, safe_lvl.clone()));
        }
        let folder = self.cache_dir().join("audio");
        let exts: &[&str] = if matches!(safe_lvl.as_str(), "lossless" | "hires") {
            &[".flac", ".m4a", ".mp3", ".aac", ".ogg", ".wav"]
        } else {
            &[".mp3", ".m4a", ".flac", ".aac", ".ogg", ".wav"]
        };
        for ext in exts {
            let p = folder.join(format!("{}_{}{}", song_id, safe_lvl, ext));
            if let Ok(m) = fs::metadata(&p) {
                if m.is_file() && m.len() > 16384 {
                    let mut g = self.inner.write();
                    if g.audio_hints.len() >= 1024 {
                        g.audio_hints.clear();
                    }
                    g.audio_hints.insert((song_id, safe_lvl), p.clone());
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
        if let Ok(m) = fs::metadata(part) {
            if m.is_file() && m.len() > 16384 && fs::rename(part, target).is_ok() {
                if let Some(stem) = target.file_stem().and_then(|s| s.to_str()) {
                    if let Some((raw, lvl)) = stem.split_once('_') {
                        if let Ok(id) = raw.parse::<i64>() {
                            self.inner.write().audio_hints.insert((id, lvl.to_string()), target.to_path_buf());
                        }
                    }
                }
                self.record_write(m.len());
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
        match self.read_meta(key) {
            Some((value, age)) => (Some(value), age <= max_age_sec),
            None => (None, false),
        }
    }

    pub fn read_meta(&self, key: &str) -> Option<(Value, f64)> {
        if !self.inner.read().config.cache_lyrics {
            return None;
        }
        let text = fs::read_to_string(self.meta_path(key)).ok()?;
        let mut val = serde_json::from_str::<Value>(&text).ok()?;
        let ts = val.get("ts").and_then(|v| v.as_f64()).unwrap_or(0.0);
        Some((val.get_mut("data")?.take(), (unix_now() - ts).max(0.0)))
    }

    pub fn put_meta(&self, key: &str, data: &Value) {
        if !self.inner.read().config.cache_lyrics {
            return;
        }
        let p = self.meta_path(key);
        if let Some(parent) = p.parent() {
            let _ = fs::create_dir_all(parent);
        }
        #[derive(Serialize)]
        struct Meta<'a> {
            ts: f64,
            data: &'a Value,
        }
        let tmp = p.with_extension(format!("json.{}.part", rand::random::<u64>()));
        if let Ok(txt) = serde_json::to_vec(&Meta { ts: unix_now(), data }) {
            if fs::write(&tmp, &txt).and_then(|_| fs::rename(&tmp, &p)).is_ok() {
                self.record_write(txt.len() as u64);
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

#[cfg(test)]
#[test]
fn cache_budget_coalesces_writes_and_verifies_before_eviction() {
    let dir = std::env::temp_dir().join(format!("music-budget-{}", rand::random::<u64>()));
    let cache = CacheManager::temporary(&dir);
    cache.inner.write().config.cache_max_mb = 1;
    let settle = || {
        let start = Instant::now();
        while cache.inner.read().eviction_running {
            assert!(start.elapsed() < Duration::from_secs(10));
            std::thread::sleep(Duration::from_millis(10));
        }
    };
    cache.put_image("initial", &[1; 1024]);
    settle();
    let baseline = cache.inner.read().revision;
    for i in 0..160 {
        cache.put_image(&format!("image-{i}"), &[2; 1024]);
        assert!(!cache.inner.read().eviction_running);
    }
    assert_eq!(cache.inner.read().revision, baseline + 160);
    assert_eq!(cache.inner.read().usage_upper_bound.unwrap().1, 161 * 1024);
    let cover = vec![3; 512 * 1024];
    cache.put_image("large", &cover);
    cache.put_image("large", &cover);
    settle();
    // Two writes replaced the same file, so the actual total is still below the limit.
    assert_eq!(cache.get_stats(true)["imageCount"], 162);
    fs::write(dir.join("audio/incomplete.part"), b"in progress").unwrap();
    cache.put_image("another", &cover);
    settle();
    assert!(cache.get_stats(true)["totalBytes"].as_u64().unwrap() <= 1024 * 1024 * 85 / 100);
    assert!(dir.join("audio/incomplete.part").is_file());
    fs::remove_dir_all(dir).unwrap();
}

fn clean_path(p: PathBuf) -> PathBuf {
    let s = p.canonicalize().unwrap_or(p).to_string_lossy().to_string();
    if let Some(stripped) = s.strip_prefix(r"\\?\") {
        PathBuf::from(stripped)
    } else {
        PathBuf::from(s)
    }
}
