"""Pure-Python NetEase Cloud Music Web/EAPI client using requests + cryptography.

Supports:
- WEAPI (AES-CBC + RSA) and EAPI (AES-ECB + MD5) encryption
- Persistent cookie session saved in %APPDATA%/AppleNeteaseMusic/session.json
- QR code login (generates PNG base64 locally via qrcode)
- Account info, Daily Recommendations, Personalized Playlists, User Playlists
- Playlist detail + batched song detail lookup
- Search (songs & playlists)
- Song playback URL (respects actual account VIP/copyright permissions)
- Real YRC word-by-word lyrics + LRC + translation (tlyric)
- Hot & latest comments, Liked songs list, Like/Unlike toggle
- YRC & LRC parser converting directly into frontend word-timed lyric format
"""

from __future__ import annotations

import base64
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
import hashlib
import io
import json
import os
import random
import re
import string
import threading
import time
from pathlib import Path
from typing import Any

import requests
from requests.adapters import HTTPAdapter
from cryptography.hazmat.primitives import padding
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes

try:
    import qrcode
except Exception:
    qrcode = None

from cache_manager import CacheManager, get_app_data_dir

# ---- Crypto Constants (standard NetEase Web/EAPI protocol) ----
_PRESET_KEY = b"0CoJUm6Qyw8W8jud"
_IV = b"0102030405060708"
_MODULUS = int(
    "00e0b509f6259df8642dbc35662901477df22677ec152b5ff68ace615bb7b725"
    "152b3ab17a876aea8a5aa76d2e417629ec4ee341f56135fccf695280104e0312"
    "ecbda92557c93870114af6c9d05c4f7f0c3685b7a46bee255932575cce10b424"
    "d813cfe4875d3e82047b97ddef52741d546b8e289dc6935b3ece0462db0a22b8e7",
    16,
)
_PUBKEY = 0x010001
_EAPI_KEY = b"e82ckenh8dichen8"
_ALPHABET = string.ascii_letters + string.digits

_UA_WEB = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)


def _pkcs7_pad(data: bytes) -> bytes:
    padder = padding.PKCS7(128).padder()
    return padder.update(data) + padder.finalize()


def _aes_cbc_b64(data: bytes, key: bytes, iv: bytes) -> bytes:
    cipher = Cipher(algorithms.AES(key), modes.CBC(iv))
    enc = cipher.encryptor()
    ct = enc.update(_pkcs7_pad(data)) + enc.finalize()
    return base64.b64encode(ct)


def _aes_ecb_hex(data: bytes, key: bytes) -> str:
    cipher = Cipher(algorithms.AES(key), modes.ECB())
    enc = cipher.encryptor()
    ct = enc.update(_pkcs7_pad(data)) + enc.finalize()
    return ct.hex().upper()


def _rsa_encrypt(text: str) -> str:
    raw = text[::-1].encode("utf-8")
    n = int.from_bytes(raw, "big")
    enc = pow(n, _PUBKEY, _MODULUS)
    return format(enc, "0256x")


def weapi_encrypt(payload: dict[str, Any]) -> dict[str, str]:
    text = json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    sec_key = "".join(random.choice(_ALPHABET) for _ in range(16))
    first = _aes_cbc_b64(text, _PRESET_KEY, _IV)
    params = _aes_cbc_b64(first, sec_key.encode("utf-8"), _IV).decode("ascii")
    return {
        "params": params,
        "encSecKey": _rsa_encrypt(sec_key),
    }


def eapi_encrypt(url_path: str, payload: dict[str, Any]) -> dict[str, str]:
    text = json.dumps(payload, separators=(",", ":"), ensure_ascii=False)
    msg = f"nobody{url_path}use{text}md5forencrypt"
    digest = hashlib.md5(msg.encode("utf-8")).hexdigest()
    data = f"{url_path}-36cd4796bfa5b-{text}-36cd4796bfa5b-{digest}".encode("utf-8")
    return {"params": _aes_ecb_hex(data, _EAPI_KEY)}


def make_qr_data_url(content: str) -> str:
    if qrcode is None:
        return ""
    qr = qrcode.QRCode(
        version=1,
        error_correction=qrcode.constants.ERROR_CORRECT_M,
        box_size=8,
        border=2,
    )
    qr.add_data(content)
    qr.make(fit=True)
    img = qr.make_image(fill_color="#11141c", back_color="#ffffff")
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    b64 = base64.b64encode(buf.getvalue()).decode("ascii")
    return f"data:image/png;base64,{b64}"


