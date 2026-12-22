//! Lean pure-Rust HTTP/1.1 localhost server for Tauri v2 frontend.
//! Serves exact v1 HTML/CSS/JS assets (disk-first + embedded fallback), all /api/* routes,
//! RAM LRU + single-flight image proxy, streaming tee-cached audio proxy with HTTP Range 206,
//! and token-authenticated /api/win/* window commands.

use crate::cache::{app_data_dir, app_root, audio_ctype_for_path, custom_css_path, detect_image_ctype, CacheManager};
use crate::netease::NeteaseClient;
use crate::win32::open_path;
use parking_lot::Mutex;
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::net::{TcpListener, TcpStream};
use std::path::Path;
use std::sync::{Arc, OnceLock};
use std::time::Duration;

const EMBED_INDEX: &[u8] = include_bytes!("../../ui/index.html");
const EMBED_STYLES: &[u8] = include_bytes!("../../ui/styles.css");
const EMBED_APP_JS: &[u8] = include_bytes!("../../ui/app.js");
const EMBED_AUDIO_JS: &[u8] = include_bytes!("../../ui/audio.js");
const EMBED_TRACKS_JS: &[u8] = include_bytes!("../../ui/tracks.js");
const EMBED_HERO_CITY: &[u8] = include_bytes!("../../ui/hero_city.jpg");
const EMBED_HERO_RADAR: &[u8] = include_bytes!("../../ui/hero_radar.jpg");

fn embedded_asset(rel: &str) -> Option<(&'static [u8], &'static str)> {
    match rel {
        "index.html" => Some((EMBED_INDEX, "text/html; charset=utf-8")),
        "styles.css" => Some((EMBED_STYLES, "text/css; charset=utf-8")),
        "app.js" => Some((EMBED_APP_JS, "application/javascript; charset=utf-8")),
        "audio.js" => Some((EMBED_AUDIO_JS, "application/javascript; charset=utf-8")),
        "tracks.js" => Some((EMBED_TRACKS_JS, "application/javascript; charset=utf-8")),
        "hero_city.jpg" => Some((EMBED_HERO_CITY, "image/jpeg")),
        "hero_radar.jpg" => Some((EMBED_HERO_RADAR, "image/jpeg")),
        _ => None,
    }
}

fn mime_for(path: &str) -> &'static str {
    let low = path.to_ascii_lowercase();
    if low.ends_with(".html") { "text/html; charset=utf-8" }
    else if low.ends_with(".css") { "text/css; charset=utf-8" }
    else if low.ends_with(".js") { "application/javascript; charset=utf-8" }
    else if low.ends_with(".json") { "application/json; charset=utf-8" }
    else if low.ends_with(".jpg") || low.ends_with(".jpeg") { "image/jpeg" }
    else if low.ends_with(".png") { "image/png" }
    else if low.ends_with(".webp") { "image/webp" }
    else if low.ends_with(".svg") { "image/svg+xml" }
    else if low.ends_with(".ico") { "image/x-icon" }
    else { "application/octet-stream" }
}

const ALLOWED_SUFFIXES: &[&str] = &[".126.net", ".163.com", ".126.com", "music.126.net", "music.163.com"];

fn is_allowed_proxy_url(raw: &str) -> bool {
    let rest = if let Some(r) = raw.strip_prefix("https://") { r }
        else if let Some(r) = raw.strip_prefix("http://") { r }
        else { return false };
    let host = rest.split(['/', '?', '#', ':']).next().unwrap_or("").to_ascii_lowercase();
    ALLOWED_SUFFIXES.iter().any(|s| {
        let bare = s.trim_start_matches('.');
        host == bare || host.ends_with(s)
    })
}

fn url_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'+' => { out.push(b' '); i += 1; }
            b'%' if i + 2 < bytes.len() => {
                if let (Some(h), Some(l)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2])) {
                    out.push((h << 4) | l);
                    i += 3;
                } else {
                    out.push(b'%');
                    i += 1;
                }
            }
            b => { out.push(b); i += 1; }
        }
    }
    String::from_utf8_lossy(&out).to_string()
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn parse_query(qs: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    for pair in qs.split('&') {
        if pair.is_empty() { continue; }
        if let Some((k, v)) = pair.split_once('=') {
            map.insert(url_decode(k), url_decode(v));
        } else {
            map.insert(url_decode(pair), String::new());
        }
    }
    map
}

