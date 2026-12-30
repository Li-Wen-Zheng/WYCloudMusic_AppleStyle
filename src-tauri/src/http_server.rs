//! Lean pure-Rust HTTP/1.1 localhost server for Tauri v2 frontend.
//! Serves exact v1 HTML/CSS/JS assets (disk-first + embedded fallback), all /api/* routes,
//! RAM LRU + single-flight image proxy, streaming tee-cached audio proxy with HTTP Range 206,
//! and token-authenticated /api/win/* window commands.

use crate::cache::{app_data_dir, app_root, audio_ctype_for_path, custom_css_path, detect_image_ctype, CacheManager};
use crate::netease::NeteaseClient;
use crate::win32::open_path;
use parking_lot::Mutex;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{BufRead, BufReader, BufWriter, Read, Seek, SeekFrom, Write};
use std::net::{TcpListener, TcpStream};
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, UNIX_EPOCH};

fn fnv1a_64(bytes: &[u8]) -> u64 {
    let mut h: u64 = 0xcbf29ce484222325;
    for &b in bytes {
        h ^= b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    h
}

fn embedded_asset(rel: &str) -> Option<(&'static [u8], &'static str)> {
    let bytes: &'static [u8] = include!(concat!(env!("OUT_DIR"), "/assets.rs"));
    Some((bytes, mime_for(rel)))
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
    entries: HashMap<String, (Image, u64)>,
    pending: HashMap<String, Arc<OnceLock<Option<ImageResult>>>>,
    seq: u64,
    total_bytes: usize,
    max_items: usize,
    max_bytes: usize,
}

impl ImgLru {
    #[cfg(test)]
    fn new() -> Self {
        Self::with_limits(48, 12 * 1024 * 1024)
    }
    fn with_limits(max_items: usize, max_bytes: usize) -> Self {
        Self {
            entries: HashMap::new(),
            pending: HashMap::new(),
            seq: 0,
            total_bytes: 0,
            max_items,
            max_bytes,
        }
    }
    fn get(&mut self, url: &str) -> Option<Image> {
        let entry = self.entries.get_mut(url)?;
        self.seq += 1;
        entry.1 = self.seq;
        Some(entry.0.clone())
    }
    fn put(&mut self, url: &str, data: Arc<Vec<u8>>, ctype: &'static str) {
        if data.is_empty() || data.len() > 2 * 1024 * 1024 {
            return;
        }
        if let Some(((old, _), _)) = self.entries.remove(url) {
            self.total_bytes = self.total_bytes.saturating_sub(old.len());
        }
        self.seq += 1;
        self.total_bytes += data.len();
        self.entries.insert(url.to_string(), ((data, ctype), self.seq));
        while self.entries.len() > self.max_items || self.total_bytes > self.max_bytes {
            let Some(oldest_key) = self
                .entries
                .iter()
                .min_by_key(|(_, (_, s))| *s)
                .map(|(k, _)| k.clone())
            else {
                break;
            };
            if let Some(((ev, _), _)) = self.entries.remove(&oldest_key) {
                self.total_bytes = self.total_bytes.saturating_sub(ev.len());
            }
        }
    }
    fn clear(&mut self) {
        self.entries.clear();
        self.entries.shrink_to_fit();
        self.pending.clear();
        self.pending.shrink_to_fit();
        self.seq = 0;
        self.total_bytes = 0;
    }
    fn trim_entries(&mut self) {
        self.entries.clear();
        self.entries.shrink_to_fit();
        self.seq = 0;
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
            img_lru: Arc::new(Mutex::new(ImgLru::with_limits(64, 2 * 1024 * 1024))),
        }
    }

    pub fn trim_memory(&self) {
        self.img_lru.lock().trim_entries();
        self.client.trim_memory();
        self.cache.trim_memory();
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
    let (tx, rx) = crossbeam_channel::unbounded::<TcpStream>();
    let idle_workers = Arc::new(AtomicUsize::new(0));
    let total_workers = Arc::new(AtomicUsize::new(0));

    let spawn_worker = |rx: crossbeam_channel::Receiver<TcpStream>,
                        ctx: ServerCtx,
                        idle: Arc<AtomicUsize>,
                        total: Arc<AtomicUsize>| {
        total.fetch_add(1, Ordering::Relaxed);
        let _ = std::thread::Builder::new()
            .name("http-worker".into())
            .spawn(move || {
                loop {
                    idle.fetch_add(1, Ordering::Relaxed);
                    let next = rx.recv_timeout(Duration::from_secs(15));
                    idle.fetch_sub(1, Ordering::Relaxed);
                    match next {
                        Ok(stream) => {
                            let _ = serve_conn(stream, &ctx);
                        }
                        Err(crossbeam_channel::RecvTimeoutError::Timeout) => {
                            if total.load(Ordering::Relaxed) > 4 {
                                break;
                            }
                        }
                        Err(crossbeam_channel::RecvTimeoutError::Disconnected) => break,
                    }
                }
                total.fetch_sub(1, Ordering::Relaxed);
            });
    };

    for _ in 0..4 {
        spawn_worker(rx.clone(), ctx.clone(), idle_workers.clone(), total_workers.clone());
    }

    std::thread::Builder::new()
        .name("rust-http".into())
        .spawn(move || {
            for incoming in listener.incoming().flatten() {
                if idle_workers.load(Ordering::Relaxed) == 0
                    && total_workers.load(Ordering::Relaxed) < 64
                {
                    spawn_worker(rx.clone(), ctx.clone(), idle_workers.clone(), total_workers.clone());
                }
                let _ = tx.send(incoming);
            }
        })
        .expect("spawn http thread");
    port
}

fn write_response_ka(
    stream: &mut TcpStream,
    status: &str,
    headers: &[(&str, &str)],
    body: &[u8],
    keep_alive: bool,
) -> std::io::Result<()> {
    let conn_hdr = if keep_alive {
        "Connection: keep-alive\r\nKeep-Alive: timeout=10\r\n"
    } else {
        "Connection: close\r\n"
    };
    let mut head = String::with_capacity(160 + headers.len() * 48);
    head.push_str("HTTP/1.1 ");
    head.push_str(status);
    head.push_str("\r\nContent-Length: ");
    head.push_str(&body.len().to_string());
    head.push_str("\r\n");
    head.push_str(conn_hdr);
    for (k, v) in headers {
        head.push_str(k);
        head.push_str(": ");
        head.push_str(v);
        head.push_str("\r\n");
    }
    head.push_str("\r\n");
    if body.is_empty() {
        stream.write_all(head.as_bytes())?;
    } else if body.len() <= 256 * 1024 {
        let mut pkt = Vec::with_capacity(head.len() + body.len());
        pkt.extend_from_slice(head.as_bytes());
        pkt.extend_from_slice(body);
        stream.write_all(&pkt)?;
    } else {
        stream.write_all(head.as_bytes())?;
        stream.write_all(body)?;
    }
    stream.flush()
}

fn write_json_ka(stream: &mut TcpStream, status: &str, val: &Value, keep_alive: bool) -> std::io::Result<()> {
    let body = serde_json::to_vec(val).unwrap_or_else(|_| b"{}".to_vec());
    write_json_bytes_ka(stream, status, &body, keep_alive)
}

fn write_json_bytes_ka(stream: &mut TcpStream, status: &str, body: &[u8], keep_alive: bool) -> std::io::Result<()> {
    write_response_ka(
        stream,
        status,
        &[
            ("Content-Type", "application/json; charset=utf-8"),
            ("Cache-Control", "no-store"),
        ],
        body,
        keep_alive,
    )
}

fn serve_conn(stream: TcpStream, ctx: &ServerCtx) -> std::io::Result<()> {
    let _ = stream.set_nodelay(true);
    let _ = stream.set_write_timeout(Some(Duration::from_secs(30)));
    let mut reader = BufReader::with_capacity(8192, stream);
    let mut first = true;
    loop {
        let timeout = if first { Duration::from_secs(15) } else { Duration::from_secs(10) };
        let _ = reader.get_ref().set_read_timeout(Some(timeout));
        first = false;
        match handle_single_request(&mut reader, ctx, true) {
            Ok(true) => continue,
            _ => return Ok(()),
        }
    }
}

#[cfg(test)]
fn handle_conn(stream: TcpStream, ctx: ServerCtx) -> std::io::Result<()> {
    let _ = stream.set_nodelay(true);
    let _ = stream.set_read_timeout(Some(Duration::from_secs(15)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(30)));
    let mut reader = BufReader::with_capacity(8192, stream);
    let _ = handle_single_request(&mut reader, &ctx, false)?;
    Ok(())
}

fn handle_single_request(
    reader: &mut BufReader<TcpStream>,
    ctx: &ServerCtx,
    allow_keep_alive: bool,
) -> std::io::Result<bool> {
    let mut req_line = String::new();
    if reader.read_line(&mut req_line)? == 0 {
        return Ok(false);
    }
    let mut parts = req_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let target = parts.next().unwrap_or("/");
    let http_ver = parts.next().unwrap_or("HTTP/1.1");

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

    let keep_alive = allow_keep_alive
        && http_ver == "HTTP/1.1"
        && !headers
            .get("connection")
            .is_some_and(|v| v.to_ascii_lowercase().contains("close"));

    if method == "POST" && target.starts_with("/api/win/pcm?") {
        if headers.get("x-app-token") != Some(&ctx.token) {
            write_response_ka(reader.get_mut(), "403 Forbidden", &[], &[], false)?;
            return Ok(false);
        }
        if content_len == 0 || content_len > 64 * 1024 * 1024 {
            write_response_ka(reader.get_mut(), "413 Payload Too Large", &[], &[], false)?;
            return Ok(false);
        }
        let id = target.strip_prefix("/api/win/pcm?id=").and_then(|s| s.parse::<u64>().ok()).unwrap_or(0);
        let mut bytes = vec![0; content_len];
        reader.read_exact(&mut bytes)?;
        write_json_ka(reader.get_mut(), "200 OK", &crate::audio::prepare(id, bytes), keep_alive)?;
        return Ok(keep_alive);
    }
    let body_cap = content_len.min(4 * 1024 * 1024);
    let mut body_bytes = vec![0u8; body_cap];
    if !body_bytes.is_empty() {
        reader.read_exact(&mut body_bytes)?;
    }
    if content_len > body_cap {
        write_response_ka(reader.get_mut(), "413 Payload Too Large", &[], &[], false)?;
        return Ok(false);
    }

    let (path, qs_raw) = target.split_once('?').unwrap_or((target, ""));
    let qs = parse_query(qs_raw);
    let stream = reader.get_mut();

    if method == "GET" {
        match path {
            "/api/health" => {
                write_json_ka(stream, "200 OK", &json!({
                    "ok": true,
                    "engine": "tauri-v2-rust",
                    "customCssPath": custom_css_path().to_string_lossy(),
                    "cacheDir": ctx.cache.cache_dir().to_string_lossy(),
                    "appRoot": app_root().to_string_lossy(),
                }), keep_alive)?;
                return Ok(keep_alive);
            }
            "/api/client/config" => {
                let stats = if qs.get("stats").is_some_and(|v| v == "0") {
                    Value::Null
                } else {
                    ctx.cache.get_stats(false)
                };
                write_json_ka(stream, "200 OK", &json!({
                    "ok": true,
                    "config": ctx.cache.config_json(),
                    "stats": stats,
                    "customCssPath": custom_css_path().to_string_lossy(),
                }), keep_alive)?;
                return Ok(keep_alive);
            }
            "/api/cache/stats" => {
                let force = qs.get("force").map(|s| s == "1").unwrap_or(false);
                write_json_ka(stream, "200 OK", &json!({
                    "ok": true,
                    "stats": ctx.cache.get_stats(force),
                }), keep_alive)?;
                return Ok(keep_alive);
            }
            "/api/skin/custom.css" => {
                let data = fs::read(custom_css_path()).unwrap_or_default();
                write_response_ka(stream, "200 OK", &[
                    ("Content-Type", "text/css; charset=utf-8"),
                    ("Cache-Control", "no-store"),
                ], &data, keep_alive)?;
                return Ok(keep_alive);
            }
            "/api/account" => {
                let refresh = qs.get("refresh").map(|s| s == "1").unwrap_or(false);
                write_json_ka(stream, "200 OK", &ctx.client.get_account(refresh), keep_alive)?;
                return Ok(keep_alive);
            }
            "/api/login/qr/check" => {
                let key = qs.get("key").map(|s| s.as_str()).unwrap_or("");
                if key.is_empty() {
                    write_json_ka(stream, "400 Bad Request", &json!({ "code": 400, "message": "缺少 key" }), keep_alive)?;
                    return Ok(keep_alive);
                }
                match ctx.client.qr_check(key) {
                    Ok(v) => write_json_ka(stream, "200 OK", &v, keep_alive)?,
                    Err(e) => write_json_ka(stream, "500 Internal Server Error", &json!({ "ok": false, "error": e }), keep_alive)?,
                }
                return Ok(keep_alive);
            }
            "/api/home" => {
                write_json_bytes_ka(stream, "200 OK", &ctx.client.get_home(), keep_alive)?;
                return Ok(keep_alive);
            }
            "/api/user/playlists" => {
                let pls = ctx.client.get_user_playlists();
                write_json_ka(stream, "200 OK", &json!({
                    "playlists": pls,
                    "stats": ctx.client.account_stats(),
                }), keep_alive)?;
                return Ok(keep_alive);
            }
            "/api/playlist/detail" => {
                let pid = qs.get("id").and_then(|s| s.parse().ok()).unwrap_or(0);
                let lim = qs.get("limit").and_then(|s| s.parse().ok()).unwrap_or(200);
                match ctx.client.get_playlist_detail(pid, lim) {
                    Ok(body) => write_json_bytes_ka(stream, "200 OK", &body, keep_alive)?,
                    Err(e) => write_json_ka(stream, "500 Internal Server Error", &json!({ "ok": false, "error": e }), keep_alive)?,
                }
                return Ok(keep_alive);
            }
            "/api/search" => {
                let q = qs.get("q").map(|s| s.as_str()).unwrap_or("");
                let stype = qs.get("type").and_then(|s| s.parse().ok()).unwrap_or(1);
                let lim = qs.get("limit").and_then(|s| s.parse().ok()).unwrap_or(30);
                let offset = qs.get("offset").and_then(|s| s.parse().ok()).unwrap_or(0);
                write_json_ka(stream, "200 OK", &ctx.client.search(q, stype, lim, offset), keep_alive)?;
                return Ok(keep_alive);
            }
            "/api/song/url" => {
                let sid: i64 = qs.get("id").and_then(|s| s.parse().ok()).unwrap_or(0);
                let level = qs.get("level").map(|s| s.as_str()).unwrap_or("exhigh");
                let nocache = qs.get("nocache").map(|s| s == "1").unwrap_or(false);
                let offline = qs.get("offline").is_some_and(|v| v == "1");
                let ext = qs.get("ext").map(String::as_str);
                let cached = |level: &str| {
                    ctx.cache.cached_variant(sid, level, ext).map(|p| {
                        let sz = fs::metadata(&p).map(|m| m.len()).unwrap_or(0);
                        let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("mp3");
                        json!({
                            "ok": true,
                            "url": "",
                            "cached": true,
                            "level": level,
                            "br": if ext.eq_ignore_ascii_case("flac") { 999000 } else { 0 },
                            "size": sz,
                            "type": ext,
                            "isTrial": false,
                        })
                    })
                };
                if !nocache && (offline || ctx.cache.config().cache_audio) {
                    if let Some(hit) = cached(level) {
                        write_json_ka(stream, "200 OK", &hit, keep_alive)?;
                        return Ok(keep_alive);
                    }
                }
                let mut result = if offline { json!({"ok":false,"networkError":true,"error":"当前歌曲未缓存"}) }
                    else { ctx.client.get_song_url(sid, level, nocache) };
                if !nocache && ext.is_none() && result["networkError"] == true {
                    if let Some(hit) = ctx.cache.alternate_level(sid).and_then(cached) { result = hit; }
                }
                write_json_ka(stream, "200 OK", &result, keep_alive)?;
                return Ok(keep_alive);
            }
            "/api/song/lyrics" => {
                let sid: i64 = qs.get("id").and_then(|s| s.parse().ok()).unwrap_or(0);
                write_json_bytes_ka(stream, "200 OK", &ctx.client.get_lyrics(sid), keep_alive)?;
                return Ok(keep_alive);
            }
            "/api/song/comments" => {
                let sid: i64 = qs.get("id").and_then(|s| s.parse().ok()).unwrap_or(0);
                let lim = qs.get("limit").and_then(|s| s.parse().ok()).unwrap_or(25);
                let off = qs.get("offset").and_then(|s| s.parse().ok()).unwrap_or(0);
                write_json_bytes_ka(stream, "200 OK", &ctx.client.get_comments(sid, lim, off), keep_alive)?;
                return Ok(keep_alive);
            }
            "/api/proxy/image" => {
                let raw = qs.get("url").map(|s| s.as_str()).unwrap_or("");
                if !is_allowed_proxy_url(raw) {
                    write_response_ka(stream, "403 Forbidden", &[], &[], keep_alive)?;
                    return Ok(keep_alive);
                }
                match ctx.fetch_image_cached(raw) {
                    Some((data, ctype, st)) => write_response_ka(stream, "200 OK", &[
                        ("Content-Type", ctype),
                        ("Access-Control-Allow-Origin", "*"),
                        ("Cache-Control", "public, max-age=31536000, immutable"),
                        ("X-Cache", st),
                    ], &data, keep_alive)?,
                    None => write_response_ka(stream, "502 Bad Gateway", &[], &[], keep_alive)?,
                }
                return Ok(keep_alive);
            }
            "/api/proxy/audio" => {
                serve_proxy_audio(stream, ctx, &qs, headers.get("range").map(|s| s.as_str()))?;
                return Ok(false);
            }
            _ => {
                // Static UI files: prefer <app_root>/ui/<rel>, fallback to embedded, with ETag 304!
                let rel = if path == "/" || path.is_empty() { "index.html" } else { path.trim_start_matches('/') };
                if rel == "custom.css" || rel.contains("..") {
                    write_response_ka(stream, "404 Not Found", &[], &[], keep_alive)?;
                    return Ok(keep_alive);
                }
                let inm = headers.get("if-none-match").map(|s| s.as_str());
                let disk_path = app_root().join("ui").join(rel);
                if let Ok(meta) = fs::metadata(&disk_path) {
                    if meta.is_file() {
                        let ctype = mime_for(rel);
                        let cc = if ctype.starts_with("image/") { "public, max-age=86400" } else { "no-cache" };
                        let mtime = meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_nanos()).unwrap_or(0);
                        let etag = format!("\"d-{}-{}\"", meta.len(), mtime);
                        if inm == Some(etag.as_str()) {
                            write_response_ka(stream, "304 Not Modified", &[("ETag", &etag), ("Cache-Control", cc)], &[], keep_alive)?;
                            return Ok(keep_alive);
                        }
                        if let Ok(data) = fs::read(&disk_path) {
                            write_response_ka(stream, "200 OK", &[
                                ("Content-Type", ctype),
                                ("Cache-Control", cc),
                                ("ETag", &etag),
                            ], &data, keep_alive)?;
                            return Ok(keep_alive);
                        }
                    }
                }
                if let Some((data, ctype)) = embedded_asset(rel) {
                    let cc = if ctype.starts_with("image/") { "public, max-age=86400" } else { "no-cache" };
                    let etag = format!("\"e-{}-{:x}\"", data.len(), fnv1a_64(data));
                    if inm == Some(etag.as_str()) {
                        write_response_ka(stream, "304 Not Modified", &[("ETag", &etag), ("Cache-Control", cc)], &[], keep_alive)?;
                        return Ok(keep_alive);
                    }
                    write_response_ka(stream, "200 OK", &[
                        ("Content-Type", ctype),
                        ("Cache-Control", cc),
                        ("ETag", &etag),
                    ], data, keep_alive)?;
                    return Ok(keep_alive);
                }
                write_response_ka(stream, "404 Not Found", &[], &[], keep_alive)?;
                return Ok(keep_alive);
            }
        }
    }

    if method == "POST" {
        let payload: Value = serde_json::from_slice(&body_bytes).unwrap_or_else(|_| json!({}));
        // Window bridge endpoints (require per-launch random token)
        if let Some(cmd) = path.strip_prefix("/api/win/") {
            let tok = headers.get("x-app-token").map(|s| s.as_str()).unwrap_or("");
            if tok != ctx.token {
                write_response_ka(stream, "403 Forbidden", &[], &[], keep_alive)?;
                return Ok(keep_alive);
            }
            handle_win_cmd(stream, ctx, cmd, &payload, keep_alive)?;
            return Ok(keep_alive);
        }
        match path {
            "/api/client/config" => {
                match ctx.cache.update_config_patch(&payload) {
                    Ok(cfg) => write_json_ka(stream, "200 OK", &json!({
                        "ok": true,
                        "config": cfg,
                        "stats": ctx.cache.get_stats(false),
                    }), keep_alive)?,
                    Err(e) => write_json_ka(stream, "400 Bad Request", &json!({ "ok": false, "error": e }), keep_alive)?,
                }
                return Ok(keep_alive);
            }
            "/api/cache/clear" => {
                let cat = payload.get("category").and_then(|v| v.as_str()).unwrap_or("all");
                if cat == "all" || cat == "images" {
                    ctx.img_lru.lock().clear();
                }
                if cat == "all" || cat == "meta" {
                    ctx.client.clear_data_caches(false);
                }
                write_json_ka(stream, "200 OK", &ctx.cache.clear_cache(cat), keep_alive)?;
                return Ok(keep_alive);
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
                write_json_ka(stream, "200 OK", &json!({ "ok": true, "path": folder.to_string_lossy() }), keep_alive)?;
                return Ok(keep_alive);
            }
            "/api/song/prefetch" => {
                if !ctx.cache.config().preload_next {
                    write_json_ka(stream, "200 OK", &json!({ "ok": true, "skipped": true }), keep_alive)?;
                    return Ok(keep_alive);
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
                write_json_ka(stream, "200 OK", &json!({ "ok": true }), keep_alive)?;
                return Ok(keep_alive);
            }
            "/api/login/qr/create" => {
                match ctx.client.qr_create() {
                    Ok(v) => write_json_ka(stream, "200 OK", &v, keep_alive)?,
                    Err(e) => write_json_ka(stream, "500 Internal Server Error", &json!({ "ok": false, "error": e }), keep_alive)?,
                }
                return Ok(keep_alive);
            }
            "/api/logout" => {
                write_json_ka(stream, "200 OK", &ctx.client.logout(), keep_alive)?;
                return Ok(keep_alive);
            }
            "/api/song/like" => {
                let sid = payload.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
                let like = payload.get("like").and_then(|v| v.as_bool()).unwrap_or(true);
                write_json_ka(stream, "200 OK", &ctx.client.toggle_like(sid, like), keep_alive)?;
                return Ok(keep_alive);
            }
            "/api/skin/open" => {
                let p = custom_css_path();
                open_path(&p);
                write_json_ka(stream, "200 OK", &json!({ "ok": true, "path": p.to_string_lossy() }), keep_alive)?;
                return Ok(keep_alive);
            }
            _ => {
                write_response_ka(stream, "404 Not Found", &[], &[], keep_alive)?;
                return Ok(keep_alive);
            }
        }
    }

    write_response_ka(stream, "405 Method Not Allowed", &[], &[], keep_alive)?;
    Ok(keep_alive)
}

fn handle_win_cmd(stream: &mut TcpStream, ctx: &ServerCtx, cmd: &str, payload: &Value, keep_alive: bool) -> std::io::Result<()> {
    match cmd {
        "cached_audio" => {
            let id = payload["id"].as_u64().unwrap_or(0);
            let song = payload["song"].as_i64().unwrap_or(0);
            let level = payload["level"].as_str().unwrap_or("exhigh");
            let valid_level = matches!(level, "standard" | "higher" | "exhigh" | "lossless" | "hires");
            let ext = payload["ext"].as_str();
            let cached_path = (song > 0 && valid_level)
                .then(|| ctx.cache.cached_variant(song, level, ext))
                .flatten();
            let value = if let Some(path) = cached_path {
                crate::audio::prepare_file(id, path)
            } else if let Some(raw_url) = payload["url"].as_str().filter(|u| !u.is_empty() && is_allowed_proxy_url(u)) {
                // Download directly in Rust (tee-caching to disk if enabled) instead of
                // bouncing 50MB through WebView2 ArrayBuffer + POST /api/win/pcm!
                download_and_prepare_native(ctx, id, song, level, raw_url)
            } else {
                json!({"ok":false,"error":"本地缓存不可用"})
            };
            write_json_ka(stream, "200 OK", &value, keep_alive)
        }
        "audio" => write_json_ka(stream, "200 OK", &crate::audio::command(payload), keep_alive),
        "store" => write_json_ka(stream, "200 OK", &crate::store::command(payload), keep_alive),
        "library" => write_json_ka(stream, "200 OK", &ctx.client.library(payload), keep_alive),
        "report_listening" => write_json_ka(stream, "200 OK", &ctx.client.report_listening(payload), keep_alive),
        "account_level" => {
            let uid = payload["userId"].as_i64().unwrap_or(0);
            write_json_ka(stream, "200 OK", &ctx.client.account_level(uid), keep_alive)
        }
        "start_drag" => {
            let _ = ctx.win_tx.send(WinCommand::StartDrag);
            write_json_ka(stream, "200 OK", &json!({ "ok": true }), keep_alive)
        }
        "minimize" => {
            let _ = ctx.win_tx.send(WinCommand::Minimize);
            write_json_ka(stream, "200 OK", &json!({ "ok": true }), keep_alive)
        }
        "toggle_maximize" => {
            let (tx, rx) = crossbeam_channel::bounded(1);
            let _ = ctx.win_tx.send(WinCommand::ToggleMaximize(tx));
            let m = rx.recv_timeout(Duration::from_secs(2)).unwrap_or(false);
            write_json_ka(stream, "200 OK", &json!({ "value": m }), keep_alive)
        }
        "toggle_ontop" => {
            let (tx, rx) = crossbeam_channel::bounded(1);
            let _ = ctx.win_tx.send(WinCommand::ToggleOnTop(tx));
            let p = rx.recv_timeout(Duration::from_secs(2)).unwrap_or(false);
            write_json_ka(stream, "200 OK", &json!({ "value": p }), keep_alive)
        }
        "close" => {
            let _ = ctx.win_tx.send(WinCommand::Close);
            write_json_ka(stream, "200 OK", &json!({ "ok": true }), keep_alive)
        }
        "force_exit" => {
            let _ = ctx.win_tx.send(WinCommand::ForceExit);
            write_json_ka(stream, "200 OK", &json!({ "ok": true }), keep_alive)
        }
        "pick_cache_dir" => {
            let initial = payload.get("initial").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let (tx, rx) = crossbeam_channel::bounded(1);
            let _ = ctx.win_tx.send(WinCommand::PickCacheDir { initial, reply: tx });
            let path = rx.recv_timeout(Duration::from_secs(120)).unwrap_or_default();
            write_json_ka(stream, "200 OK", &json!({ "value": path }), keep_alive)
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
            write_json_ka(stream, "200 OK", &json!({ "value": target.to_string_lossy() }), keep_alive)
        }
        "open_custom_css" => {
            let p = custom_css_path();
            open_path(&p);
            write_json_ka(stream, "200 OK", &json!({ "value": p.to_string_lossy() }), keep_alive)
        }
        "update_tray_state" => {
            let text = payload.get("text").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let playing = payload.get("playing").and_then(|v| v.as_bool()).unwrap_or(false);
            let _ = ctx.win_tx.send(WinCommand::UpdateTray { text, playing });
            write_json_ka(stream, "200 OK", &json!({ "ok": true }), keep_alive)
        }
        _ => write_response_ka(stream, "404 Not Found", &[], &[], keep_alive),
    }
}

fn download_and_prepare_native(ctx: &ServerCtx, id: u64, song_id: i64, level: &str, raw_url: &str) -> Value {
    if !crate::audio::is_pending(id) {
        return json!({"ok":false});
    }
    let Ok(mut resp) = ctx.client.proxy_http.get(raw_url).header("Referer", "https://music.163.com/").send() else {
        return json!({"ok":false,"error":"音频下载失败"});
    };
    if !resp.status().is_success() {
        return json!({"ok":false,"error":"音频下载失败"});
    }
    let ctype = resp.headers().get("content-type").and_then(|v| v.to_str().ok()).unwrap_or("audio/mpeg").to_string();
    let cl = resp.headers().get("content-length").and_then(|v| v.to_str().ok()).and_then(|s| s.parse::<u64>().ok());
    if cl.is_some_and(|n| n > 256 * 1024 * 1024) {
        return json!({"ok":false,"error":"音频文件过大"});
    }
    let want_cache = song_id > 0 && ctx.cache.config().cache_audio;
    if want_cache {
        let target = ctx.cache.audio_target_path(song_id, level, &ctype, raw_url);
        let part = target.with_extension(format!("part.{}", rand::random::<u32>()));
        if let Ok(fp) = File::create(&part) {
            let mut writer = BufWriter::with_capacity(256 * 1024, fp);
            let mut buf = [0u8; 65536];
            let mut total = 0u64;
            let mut ok = true;
            loop {
                if !crate::audio::is_pending(id) {
                    ok = false;
                    break;
                }
                match resp.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        total += n as u64;
                        if total > 256 * 1024 * 1024 || writer.write_all(&buf[..n]).is_err() {
                            ok = false;
                            break;
                        }
                    }
                    Err(_) => {
                        ok = false;
                        break;
                    }
                }
            }
            if ok && writer.flush().is_ok() {
                drop(writer);
                if cl.is_none_or(|expected| total == expected) && total > 16384 {
                    ctx.cache.finalize_audio_part(&part, &target);
                    return crate::audio::prepare_file(id, target);
                }
            } else {
                drop(writer);
            }
            let _ = fs::remove_file(&part);
            if !crate::audio::is_pending(id) {
                return json!({"ok":false});
            }
        }
    }
    // Cache disabled or disk unavailable: buffer directly in Rust memory (max 128MB)
    let mut bytes = Vec::with_capacity(cl.unwrap_or(0).min(16 * 1024 * 1024) as usize);
    let mut buf = [0u8; 65536];
    loop {
        if !crate::audio::is_pending(id) {
            return json!({"ok":false});
        }
        match resp.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => {
                if bytes.len() + n > 128 * 1024 * 1024 {
                    return json!({"ok":false,"error":"音频文件过大"});
                }
                bytes.extend_from_slice(&buf[..n]);
            }
            Err(_) => return json!({"ok":false,"error":"音频下载中断"}),
        }
    }
    if cl.is_some_and(|expected| bytes.len() as u64 != expected) {
        return json!({"ok":false,"error":"音频不完整"});
    }
    crate::audio::prepare(id, bytes)
}

