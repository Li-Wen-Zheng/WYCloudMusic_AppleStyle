//! Pure-Rust NetEase Cloud Music API client matching Python v1 JSON schemas field-for-field.

use crate::cache::{unix_now, CacheManager};
use crate::crypto::{eapi_encrypt, weapi_encrypt};
use crate::json_cache::{JsonBody, JsonCache};
use crate::win32::{dpapi_protect, dpapi_unprotect};
use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use flate2::read::GzDecoder;
use image::{ImageBuffer, Rgba};
use parking_lot::{Mutex, RwLock};
use qrcode::QrCode;
use rand::Rng;
use reqwest::blocking::Client;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Cursor;
use std::path::PathBuf;
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

mod library;

const UA_WEB: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

fn read_json_resp(resp: reqwest::blocking::Response) -> Result<Value, String> {
    let is_gzip = resp
        .headers()
        .get(reqwest::header::CONTENT_ENCODING)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|s| s.to_ascii_lowercase().contains("gzip"));
    if is_gzip {
        let dec = GzDecoder::new(resp);
        serde_json::from_reader::<_, Value>(dec).map_err(|e| format!("error decoding response body: {e}"))
    } else {
        resp.json::<Value>().map_err(|e| e.to_string())
    }
}

#[derive(Default)]
struct State {
    cookies: HashMap<String, String>,
    profile: Option<Value>,
    liked_ids: Arc<HashSet<i64>>,
    liked_playlist_id: Option<i64>,
    user_playlists_count: usize,
    home_cache: Option<(Instant, JsonBody)>,
    upl_cache: Option<(Instant, Vec<Value>)>,
    pl_cache: HashMap<(i64, i32), (Instant, JsonBody)>,
    url_cache: HashMap<(i64, String), (Instant, Value)>,
    swr_inflight: HashSet<String>,
}

impl State {
    fn account_cookies(&self, uid: i64) -> Option<HashMap<String, String>> {
        if uid <= 0 || self.profile.as_ref()?["userId"] != uid || self.cookies.get("MUSIC_U")?.is_empty() {
            return None;
        }
        Some(self.cookies.clone())
    }
}

fn listening_log(event: &Value) -> Option<Value> {
    let id = event["id"].as_i64().filter(|id| *id > 0)?;
    let mut details = json!({
        "type": "song", "id": id, "content": format!("id={id}"),
        "mainsite": "1", "mainsiteWeb": "1"
    });
    let action = event["action"].as_str()?;
    match action {
        "startplay" => {}
        "play" => {
            let seconds = event["time"].as_u64().filter(|s| (1..=86400).contains(s))?;
            let end = event["end"].as_str().filter(|s| matches!(*s, "ui" | "interrupt"))?;
            details["time"] = json!(seconds);
            details["end"] = json!(end);
            details["wifi"] = json!(0);
            details["download"] = json!(0);
        }
        _ => return None,
    }
    Some(json!({ "logs": json!([{ "action": action, "json": details }]).to_string() }))
}

// Expire by absolute deadline. A disk hit must not start a new freshness period.
fn insert_timed<K: Eq + std::hash::Hash + Clone, V>(
    map: &mut HashMap<K, (Instant, V)>, key: K, value: V, ttl: Duration, capacity: usize,
) {
    let now = Instant::now();
    if map.len() >= capacity && !map.contains_key(&key) {
        map.retain(|_, (expires, _)| *expires > now);
        if map.len() >= capacity {
            if let Some(oldest) = map.iter().min_by_key(|(_, (expires, _))| *expires).map(|(k, _)| k.clone()) {
                map.remove(&oldest);
            }
        }
    }
    map.insert(key, (now + ttl, value));
}

type UrlInflight = HashMap<(i64, String), Arc<OnceLock<Value>>>;
type PlInflight = HashMap<(i64, i32), Arc<OnceLock<Result<JsonBody, String>>>>;

#[derive(Clone)]
pub struct NeteaseClient {
    http: Client,
    pub proxy_http: Client,
    cache: CacheManager,
    state: Arc<RwLock<State>>,
    lyrics: Arc<JsonCache<i64>>,
    comments: Arc<JsonCache<(i64, i32, i32)>>,
    url_inflight: Arc<Mutex<UrlInflight>>,
    pl_inflight: Arc<Mutex<PlInflight>>,
    dpapi_path: PathBuf,
    legacy_json_path: PathBuf,
}