# ---- Lyric Parsers (YRC word-by-word & standard LRC + Translation) ----
_LRC_TIME_RE = re.compile(r"\[(\d{1,3}):(\d{2})(?:\.(\d{1,3}))?\]")
_YRC_LINE_RE = re.compile(r"^\[(\d+),(\d+)\](.*)$")
_YRC_WORD_RE = re.compile(r"\((\d+),(\d+),\d+\)([^(\[]*)")
_CREDIT_RE = re.compile(
    r"^\s*(?:"
    r"(?:作词|作曲|编曲|制作人?|制作协力|执行制作|联合制作|配唱制作|监制|策划|企划|统筹|出品人?|发行|"
    r"吉他|贝斯|鼓手?|打击乐|键盘|钢琴|合成器|弦乐(?:编写|监制|录音)?|管乐|大提琴|小提琴|"
    r"和声(?:编写)?|配唱|伴唱|录音(?:师|室)?|混音(?:师|室)?|母带(?:处理|工程师)?|音效|音频编辑|"
    r"版权|版权提供|OP|SP|Lyrics?(?:\s+by)?|Lyricist|Composed?(?:\s+by)?|Composer|"
    r"Music(?:\s+Arrangement)?|Arranged?(?:\s+by)?|Arranger|Produced?(?:\s+by)?|Producer|"
    r"Production(?:\s+Assistance)?|Executive\s+Producer|Guitar|Electric\s+Guitar|Acoustic\s+Guitar|"
    r"Bass|Drums?|Percussion|Keys|Keyboards?|Piano|Synth|Strings?|Choir|Backing\s+Vocals?|Vocals?|"
    r"Recorded?(?:\s+by)?|Recording|Mixed?(?:\s+by)?|Mixing|Mastered?(?:\s+by)?|Mastering|"
    r"Studio|Sound\s+Engineer)"
    r"[^:：]{0,36}[:：]"
    r")",
    re.IGNORECASE,
)


def _is_credit_lyric(text: str) -> bool:
    s = (text or "").strip()
    if not s or len(s) < 3:
        return False
    return bool(_CREDIT_RE.match(s))


def parse_lrc_map(text: str) -> list[tuple[float, str]]:
    out: list[tuple[float, str]] = []
    if not text:
        return out
    for raw in text.splitlines():
        line = raw.strip()
        if not line:
            continue
        tags = list(_LRC_TIME_RE.finditer(line))
        if not tags:
            continue
        content = _LRC_TIME_RE.sub("", line).strip()
        if not content:
            continue
        for m in tags:
            mins = int(m.group(1))
            secs = int(m.group(2))
            frac_s = m.group(3) or "0"
            frac = int(frac_s) / (10 ** len(frac_s))
            t = mins * 60 + secs + frac
            out.append((t, content))
    out.sort(key=lambda x: x[0])
    return out


def _attach_translations(lines: list[dict[str, Any]], trans_text: str) -> None:
    if not trans_text or not lines:
        return
    trans_entries = parse_lrc_map(trans_text)
    if not trans_entries:
        return
    ti = 0
    for item in lines:
        st = item["start"]
        best = ""
        best_diff = 0.85
        while ti < len(trans_entries) and trans_entries[ti][0] < st - 0.85:
            ti += 1
        for k in range(ti, min(len(trans_entries), ti + 4)):
            diff = abs(trans_entries[k][0] - st)
            if diff <= best_diff:
                best_diff = diff
                best = trans_entries[k][1]
        if best and best != item.get("text"):
            item["trans"] = best


def parse_yrc_lyrics(yrc_text: str, trans_text: str = "") -> list[dict[str, Any]]:
    lines: list[dict[str, Any]] = []
    if not yrc_text:
        return lines
    for raw in yrc_text.splitlines():
        line = raw.strip()
        if not line or line.startswith("{"):
            continue
        m = _YRC_LINE_RE.match(line)
        if not m:
            continue
        start_ms = int(m.group(1))
        dur_ms = int(m.group(2))
        body = m.group(3)
        words = []
        full_parts = []
        for wm in _YRC_WORD_RE.finditer(body):
            ws = int(wm.group(1)) / 1000.0
            wd = max(0.04, int(wm.group(2)) / 1000.0)
            wt = wm.group(3)
            if wt == "":
                continue
            words.append({"t": wt, "s": round(ws, 3), "e": round(ws + wd, 3)})
            full_parts.append(wt)
        if not words:
            continue
        full_text = "".join(full_parts).strip()
        if not full_text:
            continue
        lines.append({
            "start": round(start_ms / 1000.0, 3),
            "end": round((start_ms + max(dur_ms, 500)) / 1000.0, 3),
            "text": full_text,
            "trans": "",
            "isWordTimed": True,
            "isCredit": _is_credit_lyric(full_text),
            "words": words,
        })
    _attach_translations(lines, trans_text)
    return lines