fn serve_local_audio(stream: &mut TcpStream, path: &Path, range_hdr: Option<&str>) -> std::io::Result<()> {
    let mut fp = File::open(path)?;
    let file_size = fp.metadata()?.len();
    let ctype = audio_ctype_for_path(path);
    let (start, len, header) = match parse_byte_range(range_hdr, file_size) {
        Some(Err(())) => {
            let cr = format!("bytes */{}", file_size);
            return write_response_ka(stream, "416 Range Not Satisfiable", &[("Content-Range", &cr)], &[], false);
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
    let nocache = qs.get("nocache").is_some_and(|v| v == "1");

    if song_id > 0 && !nocache && (raw_url.is_empty() || ctx.cache.config().cache_audio) {
        if let Some(cached) = ctx.cache.cached_variant(song_id, level, qs.get("ext").map(String::as_str)) {
            return serve_local_audio(stream, &cached, range_hdr);
        }
    }
    if !is_allowed_proxy_url(raw_url) {
        return write_response_ka(stream, "403 Forbidden", &[], &[], false);
    }

    let mut req = ctx.client.proxy_http.get(raw_url).header("Referer", "https://music.163.com/");
    if let Some(rh) = range_hdr {
        req = req.header("Range", rh);
    }
    let mut resp = match req.send() {
        Ok(r) => r,
        Err(_) => return write_response_ka(stream, "502 Bad Gateway", &[], &[], false),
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
            Ok(fp) => (Some(target), Some(part), Some(BufWriter::with_capacity(256 * 1024, fp))),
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
    let flushed = match part_fp.as_mut() {
        Some(fp) => fp.flush().is_ok(),
        None => true,
    };
    drop(part_fp);
    if !client_broken && flushed {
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

    #[test]
    fn keep_alive_reuses_single_tcp_connection() {
        let base = std::env::temp_dir().join(format!("ka-test-{}", rand::random::<u64>()));
        let cache = CacheManager::temporary(&base);
        let client = NeteaseClient::new(cache.clone());
        let (tx, _rx) = crossbeam_channel::unbounded();
        let ctx = ServerCtx::new(cache, client, "tok".into(), tx);
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let srv = std::thread::spawn(move || {
            let (conn, _) = listener.accept().unwrap();
            serve_conn(conn, &ctx).unwrap();
        });
        let mut sock = TcpStream::connect(addr).unwrap();
        sock.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
        write!(
            sock,
            "GET /api/health HTTP/1.1\r\nHost: localhost\r\n\r\n\
             GET /api/health HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n"
        )
        .unwrap();
        let mut resp = String::new();
        sock.read_to_string(&mut resp).unwrap();
        srv.join().unwrap();
        assert_eq!(resp.matches("HTTP/1.1 200 OK").count(), 2);
        assert!(resp.contains("Connection: keep-alive"));
        assert!(resp.contains("Connection: close"));
        fs::remove_dir_all(base).unwrap();
    }
}