impl NeteaseClient {
    pub fn new(cache: CacheManager) -> Self {
        let http = Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(12))
            .pool_max_idle_per_host(4)
            .user_agent(UA_WEB)
            .build()
            .expect("http client");
        let proxy_http = Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(20))
            .pool_max_idle_per_host(8)
            .user_agent(UA_WEB)
            .build()
            .expect("proxy http client");
        let data_dir = cache.data_dir().to_path_buf();
        let me = Self {
            http,
            proxy_http,
            cache,
            state: Arc::new(RwLock::new(State::default())),
            lyrics: Arc::new(JsonCache::new(48, Duration::from_secs(30 * 86400))),
            comments: Arc::new(JsonCache::new(16, Duration::from_secs(120))),
            url_inflight: Arc::new(Mutex::new(HashMap::new())),
            pl_inflight: Arc::new(Mutex::new(HashMap::new())),
            dpapi_path: data_dir.join("session.dpapi"),
            legacy_json_path: data_dir.join("session.json"),
        };
        me.load_session();
        me
    }

    /// Release rebuildable RAM caches when hidden in tray or minimized (session/cookies & disk caches remain intact).
    pub fn trim_memory(&self) {
        self.comments.clear();
        self.lyrics.clear();
        let now = Instant::now();
        let mut g = self.state.write();
        g.pl_cache.clear();
        g.pl_cache.shrink_to_fit();
        g.url_cache.retain(|_, (expires, _)| *expires > now);
        g.url_cache.shrink_to_fit();
    }

    fn default_cookies(map: &mut HashMap<String, String>) {
        map.entry("os".into()).or_insert_with(|| "pc".into());
        map.entry("appver".into()).or_insert_with(|| "3.1.3.203419".into());
    }

    fn load_session(&self) {
        let mut parsed: Option<Value> = None;
        if let Ok(enc) = fs::read(&self.dpapi_path) {
            if let Some(plain) = dpapi_unprotect(&enc) {
                parsed = serde_json::from_slice(&plain).ok();
            }
        }
        if parsed.is_none() {
            if let Ok(txt) = fs::read_to_string(&self.legacy_json_path) {
                parsed = serde_json::from_str(&txt).ok();
            }
        }
        let mut g = self.state.write();
        if let Some(val) = parsed {
            if let Some(obj) = val.get("cookies").and_then(|v| v.as_object()) {
                for (k, v) in obj {
                    if let Some(s) = v.as_str() {
                        g.cookies.insert(k.clone(), s.to_string());
                    }
                }
            }
            if let Some(p) = val.get("profile") {
                if !p.is_null() {
                    g.profile = Some(p.clone());
                }
            }
        }
        Self::default_cookies(&mut g.cookies);
    }

    fn save_session(&self) {
        let payload = {
            let g = self.state.read();
            json!({
                "cookies": g.cookies,
                "profile": g.profile,
                "savedAt": unix_now() as i64,
            })
        };
        if let Ok(bytes) = serde_json::to_vec(&payload) {
            if let Some(enc) = dpapi_protect(&bytes) {
                let tmp = self.dpapi_path.with_extension("dpapi.part");
                if fs::write(&tmp, enc).is_ok() {
                    let _ = fs::rename(&tmp, &self.dpapi_path);
                }
            }
        }
    }

    fn cookie_header(cookies: &HashMap<String, String>) -> String {
        cookies
            .iter()
            .map(|(k, v)| format!("{}={}", k, v))
            .collect::<Vec<_>>()
            .join("; ")
    }

    pub fn clear_data_caches(&self, clear_disk_meta: bool) {
        {
            let mut g = self.state.write();
            g.home_cache = None;
            g.upl_cache = None;
            g.pl_cache.clear();
            g.url_cache.clear();
        }
        self.lyrics.clear();
        self.comments.clear();
        if clear_disk_meta {
            for pfx in ["home_", "upl_", "pl_"] {
                self.cache.delete_meta_prefix(pfx);
            }
        }
    }

    fn capture_set_cookies(&self, resp: &reqwest::blocking::Response) {
        let mut updates = Vec::new();
        for hv in resp.headers().get_all(reqwest::header::SET_COOKIE).iter() {
            if let Ok(s) = hv.to_str() {
                if let Some(kv) = s.split(';').next() {
                    if let Some((k, v)) = kv.split_once('=') {
                        let key = k.trim();
                        if !key.is_empty() {
                            updates.push((key.to_string(), v.trim().to_string()));
                        }
                    }
                }
            }
        }
        if !updates.is_empty() {
            let mut g = self.state.write();
            for (k, v) in updates {
                if v.is_empty() {
                    g.cookies.remove(&k);
                } else {
                    g.cookies.insert(k, v);
                }
            }
        }
    }

    fn weapi(&self, path: &str, payload: Value, capture_cookies: bool) -> Result<Value, String> {
        let cookies = self.state.read().cookies.clone();
        self.send_weapi(path, payload, capture_cookies, cookies)
    }

    fn send_weapi(&self, path: &str, mut payload: Value, capture_cookies: bool, mut cookies: HashMap<String, String>) -> Result<Value, String> {
        // Web playback logs use a separate host and a browser session. Keep the
        // desktop markers on the original session for song URL requests.
        let logging = path == "feedback/weblog";
        let host = if logging {
            cookies.retain(|key, _| !matches!(key.as_str(), "os" | "appver" | "channel"));
            "clientlogusf.music.163.com"
        } else {
            "music.163.com"
        };
        let csrf = cookies.get("__csrf").cloned().unwrap_or_default();
        let mut url = format!("https://{host}/weapi/{}", path.trim_start_matches('/'));
        if logging || !csrf.is_empty() {
            if let Some(obj) = payload.as_object_mut() {
                obj.entry("csrf_token").or_insert_with(|| Value::String(csrf.clone()));
            }
            url.push_str(&format!("?csrf_token={}", csrf));
        }
        let text = serde_json::to_string(&payload).map_err(|e| e.to_string())?;
        let form = weapi_encrypt(&text);
        let resp = self
            .http
            .post(&url)
            .header("Referer", "https://music.163.com/")
            .header("Origin", "https://music.163.com")
            .header("Accept-Encoding", "gzip")
            .header("Cookie", Self::cookie_header(&cookies))
            .form(&form)
            .send()
            .map_err(|e| e.to_string())?;
        if capture_cookies {
            self.capture_set_cookies(&resp);
        }
        read_json_resp(resp)
    }

    pub fn report_listening(&self, event: &Value) -> Value {
        let Some(body) = listening_log(event) else {
            return json!({ "ok": false, "error": "invalid" });
        };
        let uid = event["userId"].as_i64().unwrap_or(0);
        // Validate and snapshot under the same lock, before doing any I/O.
        let Some(cookies) = self.state.read().account_cookies(uid) else {
            return json!({ "ok": false, "error": "session" });
        };
        match self.send_weapi("feedback/weblog", body, false, cookies) {
            Ok(res) => json!({ "ok": res["code"] == 200 || res["code"] == "200", "code": res["code"] }),
            Err(_) => json!({ "ok": false, "error": "network" }),
        }
    }

    pub fn account_level(&self, uid: i64) -> Value {
        let Some(cookies) = self.state.read().account_cookies(uid) else {
            return json!({ "ok": false });
        };
        if let Ok(res) = self.send_weapi("user/level", json!({}), false, cookies) {
            let data = &res["data"];
            if res["code"] == 200 && (data["userId"].is_null() || data["userId"] == uid) {
                return json!({
                    "ok": true, "level": data["level"], "plays": data["nowPlayCount"],
                    "days": data["nowLoginCount"], "nextPlays": data["nextPlayCount"],
                    "nextDays": data["nextLoginCount"]
                });
            }
        }
        json!({ "ok": false })
    }

    fn eapi(&self, api_path: &str, mut payload: Value) -> Result<Value, String> {
        let norm_path = if api_path.starts_with("/api/") {
            api_path.to_string()
        } else {
            format!("/api/{}", api_path.trim_start_matches('/'))
        };
        let eapi_path = format!("/eapi/{}", &norm_path["/api/".len()..]);
        let cookies = self.state.read().cookies.clone();
        let req_id = format!(
            "{}_{}",
            (unix_now() * 1000.0) as u64,
            rand::thread_rng().gen_range(1000..9999)
        );
        let mut header = json!({
            "os": "pc",
            "appver": "3.1.3.203419",
            "channel": "netease",
            "osver": "Microsoft-Windows-11-build-26300-64bit",
            "requestId": req_id,
        });
        if let Some(mu) = cookies.get("MUSIC_U") {
            header["MUSIC_U"] = Value::String(mu.clone());
        }
        if let Some(c) = cookies.get("__csrf") {
            header["__csrf"] = Value::String(c.clone());
        }
        if let Some(obj) = payload.as_object_mut() {
            obj.insert("header".into(), header);
        }
        let text = serde_json::to_string(&payload).map_err(|e| e.to_string())?;
        let params = eapi_encrypt(&norm_path, &text);
        let url = format!("https://interface.music.163.com{}", eapi_path);
        let resp = self
            .http
            .post(&url)
            .header("User-Agent", "NeteaseMusicDesktop/3.1.3.203419")
            .header("Referer", "https://music.163.com/")
            .header("Accept-Encoding", "gzip")
            .header("Cookie", Self::cookie_header(&cookies))
            .form(&[("params", params)])
            .send()
            .map_err(|e| e.to_string())?;
        read_json_resp(resp)
    }

    pub fn has_login_cookie(&self) -> bool {
        self.state
            .read()
            .cookies
            .get("MUSIC_U")
            .map(|s| !s.is_empty())
            .unwrap_or(false)
    }

    pub fn account_stats(&self) -> Value {
        let g = self.state.read();
        json!({
            "likedCount": g.liked_ids.len(),
            "playlistCount": g.user_playlists_count,
        })
    }

    pub fn get_account(&self, force_refresh: bool) -> Value {
        if !self.has_login_cookie() {
            return json!({
                "loggedIn": false,
                "profile": Value::Null,
                "stats": { "likedCount": 0, "playlistCount": 0 },
            });
        }
        if !force_refresh {
            let g = self.state.read();
            if let Some(ref prof) = g.profile {
                return json!({
                    "loggedIn": true,
                    "profile": prof,
                    "stats": {
                        "likedCount": g.liked_ids.len(),
                        "playlistCount": g.user_playlists_count,
                    },
                });
            }
        }
        match self.weapi("w/nuser/account/get", json!({}), false) {
            Ok(res) => {
                if let Some(p) = res.get("profile").filter(|v| v.get("userId").is_some()) {
                    let prof = json!({
                        "userId": p.get("userId").and_then(|v| v.as_i64()).unwrap_or(0),
                        "nickname": p.get("nickname").and_then(|v| v.as_str()).unwrap_or("网易云用户"),
                        "avatarUrl": sized_netease_img(
                            p.get("avatarUrl").and_then(|v| v.as_str()).unwrap_or(""),
                            "120y120",
                        ),
                        "signature": p.get("signature").and_then(|v| v.as_str()).unwrap_or(""),
                        "vipType": p.get("vipType").and_then(|v| v.as_i64()).unwrap_or(0),
                    });
                    self.state.write().profile = Some(prof.clone());
                    self.save_session();
                    self.refresh_liked_ids();
                    json!({
                        "loggedIn": true,
                        "profile": prof,
                        "stats": self.account_stats(),
                    })
                } else {
                    self.state.write().profile = None;
                    json!({
                        "loggedIn": false,
                        "profile": Value::Null,
                        "stats": { "likedCount": 0, "playlistCount": 0 },
                    })
                }
            }
            Err(e) => {
                let g = self.state.read();
                json!({
                    "loggedIn": g.profile.is_some(),
                    "profile": g.profile,
                    "stats": {
                        "likedCount": g.liked_ids.len(),
                        "playlistCount": g.user_playlists_count,
                    },
                    "warning": e,
                })
            }
        }
    }

    pub fn qr_create(&self) -> Result<Value, String> {
        let res = self.weapi("login/qrcode/unikey", json!({ "type": 1 }), false)?;
        let key = res
            .get("unikey")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .ok_or_else(|| format!("无法获取登录二维码: {}", res))?
            .to_string();
        let qr_url = format!("https://music.163.com/login?codekey={}", key);
        let qr_img = make_qr_data_url(&qr_url)?;
        Ok(json!({
            "key": key,
            "qrUrl": qr_url,
            "qrImg": qr_img,
        }))
    }

    pub fn qr_check(&self, key: &str) -> Result<Value, String> {
        let res = self.weapi("login/qrcode/client/login", json!({ "key": key, "type": 1 }), true)?;
        let code = res.get("code").and_then(|v| v.as_i64()).unwrap_or(0);
        let message = res.get("message").and_then(|v| v.as_str()).unwrap_or("");
        let mut out = json!({
            "code": code,
            "message": message,
            "loggedIn": false,
        });
        if code == 803 {
            self.save_session();
            self.clear_data_caches(true);
            let acct = self.get_account(true);
            out["loggedIn"] = acct.get("loggedIn").cloned().unwrap_or(json!(false));
            if let Some(p) = acct.get("profile") {
                out["profile"] = p.clone();
            }
        }
        Ok(out)
    }

    pub fn logout(&self) -> Value {
        let _ = self.weapi("logout", json!({}), true);
        {
            let mut g = self.state.write();
            g.cookies.clear();
            Self::default_cookies(&mut g.cookies);
            g.profile = None;
            g.liked_ids = Arc::default();
            g.liked_playlist_id = None;
            g.user_playlists_count = 0;
        }
        self.clear_data_caches(true);
        let _ = fs::remove_file(&self.dpapi_path);
        let _ = fs::remove_file(&self.legacy_json_path);
        json!({ "ok": true, "loggedIn": false })
    }

    fn current_uid(&self) -> i64 {
        self.state
            .read()
            .profile
            .as_ref()
            .and_then(|p| p.get("userId"))
            .and_then(|v| v.as_i64())
            .unwrap_or(0)
    }

    pub fn refresh_liked_ids(&self) {
        let uid = self.current_uid();
        if uid <= 0 {
            return;
        }
        if let Ok(res) = self.weapi("song/like/get", json!({ "uid": uid }), false) {
            if let Some(arr) = res.get("ids").and_then(|v| v.as_array()) {
                let ids: HashSet<i64> = arr.iter().filter_map(|v| v.as_i64()).collect();
                self.state.write().liked_ids = Arc::new(ids);
            }
        }
    }

    pub fn toggle_like(&self, song_id: i64, like: bool) -> Value {
        if !self.has_login_cookie() {
            return json!({ "ok": false, "error": "请先登录网易云账号", "needLogin": true });
        }
        match self.weapi(
            "radio/like",
            json!({ "alg": "itembased", "trackId": song_id.to_string(), "like": like, "time": "3" }),
            false,
        ) {
            Ok(res) => {
                let code = res.get("code").and_then(|v| v.as_i64()).unwrap_or(0);
                if code == 200 {
                    let liked_pid = {
                        let mut g = self.state.write();
                        if like {
                            Arc::make_mut(&mut g.liked_ids).insert(song_id);
                        } else {
                            Arc::make_mut(&mut g.liked_ids).remove(&song_id);
                        }
                        g.home_cache = None;
                        if let Some(pid) = g.liked_playlist_id {
                            g.pl_cache.retain(|(p, _), _| *p != pid);
                            Some(pid)
                        } else {
                            g.pl_cache.clear();
                            None
                        }
                    };
                    self.cache.delete_meta_prefix("home_");
                    if let Some(pid) = liked_pid {
                        self.cache.delete_meta_prefix(&format!("pl_{pid}_"));
                    }
                    json!({ "ok": true, "liked": like })
                } else {
                    json!({ "ok": false, "code": code, "error": res.get("msg").and_then(|v| v.as_str()).unwrap_or("操作失败") })
                }
            }
            Err(e) => json!({ "ok": false, "error": e }),
        }
    }

    fn run_swr<F: FnOnce() + Send + 'static>(&self, key: String, f: F) {
        if !self.state.write().swr_inflight.insert(key.clone()) {
            return;
        }
        let me = self.clone();
        std::thread::spawn(move || {
            f();
            me.state.write().swr_inflight.remove(&key);
        });
    }

    fn fetch_home_live(&self) -> JsonBody {
        let logged_in = self.has_login_cookie() && self.state.read().profile.is_some();
        let uid = if logged_in { self.current_uid() } else { 0 };
        if logged_in && self.state.read().liked_ids.is_empty() {
            self.refresh_liked_ids();
        }
        let me1 = self.clone();
        let daily_handle = std::thread::spawn(move || -> Vec<Value> {
            if !logged_in {
                return Vec::new();
            }
            let liked = me1.state.read().liked_ids.clone();
            me1.weapi("v3/discovery/recommend/songs", json!({}), false)
                .ok()
                .and_then(|r| r.pointer("/data/dailySongs")?.as_array()
                    .map(|arr| arr.iter().take(20).map(|s| normalize_song(s, &liked)).collect()))
                .unwrap_or_default()
        });

        let playlists: Vec<Value> = self
            .weapi("personalized/playlist", json!({ "limit": 12, "total": true, "n": 1000 }), false)
            .ok()
            .and_then(|r| r.get("result")?.as_array()
                .map(|arr| arr.iter().take(12).map(normalize_playlist).collect()))
            .unwrap_or_default();

        let mut daily = daily_handle.join().unwrap_or_default();
        if daily.is_empty() {
            if let Ok(body) = self.get_playlist_detail(3778678, 20) {
                #[derive(serde::Deserialize)]
                struct TopSongs { songs: Vec<Value> }
                daily = serde_json::from_slice::<TopSongs>(&body).map(|d| d.songs).unwrap_or_default();
            }
        }
        let out = json!({
            "loggedIn": logged_in,
            "dailyTitle": if logged_in { "每日推荐" } else { "热歌榜精选" },
            "dailySongs": daily,
            "playlists": playlists,
        });
        let bytes = Arc::new(serde_json::to_vec(&out).expect("serialize home"));
        if !playlists.is_empty() || !daily.is_empty() {
            self.state.write().home_cache = Some((Instant::now() + Duration::from_secs(300), bytes.clone()));
            self.cache.put_meta(&format!("home_{}", uid), &out);
        }
        bytes
    }

    pub fn get_home(&self) -> JsonBody {
        if let Some((expires, ref data)) = self.state.read().home_cache {
            if expires > Instant::now() {
                return data.clone();
            }
        }
        let logged_in = self.has_login_cookie() && self.state.read().profile.is_some();
        let uid = if logged_in { self.current_uid() } else { 0 };
        let key = format!("home_{}", uid);
        if let Some((val, age)) = self.cache.read_meta(&key) {
            let remaining = (300.0 - age).max(0.0);
            let bytes = Arc::new(serde_json::to_vec(&val).expect("serialize cached home"));
            if remaining > 0.0 {
                self.state.write().home_cache =
                    Some((Instant::now() + Duration::from_secs_f64(remaining), bytes.clone()));
            } else {
                let me = self.clone();
                self.run_swr(key, move || {
                    let _ = me.fetch_home_live();
                });
            }
            return bytes;
        }
        self.fetch_home_live()
    }

    fn fetch_user_playlists_live(&self, uid: i64) -> Vec<Value> {
        let mut pls = Vec::new();
        let mut seen = HashSet::new();
        let mut offset = 0;
        loop {
            let Ok(res) = self.weapi("user/playlist", json!({
                "uid": uid, "limit": 100, "offset": offset, "includeVideo": false
            }), false) else { return pls };
            let Some(page) = res["playlist"].as_array() else { return pls };
            let before = pls.len();
            pls.extend(page.iter().filter(|p| seen.insert(p["id"].as_i64())).map(normalize_playlist));
            offset += page.len();
            if pls.len() == before || res["more"] == false || (page.len() < 100 && res["more"] != true) { break; }
        }
        if !pls.is_empty() {
            let liked_pid = pls
                .iter()
                .find(|p| p["specialType"].as_i64() == Some(5))
                .and_then(|p| p["id"].as_i64());
            let mut g = self.state.write();
            if g.profile.as_ref().and_then(|p| p["userId"].as_i64()) != Some(uid) {
                return Vec::new();
            }
            g.liked_playlist_id = liked_pid;
            g.user_playlists_count = pls.len();
            g.upl_cache = Some((Instant::now() + Duration::from_secs(300), pls.clone()));
            drop(g);
            self.cache.put_meta(&format!("upl_all_{}", uid), &json!(pls));
        }
        pls
    }

    pub fn get_user_playlists(&self) -> Vec<Value> {
        let uid = self.current_uid();
        if uid <= 0 {
            return Vec::new();
        }
        if let Some((expires, ref pls)) = self.state.read().upl_cache {
            if expires > Instant::now() {
                return pls.clone();
            }
        }
        let key = format!("upl_all_{}", uid);
        if let Some((Value::Array(pls), age)) = self.cache.read_meta(&key) {
            let remaining = (300.0 - age).max(0.0);
            let liked_pid = pls
                .iter()
                .find(|p| p["specialType"].as_i64() == Some(5))
                .and_then(|p| p["id"].as_i64());
            {
                let mut g = self.state.write();
                g.user_playlists_count = pls.len();
                if liked_pid.is_some() {
                    g.liked_playlist_id = liked_pid;
                }
                if remaining > 0.0 {
                    g.upl_cache =
                        Some((Instant::now() + Duration::from_secs_f64(remaining), pls.clone()));
                }
            }
            if remaining == 0.0 {
                let me = self.clone();
                self.run_swr(key, move || {
                    let _ = me.fetch_user_playlists_live(uid);
                });
            }
            return pls;
        }
        let result = self.fetch_user_playlists_live(uid);
        if result.is_empty() {
            if let Some((Value::Array(old), _)) = self.cache.read_meta(&format!("upl_{uid}")) {
                return old;
            }
        }
        result
    }

    fn get_songs_detail_chunk(&self, chunk: &[i64], liked: &HashSet<i64>) -> Vec<Value> {
        let c_arr: Vec<Value> = chunk.iter().map(|id| json!({ "id": id })).collect();
        let c_str = Value::Array(c_arr).to_string();
        let mut out = Vec::with_capacity(chunk.len());
        if let Ok(res) = self.weapi("v3/song/detail", json!({ "c": c_str }), false) {
            if let Some(arr) = res.get("songs").and_then(|v| v.as_array()) {
                for s in arr {
                    out.push(normalize_song(s, liked));
                }
            }
        }
        out
    }

    fn get_songs_detail(&self, ids: &[i64], liked: &HashSet<i64>) -> Vec<Value> {
        let chunks: Vec<&[i64]> = ids.chunks(200).collect();
        if chunks.len() <= 1 {
            return chunks
                .first()
                .map(|c| self.get_songs_detail_chunk(c, liked))
                .unwrap_or_default();
        }
        let mut out = Vec::with_capacity(ids.len());
        // Fetch up to 4 batches concurrently while preserving original order.
        for wave in chunks.chunks(4) {
            let results: Vec<Vec<Value>> = std::thread::scope(|scope| {
                let handles: Vec<_> = wave
                    .iter()
                    .map(|chunk| scope.spawn(|| self.get_songs_detail_chunk(chunk, liked)))
                    .collect();
                handles
                    .into_iter()
                    .map(|h| h.join().unwrap_or_default())
                    .collect()
            });
            for part in results {
                out.extend(part);
            }
        }
        out
    }

    fn playlist_body(&self, pid: i64, limit: i32, data: &Value, ttl: Duration) -> JsonBody {
        let body = Arc::new(serde_json::to_vec(data).expect("serialize playlist"));
        if !ttl.is_zero() && body.len() <= 512 * 1024 {
            insert_timed(&mut self.state.write().pl_cache, (pid, limit), body.clone(), ttl, 32);
        }
        body
    }

    fn fetch_playlist_detail_live(&self, pid: i64, limit: i32) -> Result<JsonBody, String> {
        let need_likes = {
            let g = self.state.read();
            g.profile.is_some() && g.liked_ids.is_empty()
        };
        if need_likes && self.has_login_cookie() {
            self.refresh_liked_ids();
        }
        // Zero requests the whole trackIds list. Hydrate the remainder in batches
        // instead of asking the detail endpoint for thousands of full records.
        let n = if limit == 0 { 200 } else { limit.clamp(1, 100000) };
        let res = self.weapi("v6/playlist/detail", json!({ "id": pid, "n": n, "s": 8 }), false)?;
        let pl = res.get("playlist").ok_or_else(|| "歌单不存在".to_string())?;
        let playlist = normalize_playlist(pl);
        let liked = self.state.read().liked_ids.clone();
        let count = if limit == 0 { usize::MAX } else { n as usize };
        let songs = playlist_songs(pl, count, &liked, |ids| self.get_songs_detail(ids, &liked));
        let incomplete = limit == 0 && songs.len() < playlist["trackCount"].as_u64().unwrap_or(0) as usize;
        let cacheable = !songs.is_empty() && !incomplete;
        let mut out = json!({});
        out["incomplete"] = json!(incomplete);
        out["playlist"] = playlist;
        out["songs"] = Value::Array(songs);
        let ttl = if cacheable { Duration::from_secs(120) } else { Duration::ZERO };
        let body = self.playlist_body(pid, limit, &out, ttl);
        if cacheable {
            self.cache.put_meta(&format!("pl_{}_{}", pid, limit), &out);
        }
        Ok(body)
    }

    pub fn get_playlist_detail(&self, pid: i64, limit: i32) -> Result<JsonBody, String> {
        let ck = (pid, limit);
        if let Some((expires, ref det)) = self.state.read().pl_cache.get(&ck) {
            if *expires > Instant::now() {
                return Ok(det.clone());
            }
        }
        let mk = format!("pl_{}_{}", pid, limit);
        if let Some((val, age)) = self.cache.read_meta(&mk) {
            let remaining = (180.0 - age).clamp(0.0, 120.0);
            if remaining == 0.0 {
                let me = self.clone();
                self.run_swr(mk, move || {
                    let _ = me.fetch_playlist_detail_live(pid, limit);
                });
            }
            return Ok(self.playlist_body(pid, limit, &val, Duration::from_secs_f64(remaining)));
        }
        let slot = {
            let mut inflight = self.pl_inflight.lock();
            inflight.entry(ck).or_default().clone()
        };
        let res = slot
            .get_or_init(|| {
                self.fetch_playlist_detail_live(pid, limit).or_else(|err| {
                    if limit == 0 {
                        if let Some((mut old, _)) = self.cache.read_meta(&format!("pl_{pid}_160")) {
                            old["incomplete"] = json!(true);
                            return Ok(self.playlist_body(pid, limit, &old, Duration::ZERO));
                        }
                    }
                    Err(err)
                })
            })
            .clone();
        let mut inflight = self.pl_inflight.lock();
        if inflight.get(&ck).is_some_and(|s| Arc::ptr_eq(s, &slot)) {
            inflight.remove(&ck);
        }
        res
    }

    pub fn search(&self, keyword: &str, search_type: i32, limit: i32, offset: u32) -> Value {
        let kw = keyword.trim();
        if kw.is_empty() {
            return json!({ "songs": [], "playlists": [] });
        }
        let is_playlist = search_type == 1000;
        let payload = json!({ "s": kw, "type": search_type, "limit": limit.clamp(1,100), "offset": offset, "total": true });

        let has_valid_result = |v: &Value| -> bool {
            if v.get("code").and_then(|c| c.as_i64()) != Some(200) {
                return false;
            }
            let Some(r) = v.get("result") else { return false };
            if is_playlist {
                r.get("playlists").and_then(|a| a.as_array()).is_some()
                    || r.get("playlistCount").and_then(|c| c.as_i64()) == Some(0)
            } else {
                r.get("songs").and_then(|a| a.as_array()).is_some()
                    || r.get("songCount").and_then(|c| c.as_i64()) == Some(0)
            }
        };

        let mut used_fallback = false;
        let mut res: Option<Value> = None;

        // cloudsearch/get/web rejects unauthenticated calls (code 50000005);
        // use it when logged in and fall back to search/get/web on error/guest mode.
        if self.has_login_cookie() {
            if let Ok(v) = self.weapi("cloudsearch/get/web", payload.clone(), false) {
                if has_valid_result(&v) {
                    res = Some(v);
                }
            }
        }
        if res.is_none() {
            used_fallback = true;
            if let Ok(v) = self.weapi("search/get/web", payload, false) {
                res = Some(v);
            }
        }

        let Some(res) = res.filter(has_valid_result) else {
            return json!({ "ok": false, "songs": [], "playlists": [], "total": 0 });
        };
        let result = res.get("result").unwrap_or(&Value::Null);
        if is_playlist {
            let pls: Vec<Value> = result
                .get("playlists")
                .and_then(|v| v.as_array())
                .map(|a| a.iter().map(normalize_playlist).collect())
                .unwrap_or_default();
            json!({
                "playlists": pls,
                "total": result.get("playlistCount").and_then(|v| v.as_i64()).unwrap_or(0),
            })
        } else {
            let liked = self.state.read().liked_ids.clone();
            let raw_songs = result
                .get("songs")
                .and_then(|v| v.as_array())
                .map(Vec::as_slice)
                .unwrap_or_default();
            let songs: Vec<Value> = if used_fallback && !raw_songs.is_empty() {
                // search/get/web omits album picUrl; hydrate full metadata in one batch call.
                let ids: Vec<i64> = raw_songs
                    .iter()
                    .filter_map(|s| s.get("id").and_then(|v| v.as_i64()).filter(|&id| id > 0))
                    .collect();
                let mut detail_by_id: HashMap<i64, Value> = self
                    .get_songs_detail(&ids, &liked)
                    .into_iter()
                    .filter_map(|s| s.get("id").and_then(|v| v.as_i64()).map(|id| (id, s)))
                    .collect();
                raw_songs
                    .iter()
                    .map(|raw| {
                        let id = raw.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
                        detail_by_id
                            .remove(&id)
                            .unwrap_or_else(|| normalize_song(raw, &liked))
                    })
                    .collect()
            } else {
                raw_songs
                    .iter()
                    .map(|s| normalize_song(s, &liked))
                    .collect()
            };
            json!({
                "songs": songs,
                "total": result.get("songCount").and_then(|v| v.as_i64()).unwrap_or(0),
            })
        }
    }

    pub fn get_song_url(&self, song_id: i64, level: &str, nocache: bool) -> Value {
        let lvl = match level {
            "standard" | "higher" | "exhigh" | "lossless" | "hires" => level,
            _ => "exhigh",
        };
        let ck = (song_id, lvl.to_string());
        if !nocache {
            if let Some((expires, ref hit)) = self.state.read().url_cache.get(&ck) {
                if *expires > Instant::now() {
                    return hit.clone();
                }
            }
            let slot = {
                let mut inflight = self.url_inflight.lock();
                inflight.entry(ck.clone()).or_default().clone()
            };
            let res = slot
                .get_or_init(|| self.fetch_song_url_live(song_id, lvl, ck.clone()))
                .clone();
            let mut inflight = self.url_inflight.lock();
            if inflight.get(&ck).is_some_and(|s| Arc::ptr_eq(s, &slot)) {
                inflight.remove(&ck);
            }
            return res;
        }
        self.fetch_song_url_live(song_id, lvl, ck)
    }

    fn fetch_song_url_live(&self, song_id: i64, lvl: &str, ck: (i64, String)) -> Value {
        let encode_type = if matches!(lvl, "lossless" | "hires") { "flac" } else { "aac" };
        let mut saw_api_no_url = false;
        let mut last_err: Option<String> = None;
        match self.eapi(
            "/api/song/enhance/player/url/v1",
            json!({ "ids": format!("[{}]", song_id), "level": lvl, "encodeType": encode_type }),
        ) {
            Ok(res) => {
                if let Some(arr) = res.get("data").and_then(|v| v.as_array()) {
                    if let Some(d) = arr.first() {
                        let raw_url = d.get("url").and_then(|v| v.as_str()).unwrap_or("");
                        if !raw_url.is_empty() {
                            let ft = d.get("freeTrialInfo").cloned().unwrap_or(Value::Null);
                            let out = json!({
                                "ok": true,
                                "url": raw_url.replace("http://", "https://"),
                                "br": d.get("br").and_then(|v| v.as_i64()).unwrap_or(0),
                                "type": d.get("type").and_then(|v| v.as_str()).unwrap_or(""),
                                "level": d.get("level").and_then(|v| v.as_str()).unwrap_or(lvl),
                                "size": d.get("size").and_then(|v| v.as_i64()).unwrap_or(0),
                                "time": d.get("time").and_then(|v| v.as_i64()).unwrap_or(0),
                                "freeTrialInfo": ft,
                                "isTrial": !ft.is_null(),
                                "cached": false,
                            });
                            insert_timed(&mut self.state.write().url_cache, ck, out.clone(), Duration::from_secs(600), 256);
                            return out;
                        }
                    }
                    saw_api_no_url = true;
                }
            }
            Err(e) => last_err = Some(e),
        }
        let br = match lvl {
            "standard" => 128000,
            "higher" => 192000,
            "lossless" | "hires" => 999000,
            _ => 320000,
        };
        match self.weapi(
            "song/enhance/player/url",
            json!({ "ids": format!("[{}]", song_id), "br": br }),
            false,
        ) {
            Ok(res) => {
                if let Some(arr) = res.get("data").and_then(|v| v.as_array()) {
                    if let Some(d) = arr.first() {
                        let raw_url = d.get("url").and_then(|v| v.as_str()).unwrap_or("");
                        if !raw_url.is_empty() {
                            let ft = d.get("freeTrialInfo").cloned().unwrap_or(Value::Null);
                            let out = json!({
                                "ok": true,
                                "url": raw_url.replace("http://", "https://"),
                                "br": d.get("br").and_then(|v| v.as_i64()).unwrap_or(0),
                                "type": d.get("type").and_then(|v| v.as_str()).unwrap_or(""),
                                "level": lvl,
                                "size": d.get("size").and_then(|v| v.as_i64()).unwrap_or(0),
                                "time": d.get("time").and_then(|v| v.as_i64()).unwrap_or(0),
                                "freeTrialInfo": ft,
                                "isTrial": !ft.is_null(),
                                "cached": false,
                            });
                            insert_timed(&mut self.state.write().url_cache, ck, out.clone(), Duration::from_secs(600), 256);
                            return out;
                        }
                    }
                    saw_api_no_url = true;
                }
            }
            Err(e) => last_err = Some(e),
        }
        song_url_failure(saw_api_no_url, last_err.as_deref())
    }

    pub fn get_lyrics(&self, song_id: i64) -> JsonBody {
        self.lyrics.get_or_load(song_id, || self.load_lyrics(song_id))
    }

    fn load_lyrics(&self, song_id: i64) -> Value {
        let mk = format!("lyric_{}", song_id);
        let (disk, fresh) = self.cache.get_meta(&mk, 30.0 * 86400.0);
        if let Some(val) = disk {
            if fresh {
                return val;
            }
        }
        let payload = json!({
            "id": song_id, "cp": false,
            "tv": 0, "lv": 0, "rv": 0, "kv": 0, "yv": 0, "ytv": 0, "yrv": 0
        });
        let res = self
            .eapi("/api/song/lyric/v1", payload)
            .or_else(|_| self.weapi("song/lyric", json!({ "id": song_id, "lv": -1, "kv": -1, "tv": -1 }), false))
            .unwrap_or(Value::Null);

        let yrc_raw = res.pointer("/yrc/lyric").and_then(|v| v.as_str()).unwrap_or("");
        let lrc_raw = res.pointer("/lrc/lyric").and_then(|v| v.as_str()).unwrap_or("");
        let trans_raw = res.pointer("/tlyric/lyric").and_then(|v| v.as_str()).unwrap_or("");
        let ytrans_raw = res.pointer("/ytlrc/lyric").and_then(|v| v.as_str()).filter(|s| !s.is_empty()).unwrap_or(trans_raw);

        let mut lines = if !yrc_raw.is_empty() { parse_yrc(yrc_raw, ytrans_raw) } else { Vec::new() };
        let mut source = if !lines.is_empty() { "YRC 逐字" } else { "" };
        if lines.is_empty() && !lrc_raw.is_empty() {
            lines = parse_lrc(lrc_raw, trans_raw);
            if !lines.is_empty() {
                source = "LRC 同步";
            }
        }
        let has_lines = !lines.is_empty();
        let mut out = json!({
            "ok": true,
            "hasWordTiming": source == "YRC 逐字",
            "source": if source.is_empty() { "纯音乐 / 暂无歌词" } else { source },
        });
        out["lines"] = Value::Array(lines);
        if has_lines {
            self.cache.put_meta(&mk, &out);
        }
        out
    }

    pub fn get_comments(&self, song_id: i64, limit: i32, offset: i32) -> JsonBody {
        self.comments.get_or_load((song_id, limit, offset), || self.load_comments(song_id, limit, offset))
    }

    fn load_comments(&self, song_id: i64, limit: i32, offset: i32) -> Value {
        let res = self
            .weapi(
                &format!("v1/resource/comments/R_SO_4_{}", song_id),
                json!({ "rid": format!("R_SO_4_{}", song_id), "limit": limit, "offset": offset, "beforeTime": 0 }),
                false,
            )
            .unwrap_or(Value::Null);
        let norm = |c: &Value| -> Value {
            let u = c.get("user").unwrap_or(&Value::Null);
            json!({
                "id": c.get("commentId").cloned().unwrap_or(json!(0)),
                "user": u.get("nickname").and_then(|v| v.as_str()).unwrap_or("网易云乐迷"),
                "avatar": sized_netease_img(
                    u.get("avatarUrl").and_then(|v| v.as_str()).unwrap_or(""),
                    "120y120",
                ),
                "time": c.get("timeStr").and_then(|v| v.as_str()).unwrap_or(""),
                "likes": c.get("likedCount").and_then(|v| v.as_i64()).unwrap_or(0),
                "liked": c.get("liked").and_then(|v| v.as_bool()).unwrap_or(false),
                "text": c.get("content").and_then(|v| v.as_str()).unwrap_or(""),
            })
        };
        json!({
            "total": res.get("total").and_then(|v| v.as_i64()).unwrap_or(0),
            "hotComments": res.get("hotComments").and_then(|v| v.as_array()).map(|a| a.iter().take(15).map(norm).collect::<Vec<_>>()).unwrap_or_default(),
            "comments": res.get("comments").and_then(|v| v.as_array()).map(|a| a.iter().take(limit.max(1) as usize).map(norm).collect::<Vec<_>>()).unwrap_or_default(),
        })
    }
}