fn parse_byte_range(hdr: Option<&str>, file_size: u64) -> Option<Result<(u64, u64), ()>> {
    let raw = hdr?.trim().strip_prefix("bytes=")?;
    let (s_str, e_str) = raw.split_once('-')?;
    if s_str.is_empty() && e_str.is_empty() {
        return None;
    }
    let (start, end) = if s_str.is_empty() {
        let suffix: u64 = e_str.parse().ok()?;
        if suffix == 0 || file_size == 0 { return Some(Err(())); }
        (file_size.saturating_sub(suffix), file_size - 1)
    } else {
        let s: u64 = s_str.parse().ok()?;
        let e = if e_str.is_empty() {
            file_size.saturating_sub(1)
        } else {
            e_str.parse::<u64>().ok()?.min(file_size.saturating_sub(1))
        };
        (s, e)
    };
    if start >= file_size || start > end {
        Some(Err(()))
    } else {
        Some(Ok((start, end)))
    }
}

type Image = (Arc<Vec<u8>>, &'static str);
type ImageResult = (Arc<Vec<u8>>, &'static str, &'static str);

struct ImgLru {
    entries: HashMap<String, Image>,
    pending: HashMap<String, Arc<OnceLock<Option<ImageResult>>>>,
    order: VecDeque<String>,
    total_bytes: usize,
}

impl ImgLru {
    fn new() -> Self {
        Self { entries: HashMap::new(), pending: HashMap::new(), order: VecDeque::new(), total_bytes: 0 }
    }
    fn get(&mut self, url: &str) -> Option<Image> {
        let hit = self.entries.get(url)?.clone();
        if let Some(pos) = self.order.iter().position(|u| u == url) {
            let key = self.order.remove(pos).unwrap();
            self.order.push_back(key);
        }
        Some(hit)
    }
    fn put(&mut self, url: &str, data: Arc<Vec<u8>>, ctype: &'static str) {
        if data.is_empty() || data.len() > 2 * 1024 * 1024 {
            return;
        }
        if let Some((old, _)) = self.entries.remove(url) {
            self.total_bytes = self.total_bytes.saturating_sub(old.len());
            if let Some(pos) = self.order.iter().position(|u| u == url) {
                self.order.remove(pos);
            }
        }
        self.total_bytes += data.len();
        self.entries.insert(url.to_string(), (data, ctype));
        self.order.push_back(url.to_string());
        while self.order.len() > 48 || self.total_bytes > 12 * 1024 * 1024 {
            if let Some(k) = self.order.pop_front() {
                if let Some((ev, _)) = self.entries.remove(&k) {
                    self.total_bytes = self.total_bytes.saturating_sub(ev.len());
                }
            }
        }
    }
    fn clear(&mut self) {
        self.entries.clear();
        self.pending.clear();
        self.order.clear();
        self.total_bytes = 0;
    }
}

pub enum WinCommand {
    StartDrag,
    Minimize,
    ToggleMaximize(crossbeam_channel::Sender<bool>),
    ToggleOnTop(crossbeam_channel::Sender<bool>),
    Close,
    ForceExit,
    PickCacheDir { initial: String, reply: crossbeam_channel::Sender<String> },
    UpdateTray { text: String, playing: bool },
}

#[derive(Clone)]
pub struct ServerCtx {
    pub cache: CacheManager,
    pub client: NeteaseClient,
    pub token: String,
    pub win_tx: crossbeam_channel::Sender<WinCommand>,
    img_lru: Arc<Mutex<ImgLru>>,
}

impl ServerCtx {
    pub fn new(
        cache: CacheManager,
        client: NeteaseClient,
        token: String,
        win_tx: crossbeam_channel::Sender<WinCommand>,
    ) -> Self {
        Self {
            cache,
            client,
            token,
            win_tx,
            img_lru: Arc::new(Mutex::new(ImgLru::new())),
        }
    }

    fn fetch_image_cached(&self, url: &str) -> Option<ImageResult> {
        let slot = {
            let mut cache = self.img_lru.lock();
            if let Some((d, ct)) = cache.get(url) {
                return Some((d, ct, "RAM"));
            }
            cache.pending.entry(url.to_owned()).or_default().clone()
        };
        let result = slot.get_or_init(|| self.load_image(url)).clone();
        let mut cache = self.img_lru.lock();
        if cache.pending.get(url).is_some_and(|s| Arc::ptr_eq(s, &slot)) {
            cache.pending.remove(url);
            if let Some((ref data, ct, _)) = result {
                cache.put(url, data.clone(), ct);
            }
        }
        result
    }

    fn load_image(&self, url: &str) -> Option<ImageResult> {
        if let Some((d, ct)) = self.cache.get_image(url) {
            return Some((Arc::new(d), ct, "DISK"));
        }
        let resp = self.client.proxy_http.get(url).header("Referer", "https://music.163.com/").send().ok()?;
        if !resp.status().is_success() {
            return None;
        }
        let hdr_ct = resp.headers().get("content-type").and_then(|v| v.to_str().ok()).unwrap_or("image/jpeg").to_string();
        let data = resp.bytes().ok()?.to_vec();
        if data.is_empty() {
            return None;
        }
        let ctype = detect_image_ctype(&data, &hdr_ct);
        self.cache.put_image(url, &data);
        Some((Arc::new(data), ctype, "MISS"))
    }
}

pub fn spawn_server(ctx: ServerCtx, preferred_port: u16) -> u16 {
    let listener = TcpListener::bind(("127.0.0.1", preferred_port))
        .or_else(|_| TcpListener::bind(("127.0.0.1", 0)))
        .expect("bind localhost http server");
    let port = listener.local_addr().expect("local_addr").port();
    std::thread::Builder::new()
        .name("rust-http".into())
        .spawn(move || {
            for incoming in listener.incoming().flatten() {
                let c = ctx.clone();
                std::thread::spawn(move || {
                    let _ = handle_conn(incoming, c);
                });
            }
        })
        .expect("spawn http thread");
    port
}

fn write_response(stream: &mut TcpStream, status: &str, headers: &[(&str, &str)], body: &[u8]) -> std::io::Result<()> {
    let mut head = format!("HTTP/1.1 {}\r\nContent-Length: {}\r\nConnection: close\r\n", status, body.len());
    for (k, v) in headers {
        head.push_str(&format!("{}: {}\r\n", k, v));
    }
    head.push_str("\r\n");
    stream.write_all(head.as_bytes())?;
    if !body.is_empty() {
        stream.write_all(body)?;
    }
    stream.flush()
}

fn write_json(stream: &mut TcpStream, status: &str, val: &Value) -> std::io::Result<()> {
    let body = serde_json::to_vec(val).unwrap_or_else(|_| b"{}".to_vec());
    write_json_bytes(stream, status, &body)
}

fn write_json_bytes(stream: &mut TcpStream, status: &str, body: &[u8]) -> std::io::Result<()> {
    write_response(
        stream,
        status,
        &[
            ("Content-Type", "application/json; charset=utf-8"),
            ("Cache-Control", "no-store"),
        ],
        body,
    )
}

fn handle_conn(mut stream: TcpStream, ctx: ServerCtx) -> std::io::Result<()> {
    let _ = stream.set_nodelay(true);
    let _ = stream.set_read_timeout(Some(Duration::from_secs(15)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(30)));

    let mut reader = BufReader::new(stream.try_clone()?);
    let mut req_line = String::new();
    if reader.read_line(&mut req_line)? == 0 {
        return Ok(());
    }
    let mut parts = req_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let target = parts.next().unwrap_or("/");

    let mut headers: HashMap<String, String> = HashMap::new();
    let mut content_len = 0usize;
    loop {
        let mut line = String::new();
        if reader.read_line(&mut line)? == 0 {
            break;
        }
        let trimmed = line.trim_end_matches(['\r', '\n']);
        if trimmed.is_empty() {
            break;
        }
        if let Some((k, v)) = trimmed.split_once(':') {
            let kl = k.trim().to_ascii_lowercase();
            let val = v.trim().to_string();
            if kl == "content-length" {
                content_len = val.parse().unwrap_or(0);
            }
            headers.insert(kl, val);
        }
    }

    let mut body_bytes = vec![0u8; content_len.min(4 * 1024 * 1024)];
    if !body_bytes.is_empty() {
        let _ = reader.read_exact(&mut body_bytes);
    }

    let (path, qs_raw) = target.split_once('?').unwrap_or((target, ""));
    let qs = parse_query(qs_raw);

    if method == "GET" {
        match path {
            "/api/health" => {
                return write_json(&mut stream, "200 OK", &json!({
                    "ok": true,
                    "engine": "tauri-v2-rust",
                    "customCssPath": custom_css_path().to_string_lossy(),
                    "cacheDir": ctx.cache.cache_dir().to_string_lossy(),
                    "appRoot": app_root().to_string_lossy(),
                }));
            }
            "/api/client/config" => {
                let stats = if qs.get("stats").is_some_and(|v| v == "0") {
                    Value::Null
                } else {
                    ctx.cache.get_stats(false)
                };
                return write_json(&mut stream, "200 OK", &json!({
                    "ok": true,
                    "config": ctx.cache.config_json(),
                    "stats": stats,
                    "customCssPath": custom_css_path().to_string_lossy(),
                }));
            }
            "/api/cache/stats" => {
                let force = qs.get("force").map(|s| s == "1").unwrap_or(false);
                return write_json(&mut stream, "200 OK", &json!({
                    "ok": true,
                    "stats": ctx.cache.get_stats(force),
                }));
            }
            "/api/skin/custom.css" => {
                let data = fs::read(custom_css_path()).unwrap_or_default();
                return write_response(&mut stream, "200 OK", &[
                    ("Content-Type", "text/css; charset=utf-8"),
                    ("Cache-Control", "no-store"),
                ], &data);
            }
            "/api/account" => {
                let refresh = qs.get("refresh").map(|s| s == "1").unwrap_or(false);
                return write_json(&mut stream, "200 OK", &ctx.client.get_account(refresh));
            }
            "/api/login/qr/check" => {
                let key = qs.get("key").map(|s| s.as_str()).unwrap_or("");
                if key.is_empty() {
                    return write_json(&mut stream, "400 Bad Request", &json!({ "code": 400, "message": "缺少 key" }));
                }
                return match ctx.client.qr_check(key) {
                    Ok(v) => write_json(&mut stream, "200 OK", &v),
                    Err(e) => write_json(&mut stream, "500 Internal Server Error", &json!({ "ok": false, "error": e })),
                };
            }
            "/api/home" => {
                return write_json_bytes(&mut stream, "200 OK", &ctx.client.get_home());
            }
            "/api/user/playlists" => {
                let pls = ctx.client.get_user_playlists();
                return write_json(&mut stream, "200 OK", &json!({
                    "playlists": pls,
                    "stats": ctx.client.account_stats(),
                }));
            }
            "/api/playlist/detail" => {
                let pid = qs.get("id").and_then(|s| s.parse().ok()).unwrap_or(0);
                let lim = qs.get("limit").and_then(|s| s.parse().ok()).unwrap_or(200);
                return match ctx.client.get_playlist_detail(pid, lim) {
                    Ok(body) => write_json_bytes(&mut stream, "200 OK", &body),
                    Err(e) => write_json(&mut stream, "500 Internal Server Error", &json!({ "ok": false, "error": e })),
                };
            }
            "/api/search" => {
                let q = qs.get("q").map(|s| s.as_str()).unwrap_or("");
                let stype = qs.get("type").and_then(|s| s.parse().ok()).unwrap_or(1);
                let lim = qs.get("limit").and_then(|s| s.parse().ok()).unwrap_or(30);
                return write_json(&mut stream, "200 OK", &ctx.client.search(q, stype, lim));
            }
            "/api/song/url" => {
                let sid: i64 = qs.get("id").and_then(|s| s.parse().ok()).unwrap_or(0);
                let level = qs.get("level").map(|s| s.as_str()).unwrap_or("exhigh");
                let nocache = qs.get("nocache").map(|s| s == "1").unwrap_or(false);
                if sid > 0 && !nocache {
                    if let Some(p) = ctx.cache.find_audio(sid, level) {
                        let sz = fs::metadata(&p).map(|m| m.len()).unwrap_or(0);
                        let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("mp3");
                        return write_json(&mut stream, "200 OK", &json!({
                            "ok": true,
                            "url": "",
                            "cached": true,
                            "level": level,
                            "br": if ext.eq_ignore_ascii_case("flac") { 999000 } else { 320000 },
                            "size": sz,
                            "type": ext,
                            "isTrial": false,
                        }));
                    }
                }
                return write_json(&mut stream, "200 OK", &ctx.client.get_song_url(sid, level, nocache));
            }
            "/api/song/lyrics" => {
                let sid: i64 = qs.get("id").and_then(|s| s.parse().ok()).unwrap_or(0);
                return write_json_bytes(&mut stream, "200 OK", &ctx.client.get_lyrics(sid));
            }
            "/api/song/comments" => {
                let sid: i64 = qs.get("id").and_then(|s| s.parse().ok()).unwrap_or(0);
                let lim = qs.get("limit").and_then(|s| s.parse().ok()).unwrap_or(25);
                let off = qs.get("offset").and_then(|s| s.parse().ok()).unwrap_or(0);
                return write_json_bytes(&mut stream, "200 OK", &ctx.client.get_comments(sid, lim, off));
            }
            "/api/proxy/image" => {
                let raw = qs.get("url").map(|s| s.as_str()).unwrap_or("");
                if !is_allowed_proxy_url(raw) {
                    return write_response(&mut stream, "403 Forbidden", &[], &[]);
                }
                return match ctx.fetch_image_cached(raw) {
                    Some((data, ctype, st)) => write_response(&mut stream, "200 OK", &[
                        ("Content-Type", ctype),
                        ("Access-Control-Allow-Origin", "*"),
                        ("Cache-Control", "public, max-age=31536000, immutable"),
                        ("X-Cache", st),
                    ], &data),
                    None => write_response(&mut stream, "502 Bad Gateway", &[], &[]),
                };
            }
            "/api/proxy/audio" => {
                return serve_proxy_audio(&mut stream, &ctx, &qs, headers.get("range").map(|s| s.as_str()));
            }
            _ => {
                // Static UI files: prefer <app_root>/ui/<rel>, fallback to embedded!
                let rel = if path == "/" || path.is_empty() { "index.html" } else { path.trim_start_matches('/') };
                if rel == "custom.css" || rel.contains("..") {
                    return write_response(&mut stream, "404 Not Found", &[], &[]);
                }
                let disk_path = app_root().join("ui").join(rel);
                if disk_path.is_file() {
                    if let Ok(data) = fs::read(&disk_path) {
                        let ctype = mime_for(rel);
                        let cc = if ctype.starts_with("image/") { "public, max-age=86400" } else { "no-cache" };
                        return write_response(&mut stream, "200 OK", &[
                            ("Content-Type", ctype),
                            ("Cache-Control", cc),
                        ], &data);
                    }
                }
                if let Some((data, ctype)) = embedded_asset(rel) {
                    let cc = if ctype.starts_with("image/") { "public, max-age=86400" } else { "no-cache" };
                    return write_response(&mut stream, "200 OK", &[
                        ("Content-Type", ctype),
                        ("Cache-Control", cc),
                    ], data);
                }
                return write_response(&mut stream, "404 Not Found", &[], &[]);
            }
        }
    }

    if method == "POST" {
        let payload: Value = serde_json::from_slice(&body_bytes).unwrap_or_else(|_| json!({}));
        // Window bridge endpoints (require per-launch random token)
        if let Some(cmd) = path.strip_prefix("/api/win/") {
            let tok = headers.get("x-app-token").map(|s| s.as_str()).unwrap_or("");
            if tok != ctx.token {
                return write_response(&mut stream, "403 Forbidden", &[], &[]);
            }
            return handle_win_cmd(&mut stream, &ctx, cmd, &payload);
        }
        match path {
            "/api/client/config" => {
                return match ctx.cache.update_config_patch(&payload) {
                    Ok(cfg) => write_json(&mut stream, "200 OK", &json!({
                        "ok": true,
                        "config": cfg,
                        "stats": ctx.cache.get_stats(false),
                    })),
                    Err(e) => write_json(&mut stream, "400 Bad Request", &json!({ "ok": false, "error": e })),
                };
            }
            "/api/cache/clear" => {
                let cat = payload.get("category").and_then(|v| v.as_str()).unwrap_or("all");
                if cat == "all" || cat == "images" {
                    ctx.img_lru.lock().clear();
                }
                if cat == "all" || cat == "meta" {
                    ctx.client.clear_data_caches(false);
                }
                return write_json(&mut stream, "200 OK", &ctx.cache.clear_cache(cat));
            }
            "/api/cache/open" => {
                let kind = payload.get("kind").and_then(|v| v.as_str()).unwrap_or("cache");
                let folder = match kind {
                    "data" => app_data_dir(),
                    "root" => app_root(),
                    _ => ctx.cache.cache_dir(),
                };
                let _ = fs::create_dir_all(&folder);
                open_path(&folder);
                return write_json(&mut stream, "200 OK", &json!({ "ok": true, "path": folder.to_string_lossy() }));
            }
            "/api/song/prefetch" => {
                if !ctx.cache.config().preload_next {
                    return write_json(&mut stream, "200 OK", &json!({ "ok": true, "skipped": true }));
                }
                let sid = payload.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
                let level = payload.get("level").and_then(|v| v.as_str()).unwrap_or("exhigh").to_string();
                let cover = payload.get("coverUrl").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let c = ctx.clone();
                std::thread::spawn(move || {
                    if sid > 0 {
                        let _ = c.client.get_lyrics(sid);
                        if c.cache.find_audio(sid, &level).is_none() {
                            let _ = c.client.get_song_url(sid, &level, false);
                        }
                    }
                    if !cover.is_empty() && is_allowed_proxy_url(&cover) {
                        let _ = c.fetch_image_cached(&cover);
                    }
                });
                return write_json(&mut stream, "200 OK", &json!({ "ok": true }));
            }
            "/api/login/qr/create" => {
                return match ctx.client.qr_create() {
                    Ok(v) => write_json(&mut stream, "200 OK", &v),
                    Err(e) => write_json(&mut stream, "500 Internal Server Error", &json!({ "ok": false, "error": e })),
                };
            }
            "/api/logout" => {
                return write_json(&mut stream, "200 OK", &ctx.client.logout());
            }
            "/api/song/like" => {
                let sid = payload.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
                let like = payload.get("like").and_then(|v| v.as_bool()).unwrap_or(true);
                return write_json(&mut stream, "200 OK", &ctx.client.toggle_like(sid, like));
            }
            "/api/skin/open" => {
                let p = custom_css_path();
                open_path(&p);
                return write_json(&mut stream, "200 OK", &json!({ "ok": true, "path": p.to_string_lossy() }));
            }
            _ => return write_response(&mut stream, "404 Not Found", &[], &[]),
        }
    }

    write_response(&mut stream, "405 Method Not Allowed", &[], &[])
}

fn handle_win_cmd(stream: &mut TcpStream, ctx: &ServerCtx, cmd: &str, payload: &Value) -> std::io::Result<()> {
    match cmd {
        "start_drag" => {
            let _ = ctx.win_tx.send(WinCommand::StartDrag);
            write_json(stream, "200 OK", &json!({ "ok": true }))
        }
        "minimize" => {
            let _ = ctx.win_tx.send(WinCommand::Minimize);
            write_json(stream, "200 OK", &json!({ "ok": true }))
        }
        "toggle_maximize" => {
            let (tx, rx) = crossbeam_channel::bounded(1);
            let _ = ctx.win_tx.send(WinCommand::ToggleMaximize(tx));
            let m = rx.recv_timeout(Duration::from_secs(2)).unwrap_or(false);
            write_json(stream, "200 OK", &json!({ "value": m }))
        }
        "toggle_ontop" => {
            let (tx, rx) = crossbeam_channel::bounded(1);
            let _ = ctx.win_tx.send(WinCommand::ToggleOnTop(tx));
            let p = rx.recv_timeout(Duration::from_secs(2)).unwrap_or(false);
            write_json(stream, "200 OK", &json!({ "value": p }))
        }
        "close" => {
            let _ = ctx.win_tx.send(WinCommand::Close);
            write_json(stream, "200 OK", &json!({ "ok": true }))
        }
        "force_exit" => {
            let _ = ctx.win_tx.send(WinCommand::ForceExit);
            write_json(stream, "200 OK", &json!({ "ok": true }))
        }
        "pick_cache_dir" => {
            let initial = payload.get("initial").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let (tx, rx) = crossbeam_channel::bounded(1);
            let _ = ctx.win_tx.send(WinCommand::PickCacheDir { initial, reply: tx });
            let path = rx.recv_timeout(Duration::from_secs(120)).unwrap_or_default();
            write_json(stream, "200 OK", &json!({ "value": path }))
        }
        "open_folder" => {
            let kind = payload.get("kind").and_then(|v| v.as_str()).unwrap_or("cache");
            let target = match kind {
                "data" => app_data_dir(),
                "root" => app_root(),
                _ => ctx.cache.cache_dir(),
            };
            let _ = fs::create_dir_all(&target);
            open_path(&target);
            write_json(stream, "200 OK", &json!({ "value": target.to_string_lossy() }))
        }
        "open_custom_css" => {
            let p = custom_css_path();
            open_path(&p);
            write_json(stream, "200 OK", &json!({ "value": p.to_string_lossy() }))
        }
        "update_tray_state" => {
            let text = payload.get("text").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let playing = payload.get("playing").and_then(|v| v.as_bool()).unwrap_or(false);
            let _ = ctx.win_tx.send(WinCommand::UpdateTray { text, playing });
            write_json(stream, "200 OK", &json!({ "ok": true }))
        }
        _ => write_response(stream, "404 Not Found", &[], &[]),
    }
}

fn serve_local_audio(stream: &mut TcpStream, path: &Path, range_hdr: Option<&str>) -> std::io::Result<()> {
    let mut fp = File::open(path)?;
    let file_size = fp.metadata()?.len();
    let ctype = audio_ctype_for_path(path);
    let (start, len, header) = match parse_byte_range(range_hdr, file_size) {
        Some(Err(())) => {
            let cr = format!("bytes */{}", file_size);
            return write_response(stream, "416 Range Not Satisfiable", &[("Content-Range", &cr)], &[]);
        }
        Some(Ok((s, e))) => {
            let l = e - s + 1;
            (s, l, format!(
                "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes {}-{}/{}\r\nContent-Type: {}\r\nAccept-Ranges: bytes\r\nContent-Length: {}\r\nAccess-Control-Allow-Origin: *\r\nCache-Control: public, max-age=604800\r\nX-Cache: HIT\r\nConnection: close\r\n\r\n",
                s, e, file_size, ctype, l
            ))
        }
        None => (0, file_size, format!(
            "HTTP/1.1 200 OK\r\nContent-Type: {}\r\nAccept-Ranges: bytes\r\nContent-Length: {}\r\nAccess-Control-Allow-Origin: *\r\nCache-Control: public, max-age=604800\r\nX-Cache: HIT\r\nConnection: close\r\n\r\n",
            ctype, file_size
        )),
    };
    stream.write_all(header.as_bytes())?;
    if start > 0 {
        fp.seek(SeekFrom::Start(start))?;
    }
    let mut rem = len;
    let mut buf = [0u8; 65536];
    while rem > 0 {
        let to_read = (buf.len() as u64).min(rem) as usize;
        let n = fp.read(&mut buf[..to_read])?;
        if n == 0 {
            break;
        }
        if stream.write_all(&buf[..n]).is_err() {
            break;
        }
        rem -= n as u64;
    }
    let _ = stream.flush();
    Ok(())
}

fn serve_proxy_audio(
    stream: &mut TcpStream,
    ctx: &ServerCtx,
    qs: &HashMap<String, String>,
    range_hdr: Option<&str>,
) -> std::io::Result<()> {
    let raw_url = qs.get("url").map(|s| s.as_str()).unwrap_or("");
    let song_id: i64 = qs.get("id").and_then(|s| s.parse().ok()).unwrap_or(0);
    let level = qs.get("level").map(|s| s.as_str()).unwrap_or("exhigh");

    if song_id > 0 {
        if let Some(cached) = ctx.cache.find_audio(song_id, level) {
            return serve_local_audio(stream, &cached, range_hdr);
        }
    }
    if !is_allowed_proxy_url(raw_url) {
        return write_response(stream, "403 Forbidden", &[], &[]);
    }

    let mut req = ctx.client.proxy_http.get(raw_url).header("Referer", "https://music.163.com/");
    if let Some(rh) = range_hdr {
        req = req.header("Range", rh);
    }
    let mut resp = match req.send() {
        Ok(r) => r,
        Err(_) => return write_response(stream, "502 Bad Gateway", &[], &[]),
    };

    let status = resp.status();
    let status_line = format!("{} {}", status.as_u16(), status.canonical_reason().unwrap_or("OK"));
    let ctype = resp.headers().get("content-type").and_then(|v| v.to_str().ok()).unwrap_or("audio/mpeg").to_string();
    let cl_hdr = resp.headers().get("content-length").and_then(|v| v.to_str().ok()).map(|s| s.to_string());
    let cr_hdr = resp.headers().get("content-range").and_then(|v| v.to_str().ok()).map(|s| s.to_string());

    let is_from_zero = range_hdr.map(|r| r.trim().starts_with("bytes=0-")).unwrap_or(true);
    let want_cache = song_id > 0 && is_from_zero && ctx.cache.config().cache_audio;
    let mut expected_total: Option<u64> = None;
    if want_cache {
        if status.as_u16() == 200 {
            if let Some(cl) = cl_hdr.as_deref().and_then(|s| s.parse::<u64>().ok()) {
                if cl > 16384 {
                    expected_total = Some(cl);
                }
            }
        } else if status.as_u16() == 206 {
            if let (Some(cr), Some(cl)) = (cr_hdr.as_deref(), cl_hdr.as_deref().and_then(|s| s.parse::<u64>().ok())) {
                if cr.starts_with("bytes 0-") {
                    if let Some(tot) = cr.split('/').nth(1).and_then(|s| s.parse::<u64>().ok()) {
                        if cl == tot && tot > 16384 {
                            expected_total = Some(tot);
                        }
                    }
                }
            }
        }
    }

    let (target_path, part_path, mut part_fp) = if expected_total.is_some() {
        let target = ctx.cache.audio_target_path(song_id, level, &ctype, raw_url);
        let part = target.with_extension(format!("part.{}", rand::random::<u32>()));
        match File::create(&part) {
            Ok(fp) => (Some(target), Some(part), Some(fp)),
            Err(_) => (None, None, None),
        }
    } else {
        (None, None, None)
    };

    let mut head = format!("HTTP/1.1 {}\r\nContent-Type: {}\r\nAccept-Ranges: bytes\r\nAccess-Control-Allow-Origin: *\r\nCache-Control: no-store\r\nX-Cache: MISS\r\nConnection: close\r\n", status_line, ctype);
    if let Some(ref cl) = cl_hdr {
        head.push_str(&format!("Content-Length: {}\r\n", cl));
    }
    if let Some(ref cr) = cr_hdr {
        head.push_str(&format!("Content-Range: {}\r\n", cr));
    }
    head.push_str("\r\n");
    if stream.write_all(head.as_bytes()).is_err() {
        if let Some(p) = part_path { let _ = fs::remove_file(p); }
        return Ok(());
    }

    let mut written = 0u64;
    let mut buf = [0u8; 65536];
    let mut client_broken = false;
    loop {
        let n = match resp.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => n,
            Err(_) => {
                client_broken = true;
                break;
            }
        };
        if let Some(ref mut fp) = part_fp {
            if fp.write_all(&buf[..n]).is_ok() {
                written += n as u64;
            } else {
                part_fp = None;
            }
        }
        if stream.write_all(&buf[..n]).is_err() {
            client_broken = true;
            break;
        }
    }
    drop(part_fp);
    if !client_broken {
        if let (Some(tot), Some(part), Some(target)) = (expected_total, part_path.as_ref(), target_path.as_ref()) {
            if written == tot {
                ctx.cache.finalize_audio_part(part, target);
                let _ = stream.flush();
                return Ok(());
            }
        }
    }
    if let Some(part) = part_path {
        let _ = fs::remove_file(part);
    }
    let _ = stream.flush();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_endpoints_preserve_cached_json_and_headers() {
        let base = std::env::temp_dir().join(format!("music-test-{}", rand::random::<u64>()));
        let cache = CacheManager::temporary(&base);
        let client = NeteaseClient::new(cache.clone());
        let (tx, _rx) = crossbeam_channel::unbounded();
        let ctx = ServerCtx::new(cache.clone(), client, "test".into(), tx);
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let get = |path: &str| {
            let mut client = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
            write!(client, "GET {path} HTTP/1.1\r\nHost: localhost\r\n\r\n").unwrap();
            handle_conn(listener.accept().unwrap().0, ctx.clone()).unwrap();
            let mut response = String::new();
            client.read_to_string(&mut response).unwrap();
            let (head, body) = response.split_once("\r\n\r\n").unwrap();
            assert!(head.starts_with("HTTP/1.1 200 OK"));
            assert!(head.contains("Content-Type: application/json; charset=utf-8"));
            assert!(head.contains("Cache-Control: no-store"));
            assert!(head.contains(&format!("Content-Length: {}", body.len())));
            serde_json::from_str::<Value>(body).unwrap()
        };
        let lyrics = json!({"lines":[{"text":"测试","words":[{"t":"音","s":0.5,"e":1.0}]}]});
        let home = json!({"dailySongs":[{"title":"测试"}],"playlists":[]});
        cache.put_meta("home_0", &home);
        cache.put_meta("lyric_42", &lyrics);
        assert_eq!(get("/api/home"), home);
        assert_eq!(get("/api/song/lyrics?id=42"), lyrics);
        let updated = json!({"lines":[]});
        cache.put_meta("lyric_42", &updated);
        assert_eq!(get("/api/song/lyrics?id=42"), lyrics);
        ctx.client.clear_data_caches(false);
        assert_eq!(get("/api/song/lyrics?id=42"), updated);
        let playlist = json!({"playlist":{"id":11},"songs":[{"id":42}]});
        cache.put_meta("pl_11_160", &playlist);
        assert_eq!(get("/api/playlist/detail?id=11&limit=160"), playlist);
        let first = ctx.client.get_playlist_detail(11, 160).unwrap();
        assert!(Arc::ptr_eq(&first, &ctx.client.get_playlist_detail(11, 160).unwrap()));
        assert_eq!(cache.get_stats(true)["metaCount"], 3);
        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn image_hits_share_bytes_and_keep_recent_entries() {
        let mut cache = ImgLru::new();
        let data = Arc::new(vec![1; 1024]);
        for i in 0..48 {
            cache.put(&i.to_string(), data.clone(), "image/png");
        }
        assert!(Arc::ptr_eq(&data, &cache.get("0").unwrap().0));
        cache.put("new", data, "image/png");
        assert!(cache.get("0").is_some());
        assert!(cache.get("1").is_none());
        assert_eq!(cache.total_bytes, 48 * 1024);
        cache.clear();
        assert!(cache.get("0").is_none());
    }

    #[test]
    fn offline_audio_ranges() {
        let file = std::env::temp_dir().join(format!("range-{}.mp3", rand::random::<u64>()));
        fs::write(&file, b"0123456789").unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        for (range, status, payload) in [
            (None, "200 OK", "0123456789"),
            (Some("bytes=0-3"), "206 Partial Content", "0123"),
            (Some("bytes=6-"), "206 Partial Content", "6789"),
            (Some("bytes=-2"), "206 Partial Content", "89"),
            (Some("bytes=10-"), "416 Range Not Satisfiable", ""),
        ] {
            let mut client = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
            let (mut server, _) = listener.accept().unwrap();
            serve_local_audio(&mut server, &file, range).unwrap();
            drop(server);
            let mut response = String::new();
            client.read_to_string(&mut response).unwrap();
            let (head, body) = response.split_once("\r\n\r\n").unwrap();
            assert!(head.starts_with(&format!("HTTP/1.1 {status}")));
            assert!(head.contains(&format!("Content-Length: {}", payload.len())));
            assert_eq!(body, payload);
        }
        fs::remove_file(file).unwrap();
    }
}