def _tokenize_lyric_line(text: str) -> list[str]:
    """Tokenize CJK per character and Latin/number words together while preserving exact spaces."""
    tokens: list[str] = []
    i = 0
    n = len(text)
    while i < n:
        ch = text[i]
        if ch.isspace():
            if tokens:
                tokens[-1] = tokens[-1] + " "
            else:
                tokens.append(" ")
            i += 1
            continue
        # Group ASCII letters/digits/apostrophes/hyphens as one readable word
        if ch.isascii() and (ch.isalnum() or ch in ("'", "’", "-")):
            j = i + 1
            while j < n and text[j].isascii() and (text[j].isalnum() or text[j] in ("'", "’", "-")):
                j += 1
            tokens.append(text[i:j])
            i = j
            continue
        tokens.append(ch)
        i += 1
    return tokens or [text]


def parse_lrc_lyrics(lrc_text: str, trans_text: str = "") -> list[dict[str, Any]]:
    entries = parse_lrc_map(lrc_text)
    if not entries:
        return []
    lines: list[dict[str, Any]] = []
    for i, (start, text) in enumerate(entries):
        end = entries[i + 1][0] if i + 1 < len(entries) else start + 4.5
        if end <= start + 0.35:
            end = start + 1.8
        dur = max(0.6, end - start)
        tokens = _tokenize_lyric_line(text)
        total_weight = sum(max(1, len(tok.strip())) for tok in tokens) or 1
        cur = start
        words = []
        for tok in tokens:
            w_dur = dur * (max(1, len(tok.strip())) / total_weight)
            words.append({"t": tok, "s": round(cur, 3), "e": round(cur + w_dur, 3)})
            cur += w_dur
        lines.append({
            "start": round(start, 3),
            "end": round(end, 3),
            "text": text,
            "trans": "",
            "isWordTimed": False,
            "isCredit": _is_credit_lyric(text),
            "words": words,
        })
    _attach_translations(lines, trans_text)
    return lines


def normalize_song(raw: dict[str, Any], liked_set: set[int] | None = None) -> dict[str, Any]:
    song_id = int(raw.get("id") or 0)
    artists = raw.get("ar") or raw.get("artists") or []
    album = raw.get("al") or raw.get("album") or {}
    artist_names = " / ".join(a.get("name", "") for a in artists if a.get("name")) or "未知歌手"
    cover = album.get("picUrl") or ""
    if cover and cover.startswith("http://"):
        cover = "https://" + cover[len("http://"):]
    dur_ms = raw.get("dt") or raw.get("duration") or 0
    fee = int(raw.get("fee") or 0)
    return {
        "id": song_id,
        "title": raw.get("name") or "未知歌曲",
        "artist": artist_names,
        "album": album.get("name") or "单曲",
        "coverUrl": f"{cover}?param=640y640" if cover else "",
        "coverThumb": f"{cover}?param=160y160" if cover else "",
        "duration": round(dur_ms / 1000.0, 2) if dur_ms else 0,
        "fee": fee,  # 1 = VIP, 4 = paid album, 8 = free low/std
        "isVip": fee == 1,
        "liked": song_id in liked_set if liked_set else False,
        "source": "netease",
    }


def normalize_playlist(raw: dict[str, Any]) -> dict[str, Any]:
    cover = raw.get("coverImgUrl") or raw.get("picUrl") or ""
    if cover and cover.startswith("http://"):
        cover = "https://" + cover[len("http://"):]
    creator = raw.get("creator") or {}
    return {
        "id": int(raw.get("id") or 0),
        "name": raw.get("name") or "未命名歌单",
        "description": (raw.get("description") or "").strip(),
        "coverUrl": f"{cover}?param=420y420" if cover else "",
        "trackCount": int(raw.get("trackCount") or 0),
        "playCount": int(raw.get("playCount") or 0),
        "creator": creator.get("nickname") or "",
        "specialType": int(raw.get("specialType") or 0),
    }