fn make_qr_data_url(content: &str) -> Result<String, String> {
    let code = QrCode::new(content.as_bytes()).map_err(|e| e.to_string())?;
    let colors = code.to_colors();
    let side = code.width() as u32;
    let scale = 8u32;
    let pad = 2u32;
    let total = (side + pad * 2) * scale;
    let mut img = ImageBuffer::from_pixel(total, total, Rgba([255u8, 255u8, 255u8, 255u8]));
    for y in 0..side {
        for x in 0..side {
            if colors[(y * side + x) as usize] == qrcode::Color::Dark {
                for dy in 0..scale {
                    for dx in 0..scale {
                        img.put_pixel((x + pad) * scale + dx, (y + pad) * scale + dy, Rgba([17, 20, 28, 255]));
                    }
                }
            }
        }
    }
    let mut buf = Cursor::new(Vec::new());
    img.write_to(&mut buf, image::ImageFormat::Png).map_err(|e| e.to_string())?;
    Ok(format!("data:image/png;base64,{}", B64.encode(buf.into_inner())))
}

fn playlist_songs(
    pl: &Value, limit: usize, liked: &HashSet<i64>, fetch_missing: impl FnOnce(&[i64]) -> Vec<Value>,
) -> Vec<Value> {
    let id = |t: &Value| t.get("id").and_then(Value::as_i64);
    let tracks = pl.get("tracks").and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default();
    let ids: Vec<_> = pl.get("trackIds").and_then(Value::as_array).into_iter().flatten()
        .filter_map(id).take(limit).collect();
    if ids.is_empty() {
        return tracks.iter().take(limit).map(|t| normalize_song(t, liked)).collect();
    }
    if tracks.len() >= ids.len() && tracks.iter().zip(&ids).all(|(t, &expected)| id(t) == Some(expected)) {
        return tracks[..ids.len()].iter().map(|t| normalize_song(t, liked)).collect();
    }

    // A partial or reordered response only needs the missing IDs hydrated.
    // Walk the original IDs last to preserve duplicates and playlist order.
    let mut needed: HashSet<_> = ids.iter().copied().collect();
    let unique = needed.len() == ids.len();
    let mut available = HashMap::with_capacity(needed.len());
    for t in tracks {
        if let Some(key) = id(t).filter(|k| needed.remove(k)) {
            available.insert(key, normalize_song(t, liked));
            if needed.is_empty() { break; }
        }
    }
    if !needed.is_empty() {
        let missing: Vec<_> = ids.iter().copied().filter(|k| needed.remove(k)).collect();
        for song in fetch_missing(&missing) {
            if let Some(key) = id(&song) {
                available.insert(key, song);
            }
        }
    }
    // Most playlists have unique IDs, so move their values directly.
    if unique {
        return ids.iter().filter_map(|k| available.remove(k)).collect();
    }
    ids.iter().filter_map(|k| available.get(k).cloned()).collect()
}

fn normalize_song(raw: &Value, liked: &HashSet<i64>) -> Value {
    let id = raw.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
    let artists = raw
        .get("ar")
        .or_else(|| raw.get("artists"))
        .and_then(|v| v.as_array())
        .map(|a| a.iter().filter_map(|x| x.get("name").and_then(|n| n.as_str())).filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" / "))
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "未知歌手".to_string());
    let album_val = raw.get("al").or_else(|| raw.get("album"));
    let album = album_val.and_then(|a| a.get("name")).and_then(|v| v.as_str()).unwrap_or("单曲");
    let cover = album_val.and_then(|a| a.get("picUrl")).and_then(|v| v.as_str()).unwrap_or("").replace("http://", "https://");
    let dur_ms = raw.get("dt").or_else(|| raw.get("duration")).and_then(|v| v.as_f64()).unwrap_or(0.0);
    let fee = raw.get("fee").and_then(|v| v.as_i64()).unwrap_or(0);
    json!({
        "id": id,
        "title": raw.get("name").and_then(|v| v.as_str()).unwrap_or("未知歌曲"),
        "artist": artists,
        "artistId": raw.pointer("/ar/0/id").or_else(||raw.pointer("/artists/0/id")).and_then(Value::as_i64),
        "albumId": album_val.and_then(|a| a["id"].as_i64()),
        "album": album,
        "coverUrl": if cover.is_empty() { String::new() } else { format!("{}?param=640y640", cover) },
        "coverThumb": if cover.is_empty() { String::new() } else { format!("{}?param=160y160", cover) },
        "duration": (dur_ms / 10.0).round() / 100.0,
        "fee": fee,
        "isVip": fee == 1,
        "liked": liked.contains(&id),
        "source": "netease",
    })
}