class NeteaseClient:
    def __init__(self, session_file: Path | None = None, cache_mgr: CacheManager | None = None) -> None:
        self._lock = threading.RLock()
        self.cache_mgr = cache_mgr
        self.session_file = session_file or (get_app_data_dir() / "session.json")
        self.http = requests.Session()
        adapter = HTTPAdapter(pool_connections=12, pool_maxsize=24)
        self.http.mount("https://", adapter)
        self.http.mount("http://", adapter)
        self.http.headers.update({
            "User-Agent": _UA_WEB,
            "Referer": "https://music.163.com/",
            "Origin": "https://music.163.com",
            "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
        })
        self.profile: dict[str, Any] | None = None
        self.liked_ids: set[int] = set()
        self._swr_inflight: set[str] = set()
        # Bounded TTL/LRU caches for instant repeat navigation & capped RAM
        self._lyrics_cache: OrderedDict[int, dict[str, Any]] = OrderedDict()
        self._comments_cache: OrderedDict[tuple[int, int, int], tuple[float, dict[str, Any]]] = OrderedDict()
        self._playlist_cache: OrderedDict[tuple[int, int], tuple[float, dict[str, Any]]] = OrderedDict()
        self._url_cache: OrderedDict[tuple[int, str], tuple[float, dict[str, Any]]] = OrderedDict()
        self._home_cache: tuple[float, dict[str, Any]] | None = None
        self._user_playlists_cache: tuple[float, list[dict[str, Any]]] | None = None
        self._load_session()

    def _clear_data_caches(self, clear_disk_meta: bool = False) -> None:
        with self._lock:
            self._home_cache = None
            self._user_playlists_cache = None
            self._playlist_cache.clear()
            self._comments_cache.clear()
            self._url_cache.clear()
        if clear_disk_meta and self.cache_mgr is not None:
            for pfx in ("home_", "upl_", "pl_"):
                self.cache_mgr.delete_meta_prefix(pfx)

    def _run_swr(self, key: str, fn) -> None:
        with self._lock:
            if key in self._swr_inflight:
                return
            self._swr_inflight.add(key)

        def _bg() -> None:
            try:
                fn()
            except Exception:
                pass
            finally:
                with self._lock:
                    self._swr_inflight.discard(key)

        threading.Thread(target=_bg, daemon=True).start()

    def _cookie_snapshot(self) -> dict[str, str]:
        with self._lock:
            return {c.name: c.value for c in self.http.cookies if "163.com" in (c.domain or "163.com")}

    def _default_cookies(self) -> None:
        if not self.http.cookies.get("os"):
            self.http.cookies.set("os", "pc", domain=".music.163.com")
        if not self.http.cookies.get("appver"):
            self.http.cookies.set("appver", "3.1.3.203419", domain=".music.163.com")

    def _load_session(self) -> None:
        with self._lock:
            self._default_cookies()
            if not self.session_file.exists():
                return
            try:
                data = json.loads(self.session_file.read_text(encoding="utf-8"))
                cookies = data.get("cookies") or {}
                for k, v in cookies.items():
                    self.http.cookies.set(k, str(v), domain=".music.163.com")
                self.profile = data.get("profile")
            except Exception:
                pass

    def _save_session(self) -> None:
        with self._lock:
            cookies = {}
            for c in self.http.cookies:
                if "163.com" in (c.domain or "163.com"):
                    cookies[c.name] = c.value
            payload = {
                "cookies": cookies,
                "profile": self.profile,
                "savedAt": int(time.time()),
            }
            tmp = self.session_file.with_suffix(".tmp")
            tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
            tmp.replace(self.session_file)

    def _csrf(self) -> str:
        with self._lock:
            return self.http.cookies.get("__csrf") or ""

    def weapi(self, path: str, payload: dict[str, Any] | None = None, timeout: float = 10.0, mutate_cookies: bool = False) -> dict[str, Any]:
        body = dict(payload or {})
        cookies = self._cookie_snapshot()
        csrf = cookies.get("__csrf") or ""
        if csrf and "csrf_token" not in body:
            body["csrf_token"] = csrf
        url = f"https://music.163.com/weapi/{path.lstrip('/')}"
        if csrf:
            url = f"{url}?csrf_token={csrf}"
        enc = weapi_encrypt(body)
        if mutate_cookies:
            with self._lock:
                resp = self.http.post(url, data=enc, timeout=timeout)
        else:
            # Stateless cookie snapshot lets url + lyrics + comments + home run truly in parallel!
            resp = self.http.post(url, data=enc, cookies=cookies, timeout=timeout)
        resp.raise_for_status()
        return resp.json()

    def eapi(self, api_path: str, payload: dict[str, Any], timeout: float = 10.0) -> dict[str, Any]:
        if not api_path.startswith("/api/"):
            api_path = "/api/" + api_path.lstrip("/")
        eapi_url_path = "/eapi/" + api_path[len("/api/"):]
        cookies = self._cookie_snapshot()
        header = {
            "os": "pc",
            "appver": "3.1.3.203419",
            "channel": "netease",
            "osver": "Microsoft-Windows-10-Professional-build-22631-64bit",
            "requestId": f"{int(time.time() * 1000)}_{random.randint(1000, 9999)}",
        }
        music_u = cookies.get("MUSIC_U")
        if music_u:
            header["MUSIC_U"] = music_u
        csrf = cookies.get("__csrf")
        if csrf:
            header["__csrf"] = csrf
        body = dict(payload)
        body["header"] = header
        enc = eapi_encrypt(api_path, body)
        url = f"https://interface.music.163.com{eapi_url_path}"
        resp = self.http.post(
            url,
            data=enc,
            cookies=cookies,
            headers={
                "User-Agent": "NeteaseMusicDesktop/3.1.3.203419",
                "Referer": "https://music.163.com/",
            },
            timeout=timeout,
        )
        resp.raise_for_status()
        return resp.json()

    # ---- Auth ----
    def has_login_cookie(self) -> bool:
        return bool(self.http.cookies.get("MUSIC_U"))

    def _account_stats(self) -> dict[str, int]:
        with self._lock:
            pl_count = len(self._user_playlists_cache[1]) if self._user_playlists_cache else 0
            return {
                "likedCount": len(self.liked_ids),
                "playlistCount": pl_count,
            }

    def get_account(self, force_refresh: bool = False) -> dict[str, Any]:
        if not self.has_login_cookie():
            return {"loggedIn": False, "profile": None, "stats": {"likedCount": 0, "playlistCount": 0}}
        if self.profile and not force_refresh:
            return {"loggedIn": True, "profile": self.profile, "stats": self._account_stats()}
        try:
            res = self.weapi("w/nuser/account/get", {})
            prof = res.get("profile")
            if prof and prof.get("userId"):
                self.profile = {
                    "userId": int(prof["userId"]),
                    "nickname": prof.get("nickname") or "网易云用户",
                    "avatarUrl": (prof.get("avatarUrl") or "").replace("http://", "https://"),
                    "signature": prof.get("signature") or "",
                    "vipType": int(prof.get("vipType") or 0),
                }
                self._save_session()
                self._clear_data_caches(clear_disk_meta=True)
                self.refresh_liked_ids()
                return {"loggedIn": True, "profile": self.profile, "stats": self._account_stats()}
            # Cookie invalid/expired
            self.profile = None
            return {"loggedIn": False, "profile": None, "stats": {"likedCount": 0, "playlistCount": 0}}
        except Exception as exc:
            return {
                "loggedIn": bool(self.profile),
                "profile": self.profile,
                "stats": self._account_stats(),
                "warning": str(exc),
            }

    def qr_create(self) -> dict[str, Any]:
        res = self.weapi("login/qrcode/unikey", {"type": 1})
        key = res.get("unikey") or ""
        if not key:
            raise RuntimeError(f"无法获取登录二维码: {res}")
        qr_url = f"https://music.163.com/login?codekey={key}"
        return {
            "key": key,
            "qrUrl": qr_url,
            "qrImg": make_qr_data_url(qr_url),
        }

    def qr_check(self, key: str) -> dict[str, Any]:
        res = self.weapi("login/qrcode/client/login", {"key": key, "type": 1}, mutate_cookies=True)
        code = int(res.get("code") or 0)
        message = res.get("message") or ""
        result: dict[str, Any] = {"code": code, "message": message, "loggedIn": False}
        if code == 803:
            self._save_session()
            self._clear_data_caches()
            acct = self.get_account(force_refresh=True)
            result["loggedIn"] = acct.get("loggedIn", False)
            result["profile"] = acct.get("profile")
        return result

    def logout(self) -> dict[str, Any]:
        try:
            self.weapi("logout", {}, mutate_cookies=True)
        except Exception:
            pass
        with self._lock:
            self.http.cookies.clear()
            self._default_cookies()
            self.profile = None
            self.liked_ids.clear()
            self._clear_data_caches(clear_disk_meta=True)
            if self.session_file.exists():
                try:
                    self.session_file.unlink()
                except Exception:
                    pass
        return {"ok": True, "loggedIn": False}

    # ---- Liked songs ----
    def refresh_liked_ids(self) -> set[int]:
        if not self.profile or not self.profile.get("userId"):
            return self.liked_ids
        try:
            res = self.weapi("song/like/get", {"uid": self.profile["userId"]})
            ids = res.get("ids") or []
            self.liked_ids = {int(x) for x in ids}
        except Exception:
            pass
        return self.liked_ids

    def toggle_like(self, song_id: int, like: bool) -> dict[str, Any]:
        if not self.has_login_cookie():
            return {"ok": False, "error": "请先登录网易云账号", "needLogin": True}
        res = self.weapi("radio/like", {
            "alg": "itembased",
            "trackId": str(song_id),
            "like": bool(like),
            "time": "3",
        })
        code = int(res.get("code") or 0)
        if code == 200:
            with self._lock:
                if like:
                    self.liked_ids.add(int(song_id))
                else:
                    self.liked_ids.discard(int(song_id))
                self._home_cache = None
                self._playlist_cache.clear()
            if self.cache_mgr is not None:
                self.cache_mgr.delete_meta_prefix("home_")
                self.cache_mgr.delete_meta_prefix("pl_")
            return {"ok": True, "liked": bool(like)}
        return {"ok": False, "code": code, "error": res.get("msg") or "操作失败"}

    # ---- Discovery & Library (Parallel + Memory TTL + Disk SWR Cached) ----
    def _fetch_home_live(self) -> dict[str, Any]:
        now = time.monotonic()
        logged_in = self.has_login_cookie() and bool(self.profile)
        uid = int(self.profile["userId"]) if (logged_in and self.profile) else 0
        if logged_in and not self.liked_ids:
            self.refresh_liked_ids()

        def _fetch_daily() -> list[dict[str, Any]]:
            if not logged_in:
                return []
            try:
                res = self.weapi("v3/discovery/recommend/songs", {})
                raw_daily = (res.get("data") or {}).get("dailySongs") or []
                return [normalize_song(s, self.liked_ids) for s in raw_daily[:20]]
            except Exception:
                return []

        def _fetch_playlists() -> list[dict[str, Any]]:
            try:
                res = self.weapi("personalized/playlist", {"limit": 12, "total": True, "n": 1000})
                return [normalize_playlist(p) for p in (res.get("result") or [])[:12]]
            except Exception:
                return []

        with ThreadPoolExecutor(max_workers=2) as pool:
            f_daily = pool.submit(_fetch_daily)
            f_pl = pool.submit(_fetch_playlists)
            daily_songs = f_daily.result()
            playlists = f_pl.result()

        if not daily_songs:
            try:
                detail = self.get_playlist_detail(3778678, limit=20)
                daily_songs = detail.get("songs") or []
            except Exception:
                pass

        out = {
            "loggedIn": logged_in,
            "dailyTitle": "每日推荐" if logged_in else "热歌榜精选",
            "dailySongs": daily_songs,
            "playlists": playlists,
        }
        if playlists or daily_songs:
            with self._lock:
                self._home_cache = (now, out)
            if self.cache_mgr is not None:
                self.cache_mgr.put_meta(f"home_{uid}", out)
        return out

    def get_home(self) -> dict[str, Any]:
        now = time.monotonic()
        with self._lock:
            if self._home_cache and now - self._home_cache[0] < 300:
                return self._home_cache[1]
        logged_in = self.has_login_cookie() and bool(self.profile)
        uid = int(self.profile["userId"]) if (logged_in and self.profile) else 0
        if self.cache_mgr is not None:
            disk_data, is_fresh = self.cache_mgr.get_meta(f"home_{uid}", max_age_sec=300)
            if disk_data:
                with self._lock:
                    self._home_cache = (now if is_fresh else (now - 301), disk_data)
                if not is_fresh:
                    self._run_swr(f"home_{uid}", self._fetch_home_live)
                return disk_data
        return self._fetch_home_live()

    def _fetch_user_playlists_live(self, uid: int) -> list[dict[str, Any]]:
        res = self.weapi("user/playlist", {
            "uid": uid,
            "limit": 100,
            "offset": 0,
            "includeVideo": False,
        })
        out = [normalize_playlist(p) for p in (res.get("playlist") or [])]
        with self._lock:
            self._user_playlists_cache = (time.monotonic(), out)
        if self.cache_mgr is not None and out:
            self.cache_mgr.put_meta(f"upl_{uid}", out)
        return out

    def get_user_playlists(self) -> list[dict[str, Any]]:
        if not self.profile or not self.profile.get("userId"):
            return []
        uid = int(self.profile["userId"])
        now = time.monotonic()
        with self._lock:
            if self._user_playlists_cache and now - self._user_playlists_cache[0] < 300:
                return self._user_playlists_cache[1]
        if self.cache_mgr is not None:
            disk_data, is_fresh = self.cache_mgr.get_meta(f"upl_{uid}", max_age_sec=300)
            if disk_data:
                with self._lock:
                    self._user_playlists_cache = (now if is_fresh else (now - 301), disk_data)
                if not is_fresh:
                    self._run_swr(f"upl_{uid}", lambda: self._fetch_user_playlists_live(uid))
                return disk_data
        return self._fetch_user_playlists_live(uid)

    def get_songs_detail(self, song_ids: list[int]) -> list[dict[str, Any]]:
        songs: list[dict[str, Any]] = []
        if not song_ids:
            return songs
        for i in range(0, len(song_ids), 200):
            chunk = song_ids[i:i + 200]
            c_param = json.dumps([{"id": sid} for sid in chunk], separators=(",", ":"))
            res = self.weapi("v3/song/detail", {"c": c_param})
            for raw in res.get("songs") or []:
                songs.append(normalize_song(raw, self.liked_ids))
        return songs

    def _fetch_playlist_detail_live(self, pid: int, limit: int) -> dict[str, Any]:
        if self.has_login_cookie() and self.profile and not self.liked_ids:
            self.refresh_liked_ids()
        res = self.weapi("v6/playlist/detail", {"id": pid, "n": 100000, "s": 8})
        pl = res.get("playlist") or {}
        track_ids = [int(t["id"]) for t in (pl.get("trackIds") or []) if t.get("id")][:limit]
        tracks_raw = pl.get("tracks") or []
        if len(tracks_raw) >= len(track_ids) and track_ids:
            by_id = {int(t["id"]): t for t in tracks_raw if t.get("id")}
            songs = [normalize_song(by_id[tid], self.liked_ids) for tid in track_ids if tid in by_id]
        else:
            songs = self.get_songs_detail(track_ids)
        out = {
            "playlist": normalize_playlist(pl),
            "songs": songs,
        }
        cache_key = (pid, limit)
        with self._lock:
            self._playlist_cache[cache_key] = (time.monotonic(), out)
            while len(self._playlist_cache) > 20:
                self._playlist_cache.popitem(last=False)
        if self.cache_mgr is not None and songs:
            self.cache_mgr.put_meta(f"pl_{pid}_{limit}", out)
        return out

    def get_playlist_detail(self, playlist_id: int, limit: int = 200) -> dict[str, Any]:
        pid, lim = int(playlist_id), int(limit)
        cache_key = (pid, lim)
        now = time.monotonic()
        with self._lock:
            hit = self._playlist_cache.get(cache_key)
            if hit and now - hit[0] < 120:
                self._playlist_cache.move_to_end(cache_key)
                return hit[1]
        if self.cache_mgr is not None:
            meta_key = f"pl_{pid}_{lim}"
            disk_data, is_fresh = self.cache_mgr.get_meta(meta_key, max_age_sec=180)
            if disk_data:
                with self._lock:
                    self._playlist_cache[cache_key] = (now if is_fresh else (now - 121), disk_data)
                if not is_fresh:
                    self._run_swr(meta_key, lambda: self._fetch_playlist_detail_live(pid, lim))
                return disk_data
        return self._fetch_playlist_detail_live(pid, lim)

    def search(self, keyword: str, search_type: int = 1, limit: int = 30, offset: int = 0) -> dict[str, Any]:
        kw = keyword.strip()
        if not kw:
            return {"songs": [], "playlists": []}
        res = self.weapi("cloudsearch/get/web", {
            "s": kw,
            "type": int(search_type),
            "limit": int(limit),
            "offset": int(offset),
            "total": True,
        })
        result = res.get("result") or {}
        if int(search_type) == 1000:
            return {
                "playlists": [normalize_playlist(p) for p in (result.get("playlists") or [])],
                "total": int(result.get("playlistCount") or 0),
            }
        return {
            "songs": [normalize_song(s, self.liked_ids) for s in (result.get("songs") or [])],
            "total": int(result.get("songCount") or 0),
        }

    # ---- Playback URL (TTL/LRU cached 10 min for instant track replay/switching) ----
    def get_song_url(self, song_id: int, level: str = "exhigh", nocache: bool = False) -> dict[str, Any]:
        valid_levels = {"standard", "higher", "exhigh", "lossless", "hires"}
        lvl = level if level in valid_levels else "exhigh"
        sid = int(song_id)
        cache_key = (sid, lvl)
        now = time.monotonic()
        if not nocache:
            with self._lock:
                hit = self._url_cache.get(cache_key)
                if hit and now - hit[0] < 600:
                    self._url_cache.move_to_end(cache_key)
                    return hit[1]

        def _cache_and_return(out: dict[str, Any]) -> dict[str, Any]:
            if out.get("ok") and out.get("url"):
                with self._lock:
                    self._url_cache[cache_key] = (now, out)
                    while len(self._url_cache) > 80:
                        self._url_cache.popitem(last=False)
            return out

        # Prefer EAPI v1 for best official URL compatibility
        try:
            res = self.eapi("/api/song/enhance/player/url/v1", {
                "ids": json.dumps([sid]),
                "level": lvl,
                "encodeType": "flac" if lvl in ("lossless", "hires") else "aac",
            })
            data = (res.get("data") or [{}])[0]
            url = data.get("url") or ""
            if url:
                if url.startswith("http://"):
                    url = "https://" + url[len("http://"):]
                return _cache_and_return({
                    "ok": True,
                    "url": url,
                    "br": int(data.get("br") or 0),
                    "type": data.get("type") or "",
                    "level": data.get("level") or lvl,
                    "size": int(data.get("size") or 0),
                    "time": int(data.get("time") or 0),
                    "freeTrialInfo": data.get("freeTrialInfo"),
                    "isTrial": data.get("freeTrialInfo") is not None,
                })
        except Exception:
            pass

        # Fallback WEAPI standard endpoint
        try:
            br_map = {"standard": 128000, "higher": 192000, "exhigh": 320000, "lossless": 999000, "hires": 999000}
            res = self.weapi("song/enhance/player/url", {
                "ids": f"[{sid}]",
                "br": br_map.get(lvl, 320000),
            })
            data = (res.get("data") or [{}])[0]
            url = data.get("url") or ""
            if url:
                if url.startswith("http://"):
                    url = "https://" + url[len("http://"):]
                return _cache_and_return({
                    "ok": True,
                    "url": url,
                    "br": int(data.get("br") or 0),
                    "type": data.get("type") or "",
                    "level": lvl,
                    "size": int(data.get("size") or 0),
                    "time": int(data.get("time") or 0),
                    "freeTrialInfo": data.get("freeTrialInfo"),
                    "isTrial": data.get("freeTrialInfo") is not None,
                })
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

        return {"ok": False, "error": "该歌曲暂无播放版权或需要开通相应会员权限"}

    # ---- Lyrics (with real YRC word-by-word support + RAM LRU + 30-day Disk Cache!) ----
    def get_lyrics(self, song_id: int) -> dict[str, Any]:
        sid = int(song_id)
        with self._lock:
            if sid in self._lyrics_cache:
                self._lyrics_cache.move_to_end(sid)
                return self._lyrics_cache[sid]
        if self.cache_mgr is not None:
            disk_data, is_fresh = self.cache_mgr.get_meta(f"lyric_{sid}", max_age_sec=30 * 86400)
            if disk_data and is_fresh:
                with self._lock:
                    self._lyrics_cache[sid] = disk_data
                    while len(self._lyrics_cache) > 120:
                        self._lyrics_cache.popitem(last=False)
                return disk_data
        payload = {
            "id": sid,
            "cp": False,
            "tv": 0,
            "lv": 0,
            "rv": 0,
            "kv": 0,
            "yv": 0,
            "ytv": 0,
            "yrv": 0,
        }
        try:
            res = self.eapi("/api/song/lyric/v1", payload)
        except Exception:
            res = self.weapi("song/lyric", {"id": sid, "lv": -1, "kv": -1, "tv": -1})

        yrc_raw = (res.get("yrc") or {}).get("lyric") or ""
        lrc_raw = (res.get("lrc") or {}).get("lyric") or ""
        trans_raw = (res.get("tlyric") or {}).get("lyric") or ""
        ytrans_raw = (res.get("ytlrc") or {}).get("lyric") or trans_raw

        lines = parse_yrc_lyrics(yrc_raw, ytrans_raw) if yrc_raw else []
        source = "YRC 逐字" if lines else ""
        if not lines and lrc_raw:
            lines = parse_lrc_lyrics(lrc_raw, trans_raw)
            source = "LRC 同步" if lines else ""

        out = {
            "ok": True,
            "hasWordTiming": source == "YRC 逐字",
            "source": source or "纯音乐 / 暂无歌词",
            "lines": lines,
        }
        with self._lock:
            self._lyrics_cache[sid] = out
            while len(self._lyrics_cache) > 120:
                self._lyrics_cache.popitem(last=False)
        if self.cache_mgr is not None and lines:
            self.cache_mgr.put_meta(f"lyric_{sid}", out)
        return out

    # ---- Comments (TTL/LRU cached) ----
    def get_comments(self, song_id: int, limit: int = 25, offset: int = 0) -> dict[str, Any]:
        cache_key = (int(song_id), int(limit), int(offset))
        now = time.monotonic()
        with self._lock:
            hit = self._comments_cache.get(cache_key)
            if hit and now - hit[0] < 120:
                self._comments_cache.move_to_end(cache_key)
                return hit[1]
        res = self.weapi(f"v1/resource/comments/R_SO_4_{int(song_id)}", {
            "rid": f"R_SO_4_{int(song_id)}",
            "limit": int(limit),
            "offset": int(offset),
            "beforeTime": 0,
        })

        def norm(c: dict[str, Any]) -> dict[str, Any]:
            u = c.get("user") or {}
            return {
                "id": c.get("commentId"),
                "user": u.get("nickname") or "网易云乐迷",
                "avatar": (u.get("avatarUrl") or "").replace("http://", "https://"),
                "time": c.get("timeStr") or "",
                "likes": int(c.get("likedCount") or 0),
                "liked": bool(c.get("liked")),
                "text": c.get("content") or "",
            }

        out = {
            "total": int(res.get("total") or 0),
            "hotComments": [norm(c) for c in (res.get("hotComments") or [])[:15]],
            "comments": [norm(c) for c in (res.get("comments") or [])[:limit]],
        }
        with self._lock:
            self._comments_cache[cache_key] = (now, out)
            while len(self._comments_cache) > 40:
                self._comments_cache.popitem(last=False)
        return out