fn sized_netease_img(raw: &str, param: &str) -> String {
    let url = raw.trim().replace("http://", "https://");
    if url.is_empty() {
        return String::new();
    }
    if url.contains("param=") {
        return url;
    }
    let sep = if url.contains('?') { '&' } else { '?' };
    format!("{url}{sep}param={param}")
}

fn normalize_playlist(raw: &Value) -> Value {
    let cover = raw.get("coverImgUrl").or_else(|| raw.get("picUrl")).and_then(|v| v.as_str()).unwrap_or("");
    json!({
        "id": raw.get("id").and_then(|v| v.as_i64()).unwrap_or(0),
        "name": raw.get("name").and_then(|v| v.as_str()).unwrap_or("未命名歌单"),
        "description": raw.get("description").and_then(|v| v.as_str()).unwrap_or("").trim(),
        "coverUrl": sized_netease_img(cover, "320y320"),
        "coverThumb": sized_netease_img(cover, "120y120"),
        "trackCount": raw.get("trackCount").and_then(|v| v.as_i64()).unwrap_or(0),
        "playCount": raw.get("playCount").and_then(|v| v.as_i64()).unwrap_or(0),
        "creator": raw.pointer("/creator/nickname").and_then(|v| v.as_str()).unwrap_or(""),
        "creatorId": raw["userId"].as_i64().or_else(||raw.pointer("/creator/userId").and_then(Value::as_i64)),
        "specialType": raw.get("specialType").and_then(|v| v.as_i64()).unwrap_or(0),
    })
}

fn is_credit_line(text: &str) -> bool {
    let s = text.trim();
    if s.len() < 3 {
        return false;
    }
    const PREFIXES: &[&str] = &[
        "作词", "作曲", "编曲", "制作人", "制作", "监制", "策划", "企划", "统筹", "出品", "发行",
        "吉他", "贝斯", "鼓", "键盘", "钢琴", "合成器", "弦乐", "和声", "录音", "混音", "母带",
        "版权", "OP", "SP", "Lyrics", "Lyricist", "Composed", "Composer", "Arranged", "Arranger",
        "Produced", "Producer", "Mixing", "Mixed", "Mastered", "Mastering", "Recorded", "Guitar",
    ];
    for p in PREFIXES {
        if let Some(rest) = s.get(..p.len()) {
            if rest.eq_ignore_ascii_case(p) {
                let tail = &s[p.len()..];
                if tail.starts_with(':') || tail.starts_with('：') || tail.starts_with(" by") {
                    return true;
                }
            }
        }
    }
    false
}

fn parse_lrc_map(text: &str) -> Vec<(f64, String)> {
    let mut out = Vec::new();
    for raw in text.lines() {
        let mut line = raw.trim();
        let mut times = Vec::new();
        while line.starts_with('[') {
            if let Some(end) = line.find(']') {
                let tag = &line[1..end];
                if let Some((mm, rest)) = tag.split_once(':') {
                    if let (Ok(mins), Ok(secs)) = (mm.parse::<f64>(), rest.parse::<f64>()) {
                        times.push(mins * 60.0 + secs);
                        line = line[end + 1..].trim_start();
                        continue;
                    }
                }
            }
            break;
        }
        let content = line.trim();
        if !content.is_empty() {
            for t in times {
                out.push((t, content.to_string()));
            }
        }
    }
    out.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
    out
}

fn attach_translations(lines: &mut [Value], trans_text: &str) {
    if trans_text.is_empty() || lines.is_empty() {
        return;
    }
    let entries = parse_lrc_map(trans_text);
    if entries.is_empty() {
        return;
    }
    let mut ti = 0usize;
    for item in lines.iter_mut() {
        let st = item.get("start").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let text = item.get("text").and_then(|v| v.as_str()).unwrap_or("");
        while ti < entries.len() && entries[ti].0 < st - 0.85 {
            ti += 1;
        }
        let mut best_diff = 0.85f64;
        let mut best = "";
        for k in ti..entries.len().min(ti + 4) {
            let diff = (entries[k].0 - st).abs();
            if diff <= best_diff {
                best_diff = diff;
                best = &entries[k].1;
            }
        }
        if !best.is_empty() && best != text {
            item["trans"] = json!(best);
        }
    }
}

fn tokenize_line(text: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let chars: Vec<char> = text.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        let ch = chars[i];
        if ch.is_whitespace() {
            if let Some(last) = tokens.last_mut() {
                let s: &mut String = last;
                s.push(' ');
            } else {
                tokens.push(" ".to_string());
            }
            i += 1;
            continue;
        }
        if ch.is_ascii() && (ch.is_alphanumeric() || matches!(ch, '\'' | '-')) {
            let start = i;
            i += 1;
            while i < chars.len() && chars[i].is_ascii() && (chars[i].is_alphanumeric() || matches!(chars[i], '\'' | '-')) {
                i += 1;
            }
            tokens.push(chars[start..i].iter().collect());
            continue;
        }
        tokens.push(ch.to_string());
        i += 1;
    }
    if tokens.is_empty() { vec![text.to_string()] } else { tokens }
}

fn parse_yrc(yrc: &str, trans: &str) -> Vec<Value> {
    let mut lines = Vec::new();
    for raw in yrc.lines() {
        let line = raw.trim();
        if !line.starts_with('[') {
            continue;
        }
        let Some(end) = line.find(']') else { continue };
        let Some((s_ms, d_ms)) = line[1..end].split_once(',') else { continue };
        let (Ok(start_ms), Ok(dur_ms)) = (s_ms.parse::<i64>(), d_ms.parse::<i64>()) else { continue };
        let mut rest = &line[end + 1..];
        let mut words = Vec::new();
        let mut full = String::new();
        while let Some(open) = rest.find('(') {
            let after = &rest[open + 1..];
            let Some(close) = after.find(')') else { break };
            let mut parts = after[..close].split(',').map(str::parse::<f64>);
            let text_start = &after[close + 1..];
            let next_open = text_start.find('(').unwrap_or(text_start.len());
            let wt = &text_start[..next_open];
            if !wt.is_empty() {
                if let (Some(Ok(ws)), Some(Ok(wd))) = (parts.next(), parts.next()) {
                    let s = (ws / 1000.0 * 1000.0).round() / 1000.0;
                    let d = (wd / 1000.0).max(0.04);
                    let e = ((s + d) * 1000.0).round() / 1000.0;
                    words.push(json!({ "t": wt, "s": s, "e": e }));
                    full.push_str(wt);
                }
            }
            rest = &text_start[next_open..];
        }
        let full_text = full.trim();
        if full_text.is_empty() || words.is_empty() {
            continue;
        }
        lines.push(json!({
            "start": (start_ms as f64 / 1000.0 * 1000.0).round() / 1000.0,
            "end": ((start_ms + dur_ms.max(500)) as f64 / 1000.0 * 1000.0).round() / 1000.0,
            "text": full_text,
            "trans": "",
            "isWordTimed": true,
            "isCredit": is_credit_line(full_text),
            "words": words,
        }));
    }
    attach_translations(&mut lines, trans);
    lines
}

#[cfg(test)]
#[test]
fn listening_log_only_reports_valid_playback() {
    let start = listening_log(&json!({"action":"startplay","id":37})).unwrap();
    let rows: Value = serde_json::from_str(start["logs"].as_str().unwrap()).unwrap();
    assert_eq!(rows[0]["action"], "startplay");
    assert_eq!(rows[0]["json"]["content"], "id=37");
    assert!(rows[0]["json"].get("time").is_none());
    for end in ["ui", "interrupt"] {
        let event = json!({"action":"play","id":37,"userId":111,"time":42,"end":end});
        let body = listening_log(&event).unwrap();
        let rows: Value = serde_json::from_str(body["logs"].as_str().unwrap()).unwrap();
        assert_eq!(rows, json!([{"action":"play","json":{
            "id":37,"type":"song","content":"id=37","mainsite":"1","mainsiteWeb":"1",
            "time":42,"wifi":0,"download":0,"end":end
        }}]));
    }
    for invalid in [
        json!({"action":"startplay","id":0}), json!({"action":"other","id":1}),
        json!({"action":"play","id":1,"time":0,"end":"ui"}),
        json!({"action":"play","id":1,"time":1,"end":"other"}),
        json!({"action":"play","id":1,"time":-1,"end":"interrupt"}),
    ] {
        assert!(listening_log(&invalid).is_none());
    }
}

#[cfg(test)]
#[test]
fn listening_requires_matching_session() {
    let mut state = State::default();
    state.profile = Some(json!({"userId":123}));
    assert!(state.account_cookies(123).is_none());
    state.cookies.insert("MUSIC_U".into(), "test".into());
    assert!(state.account_cookies(123).is_some());
    assert!(state.account_cookies(456).is_none());
    state.profile = None;
    assert!(state.account_cookies(123).is_none());
}

#[cfg(test)]
#[test]
fn lyrics_preserve_words_times_and_translations() {
    let yrc = parse_yrc("[1234,1000](1234,500,0)Hello (1734,500,0)世界", "[00:01.23]你好");
    assert_eq!(yrc[0]["text"], "Hello 世界");
    assert_eq!(yrc[0]["words"][0], json!({"t": "Hello ", "s": 1.234, "e": 1.734}));
    assert_eq!(yrc[0]["trans"], "你好");
    let lrc = parse_lrc("[00:00.00]作词：某人\n[00:01.25][00:05.50]Test 音", "[00:05.50]测试");
    assert_eq!(lrc.len(), 3);
    assert_eq!(lrc[0]["isCredit"], true);
    assert_eq!(lrc[1]["end"], 5.5);
    assert_eq!(lrc[2]["trans"], "测试");
}

#[cfg(test)]
#[test]
fn playlist_partial_details_preserve_order_and_duplicates() {
    let liked = HashSet::from([3]);
    let pl = json!({
        "trackIds": [{"id":1},{"id":2},{"id":3},{"id":2},{"id":4}],
        "tracks": [{"id":3,"name":"三"},{"id":1,"name":"一"}]
    });
    let songs = playlist_songs(&pl, 4, &liked, |ids| {
        assert_eq!(ids, &[2]);
        vec![normalize_song(&json!({"id":2,"name":"二"}), &liked)]
    });
    assert_eq!(songs.iter().map(|s| s["id"].as_i64().unwrap()).collect::<Vec<_>>(), [1,2,3,2]);
    assert_eq!(songs[1], songs[3]);
    assert_eq!(songs[2]["liked"], true);
    let complete = json!({"trackIds":[{"id":3}],"tracks":[{"id":3},{"id":4}]});
    assert_eq!(playlist_songs(&complete, 1, &liked, |_| unreachable!()).len(), 1);
    assert_eq!(playlist_songs(&json!({"tracks":[{"id":3}]}), 1, &liked, |_| unreachable!())[0]["id"], 3);
}

fn song_url_failure(saw_api_no_url: bool, last_err: Option<&str>) -> Value {
    if !saw_api_no_url {
        if let Some(err) = last_err {
            let low = err.to_ascii_lowercase();
            let reason = if low.contains("timed out") || low.contains("timeout") {
                "请求超时，请检查网络连接"
            } else if low.contains("dns") || low.contains("resolve") {
                "DNS 解析失败，请检查网络连接"
            } else if low.contains("connect") || low.contains("refused") {
                "网络连接失败（无法连接网易云服务器）"
            } else if low.contains("error decoding response body") {
                "接口返回异常，请稍后重试"
            } else {
                "网络请求失败，请检查网络连接"
            };
            return json!({
                "ok": false,
                "error": format!("获取播放地址失败：{}", reason),
                "networkError": true,
                "cached": false,
            });
        }
    }
    json!({
        "ok": false,
        "error": "该歌曲暂无播放版权或需要开通相应会员权限",
        "networkError": false,
        "cached": false,
    })
}

#[cfg(test)]
#[test]
fn song_url_failure_distinguishes_network_from_permission() {
    let conn = song_url_failure(false, Some("error sending request: tcp connect error: refused"));
    assert_eq!(conn["networkError"], true);
    assert!(conn["error"].as_str().unwrap().contains("网络连接失败"));

    let timeout = song_url_failure(false, Some("operation timed out"));
    assert_eq!(timeout["networkError"], true);
    assert!(timeout["error"].as_str().unwrap().contains("请求超时"));

    let perm = song_url_failure(true, Some("error decoding response body"));
    assert_eq!(perm["networkError"], false);
    assert!(perm["error"].as_str().unwrap().contains("暂无播放版权"));
}

#[cfg(test)]
#[test]
fn timed_cache_discards_expired_entries_then_bounds_size() {
    let mut map = HashMap::new();
    insert_timed(&mut map, 1, 1, Duration::ZERO, 2);
    insert_timed(&mut map, 2, 2, Duration::from_secs(60), 2);
    insert_timed(&mut map, 3, 3, Duration::from_secs(120), 2);
    assert!(!map.contains_key(&1));
    insert_timed(&mut map, 4, 4, Duration::from_secs(120), 2);
    assert_eq!(map.len(), 2);
    assert!(!map.contains_key(&2));
}

fn parse_lrc(lrc: &str, trans: &str) -> Vec<Value> {
    let entries = parse_lrc_map(lrc);
    if entries.is_empty() {
        return Vec::new();
    }
    let mut lines = Vec::with_capacity(entries.len());
    for i in 0..entries.len() {
        let (start, ref text) = entries[i];
        let mut end = if i + 1 < entries.len() { entries[i + 1].0 } else { start + 4.5 };
        if end <= start + 0.35 {
            end = start + 1.8;
        }
        let dur = (end - start).max(0.6);
        let tokens = tokenize_line(text);
        let total_w: f64 = tokens.iter().map(|t| t.trim().chars().count().max(1) as f64).sum::<f64>().max(1.0);
        let mut cur = start;
        let words: Vec<Value> = tokens
            .into_iter()
            .map(|tok| {
                let w = tok.trim().chars().count().max(1) as f64;
                let wd = dur * (w / total_w);
                let out = json!({
                    "t": tok,
                    "s": (cur * 1000.0).round() / 1000.0,
                    "e": ((cur + wd) * 1000.0).round() / 1000.0,
                });
                cur += wd;
                out
            })
            .collect();
        lines.push(json!({
            "start": (start * 1000.0).round() / 1000.0,
            "end": (end * 1000.0).round() / 1000.0,
            "text": text,
            "trans": "",
            "isWordTimed": false,
            "isCredit": is_credit_line(text),
            "words": words,
        }));
    }
    attach_translations(&mut lines, trans);
    lines
}
