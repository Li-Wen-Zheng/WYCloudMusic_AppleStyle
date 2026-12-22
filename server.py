"""Local HTTP server for the standalone Apple-style NetEase desktop app.

Provides:
- Static UI serving (PyInstaller-aware, RAM cached, ETag 304, TCP_NODELAY)
- User-editable custom.css skin hot-loading right beside the exe/root
- Full /api/* bridge to NeteaseClient + persistent CacheManager
- Single-flight immutable cover image proxy (RAM LRU + disk cache)
- Streaming audio proxy with local disk tee-caching & full HTTP Range 206 replay
"""

from __future__ import annotations

from collections import OrderedDict
import hashlib
import json
import mimetypes
import os
import re
import socket
import sys
import threading
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import requests
from requests.adapters import HTTPAdapter

from cache_manager import (
    CacheManager,
    audio_ctype_for_path,
    detect_image_ctype,
    get_app_data_dir,
    get_app_root,
)
from netease_api import NeteaseClient

HOST = "127.0.0.1"
PORT = 18765


def get_resource_base() -> Path:
    if getattr(sys, "frozen", False) and hasattr(sys, "_MEIPASS"):
        return Path(sys._MEIPASS)
    return Path(__file__).resolve().parent


def get_custom_css_path() -> Path:
    """User-editable skin file right beside the exe / project root (falls back to data dir)."""
    root = get_app_root()
    candidate = root / "custom.css"
    try:
        if not candidate.exists():
            candidate.write_text(_DEFAULT_CUSTOM_CSS, encoding="utf-8")
        return candidate
    except Exception:
        pass
    data_css = get_app_data_dir() / "custom.css"
    if not data_css.exists():
        data_css.write_text(_DEFAULT_CUSTOM_CSS, encoding="utf-8")
    return data_css


_DEFAULT_CUSTOM_CSS = """/* 自定义皮肤覆写文件 (custom.css)
 * 在这里写任何 CSS，点击设置中的「重新加载」或按 Ctrl+R 即可实时刷新界面！
 * 示例：
 * :root { --accent-red: #ff2d55; }
 */
"""

_ALLOWED_PROXY_SUFFIXES = (
    ".126.net",
    ".163.com",
    ".126.com",
    "music.126.net",
    "music.163.com",
)
_RANGE_RE = re.compile(r"^bytes=(\d*)-(\d*)$")


def _is_allowed_proxy_url(raw_url: str) -> bool:
    try:
        parsed = urllib.parse.urlparse(raw_url)
        if parsed.scheme not in ("http", "https"):
            return False
        host = (parsed.hostname or "").lower()
        return any(host == s.lstrip(".") or host.endswith(s) for s in _ALLOWED_PROXY_SUFFIXES)
    except Exception:
        return False


cache_mgr = CacheManager()
client = NeteaseClient(cache_mgr=cache_mgr)

proxy_session = requests.Session()
_proxy_adapter = HTTPAdapter(pool_connections=16, pool_maxsize=32)
proxy_session.mount("https://", _proxy_adapter)
proxy_session.mount("http://", _proxy_adapter)
proxy_session.headers.update({
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    "Referer": "https://music.163.com/",
})

# Static assets cached in RAM with ETag (0 disk I/O after first read)
_UI_DIR = (get_resource_base() / "ui").resolve()
_UI_DIR_STR = str(_UI_DIR)
_STATIC_CACHE: dict[str, tuple[bytes, str, str]] = {}
_STATIC_LOCK = threading.Lock()

# Lean RAM LRU for hot images (backed by persistent disk cache!)
_IMG_CACHE: OrderedDict[str, tuple[bytes, str]] = OrderedDict()
_IMG_CACHE_BYTES = 0
_IMG_CACHE_MAX_ITEMS = 48
_IMG_CACHE_MAX_BYTES = 12 * 1024 * 1024
_IMG_LOCK = threading.Lock()
_IMG_INFLIGHT: dict[str, threading.Event] = {}

_AUDIO_LOCKS_GUARD = threading.Lock()
_AUDIO_LOCKS: dict[str, threading.Lock] = {}


def _get_audio_lock(key: str) -> threading.Lock:
    with _AUDIO_LOCKS_GUARD:
        lk = _AUDIO_LOCKS.get(key)
        if lk is None:
            lk = threading.Lock()
            _AUDIO_LOCKS[key] = lk
        return lk


def _img_ram_get(url: str) -> tuple[bytes, str] | None:
    with _IMG_LOCK:
        hit = _IMG_CACHE.get(url)
        if hit is not None:
            _IMG_CACHE.move_to_end(url)
        return hit


def _img_ram_put(url: str, data: bytes, ctype: str) -> None:
    global _IMG_CACHE_BYTES
    if not data or len(data) > 2 * 1024 * 1024:
        return
    with _IMG_LOCK:
        old = _IMG_CACHE.pop(url, None)
        if old is not None:
            _IMG_CACHE_BYTES -= len(old[0])
        _IMG_CACHE[url] = (data, ctype)
        _IMG_CACHE_BYTES += len(data)
        while len(_IMG_CACHE) > _IMG_CACHE_MAX_ITEMS or _IMG_CACHE_BYTES > _IMG_CACHE_MAX_BYTES:
            _, (evicted, _) = _IMG_CACHE.popitem(last=False)
            _IMG_CACHE_BYTES -= len(evicted)


def _fetch_image_cached(raw_url: str) -> tuple[bytes, str, str] | None:
    """Return (data, ctype, cache_status) using RAM LRU -> disk cache -> single-flight network."""
    hit = _img_ram_get(raw_url)
    if hit is not None:
        return hit[0], hit[1], "RAM"
    disk = cache_mgr.get_image(raw_url)
    if disk is not None:
        _img_ram_put(raw_url, disk[0], disk[1])
        return disk[0], disk[1], "DISK"

    # Single-flight dedup: if another request is fetching this exact cover, wait once
    leader = False
    with _IMG_LOCK:
        ev = _IMG_INFLIGHT.get(raw_url)
        if ev is None:
            ev = threading.Event()
            _IMG_INFLIGHT[raw_url] = ev
            leader = True
    if not leader:
        ev.wait(timeout=8)
        hit = _img_ram_get(raw_url)
        if hit is not None:
            return hit[0], hit[1], "RAM"
        disk = cache_mgr.get_image(raw_url)
        if disk is not None:
            _img_ram_put(raw_url, disk[0], disk[1])
            return disk[0], disk[1], "DISK"
        return None
    try:
        resp = proxy_session.get(raw_url, timeout=8)
        resp.raise_for_status()
        data = resp.content
        ctype = detect_image_ctype(data, resp.headers.get("Content-Type") or "image/jpeg")
        _img_ram_put(raw_url, data, ctype)
        cache_mgr.put_image(raw_url, data)
        return data, ctype, "MISS"
    except Exception:
        return None
    finally:
        with _IMG_LOCK:
            done_ev = _IMG_INFLIGHT.pop(raw_url, None)
        if done_ev is not None:
            done_ev.set()


def _parse_byte_range(range_hdr: str | None, file_size: int) -> tuple[int, int] | None:
    if not range_hdr:
        return None
    m = _RANGE_RE.match(range_hdr.strip())
    if not m:
        return None
    s_str, e_str = m.group(1), m.group(2)
    if not s_str and not e_str:
        return None
    if not s_str:
        suffix = int(e_str)
        if suffix <= 0:
            return None
        start = max(0, file_size - suffix)
        end = file_size - 1
    else:
        start = int(s_str)
        end = int(e_str) if e_str else file_size - 1
        end = min(end, file_size - 1)
    if start >= file_size or start > end:
        return (-1, -1)
    return (start, end)


class _FastThreadingHTTPServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = os.name != "nt"


class AppHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def setup(self) -> None:
        super().setup()
        try:
            self.request.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        except Exception:
            pass

    def log_message(self, format: str, *args) -> None:
        return

    def _send_empty(self, status: int, extra_headers: tuple[tuple[str, str], ...] = ()) -> None:
        self.send_response(status)
        for k, v in extra_headers:
            self.send_header(k, v)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def _send_json(self, payload: dict, status: int = 200) -> None:
        body = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _read_json_body(self) -> dict:
        try:
            length = int(self.headers.get("Content-Length") or 0)
            raw = self.rfile.read(length).decode("utf-8") if length > 0 else "{}"
            return json.loads(raw)
        except Exception:
            return {}

    def _serve_local_audio(self, path: Path) -> None:
        file_size = path.stat().st_size
        ctype = audio_ctype_for_path(path)
        rng = _parse_byte_range(self.headers.get("Range"), file_size)
        if rng == (-1, -1):
            self._send_empty(416, (("Content-Range", f"bytes */{file_size}"),))
            return
        if rng is not None:
            start, end = rng
            length = end - start + 1
            self.send_response(206)
            self.send_header("Content-Range", f"bytes {start}-{end}/{file_size}")
        else:
            start, length = 0, file_size
            self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(length))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Cache-Control", "public, max-age=604800")
        self.send_header("X-Cache", "HIT")
        self.end_headers()

        remaining = length
        try:
            with open(path, "rb") as fp:
                if start > 0:
                    fp.seek(start)
                while remaining > 0:
                    chunk = fp.read(min(65536, remaining))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    remaining -= len(chunk)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            self.close_connection = True

    def _handle_proxy_image(self, qs: dict) -> None:
        raw_url = (qs.get("url") or [""])[0]
        if not _is_allowed_proxy_url(raw_url):
            self._send_empty(403)
            return
        res = _fetch_image_cached(raw_url)
        if res is None:
            self._send_empty(502)
            return
        data, ctype, status = res
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Cache-Control", "public, max-age=31536000, immutable")
        self.send_header("X-Cache", status)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _handle_proxy_audio(self, qs: dict) -> None:
        raw_url = (qs.get("url") or [""])[0]
        sid_raw = (qs.get("id") or ["0"])[0]
        level = (qs.get("level") or ["exhigh"])[0]
        try:
            song_id = int(sid_raw)
        except ValueError:
            song_id = 0

        # 1. Instant offline local disk cache hit! (even if signed CDN URL expired or offline)
        if song_id > 0:
            cached_file = cache_mgr.find_audio(song_id, level)
            if cached_file is not None:
                self._serve_local_audio(cached_file)
                return

        if not _is_allowed_proxy_url(raw_url):
            self._send_empty(403)
            return

        range_hdr = self.headers.get("Range")
        headers = {"Range": range_hdr} if range_hdr else {}
        # Tee-write full sequential downloads starting at byte 0 directly to disk cache!
        is_from_zero = (not range_hdr) or range_hdr.strip().startswith("bytes=0-")
        want_cache = song_id > 0 and is_from_zero and cache_mgr.get_config().get("cacheAudio", True)

        resp = None
        sent_headers = False
        part_file: Path | None = None
        target_file: Path | None = None
        part_fp = None
        written = 0
        expected_total = -1
        cache_ok = False
        try:
            resp = proxy_session.get(raw_url, headers=headers, stream=True, timeout=15)
            status = resp.status_code
            ctype = resp.headers.get("Content-Type") or "audio/mpeg"
            cl_hdr = resp.headers.get("Content-Length")
            cr_hdr = resp.headers.get("Content-Range")
            if want_cache and status in (200, 206):
                if status == 200 and cl_hdr and cl_hdr.isdigit():
                    expected_total = int(cl_hdr)
                    cache_ok = expected_total > 16384
                elif status == 206 and cr_hdr and cr_hdr.startswith("bytes 0-") and "/" in cr_hdr:
                    _, _, total_s = cr_hdr.partition("/")
                    if total_s.isdigit() and cl_hdr and cl_hdr.isdigit():
                        total_sz = int(total_s)
                        if int(cl_hdr) == total_sz and total_sz > 16384:
                            expected_total = total_sz
                            cache_ok = True
                if cache_ok:
                    target_file = cache_mgr.audio_target_path(song_id, level, ctype, raw_url)
                    part_file = cache_mgr.audio_part_path(target_file)
                    try:
                        part_fp = open(part_file, "wb")
                    except OSError:
                        part_fp = None
                        cache_ok = False

            self.send_response(status)
            has_len = False
            for h in ("Content-Type", "Content-Length", "Content-Range", "Accept-Ranges"):
                val = resp.headers.get(h)
                if val:
                    self.send_header(h, val)
                    if h == "Content-Length":
                        has_len = True
            if not resp.headers.get("Accept-Ranges"):
                self.send_header("Accept-Ranges", "bytes")
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Cache", "MISS")
            if not has_len:
                self.send_header("Connection", "close")
                self.close_connection = True
            self.end_headers()
            sent_headers = True
            for chunk in resp.iter_content(chunk_size=65536):
                if not chunk:
                    continue
                if part_fp is not None:
                    try:
                        part_fp.write(chunk)
                        written += len(chunk)
                    except OSError:
                        try:
                            part_fp.close()
                        except Exception:
                            pass
                        part_fp = None
                        cache_ok = False
                self.wfile.write(chunk)
            if part_fp is not None:
                part_fp.close()
                part_fp = None
                if cache_ok and expected_total > 0 and written == expected_total and target_file and part_file:
                    cache_mgr.finalize_audio_part(part_file, target_file)
                    part_file = None
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            self.close_connection = True
            return
        except Exception:
            if not sent_headers:
                try:
                    self._send_empty(502)
                except Exception:
                    self.close_connection = True
            else:
                self.close_connection = True
        finally:
            if part_fp is not None:
                try:
                    part_fp.close()
                except Exception:
                    pass
            if part_file is not None:
                try:
                    part_file.unlink(missing_ok=True)
                except OSError:
                    pass
            if resp is not None:
                try:
                    resp.close()
                except Exception:
                    pass

    def do_GET(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        qs = urllib.parse.parse_qs(parsed.query)

        try:
            if path == "/api/health":
                self._send_json({
                    "ok": True,
                    "customCssPath": str(get_custom_css_path()),
                    "cacheDir": str(cache_mgr.cache_dir),
                    "appRoot": str(get_app_root()),
                })
                return

            if path == "/api/client/config":
                self._send_json({
                    "ok": True,
                    "config": cache_mgr.get_config(),
                    "stats": None if qs.get("stats") == ["0"] else cache_mgr.get_stats(),
                    "customCssPath": str(get_custom_css_path()),
                })
                return

            if path == "/api/cache/stats":
                force = (qs.get("force") or ["0"])[0] == "1"
                self._send_json({"ok": True, "stats": cache_mgr.get_stats(force=force)})
                return

            if path == "/api/skin/custom.css":
                css_path = get_custom_css_path()
                data = css_path.read_bytes() if css_path.exists() else b""
                self.send_response(200)
                self.send_header("Content-Type", "text/css; charset=utf-8")
                self.send_header("Cache-Control", "no-store")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)
                return

            if path == "/api/account":
                refresh = (qs.get("refresh") or ["0"])[0] == "1"
                self._send_json(client.get_account(force_refresh=refresh))
                return

            if path == "/api/login/qr/check":
                key = (qs.get("key") or [""])[0]
                if not key:
                    self._send_json({"code": 400, "message": "缺少 key"}, status=400)
                    return
                self._send_json(client.qr_check(key))
                return

            if path == "/api/home":
                self._send_json(client.get_home())
                return

            if path == "/api/user/playlists":
                playlists = client.get_user_playlists()
                self._send_json({"playlists": playlists, "stats": client._account_stats()})
                return

            if path == "/api/playlist/detail":
                pid = int((qs.get("id") or ["0"])[0])
                limit = int((qs.get("limit") or ["200"])[0])
                self._send_json(client.get_playlist_detail(pid, limit=limit))
                return

            if path == "/api/search":
                q = (qs.get("q") or [""])[0]
                stype = int((qs.get("type") or ["1"])[0])
                limit = int((qs.get("limit") or ["30"])[0])
                self._send_json(client.search(q, search_type=stype, limit=limit))
                return

            if path == "/api/song/url":
                sid = int((qs.get("id") or ["0"])[0])
                level = (qs.get("level") or ["exhigh"])[0]
                nocache = (qs.get("nocache") or ["0"])[0] == "1"
                cached_file = cache_mgr.find_audio(sid, level) if (sid > 0 and not nocache) else None
                if cached_file is not None:
                    self._send_json({
                        "ok": True,
                        "url": "",
                        "cached": True,
                        "level": level,
                        "br": 999000 if cached_file.suffix == ".flac" else 320000,
                        "size": cached_file.stat().st_size,
                        "type": cached_file.suffix.lstrip("."),
                        "isTrial": False,
                    })
                    return
                res = client.get_song_url(sid, level=level, nocache=nocache)
                if isinstance(res, dict):
                    res = dict(res)
                    res["cached"] = False
                self._send_json(res)
                return

            if path == "/api/song/lyrics":
                sid = int((qs.get("id") or ["0"])[0])
                self._send_json(client.get_lyrics(sid))
                return

            if path == "/api/song/comments":
                sid = int((qs.get("id") or ["0"])[0])
                limit = int((qs.get("limit") or ["25"])[0])
                offset = int((qs.get("offset") or ["0"])[0])
                self._send_json(client.get_comments(sid, limit=limit, offset=offset))
                return

            if path == "/api/proxy/image":
                self._handle_proxy_image(qs)
                return

            if path == "/api/proxy/audio":
                self._handle_proxy_audio(qs)
                return

        except Exception as exc:
            self._send_json({"ok": False, "error": str(exc)}, status=500)
            return

        # Static UI files from ui/ (cached in memory with ETag; custom.css stays live!)
        rel = "index.html" if path in ("/", "") else path.lstrip("/")
        if rel == "custom.css":
            self._send_empty(404)
            return
        with _STATIC_LOCK:
            cached = _STATIC_CACHE.get(rel)
        if cached is None:
            file_path = (_UI_DIR / rel).resolve()
            if not str(file_path).startswith(_UI_DIR_STR) or not file_path.is_file():
                self._send_empty(404)
                return
            mime, _ = mimetypes.guess_type(str(file_path))
            data = file_path.read_bytes()
            ctype = mime or "application/octet-stream"
            if ctype.startswith(("text/", "application/javascript", "application/json")):
                ctype = f"{ctype}; charset=utf-8"
            etag = f'"{hashlib.md5(data).hexdigest()}"'
            cached = (data, ctype, etag)
            with _STATIC_LOCK:
                _STATIC_CACHE[rel] = cached

        data, ctype, etag = cached
        if self.headers.get("If-None-Match") == etag:
            self._send_empty(304, (("ETag", etag),))
            return
        cache_ctrl = "public, max-age=86400" if ctype.startswith("image/") else "no-cache"
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("ETag", etag)
        self.send_header("Cache-Control", cache_ctrl)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        payload = self._read_json_body()

        try:
            if path == "/api/client/config":
                updated = cache_mgr.update_config(payload)
                self._send_json({"ok": True, "config": updated, "stats": cache_mgr.get_stats(force=True)})
                return

            if path == "/api/cache/clear":
                cat = str(payload.get("category") or "all")
                if cat in ("all", "images"):
                    with _IMG_LOCK:
                        global _IMG_CACHE_BYTES
                        _IMG_CACHE.clear()
                        _IMG_CACHE_BYTES = 0
                if cat in ("all", "meta"):
                    client._clear_data_caches(clear_disk_meta=False)
                self._send_json(cache_mgr.clear_cache(cat))
                return

            if path == "/api/cache/open":
                kind = str(payload.get("kind") or "cache")
                folder = get_app_data_dir() if kind == "data" else (get_app_root() if kind == "root" else cache_mgr.cache_dir)
                folder.mkdir(parents=True, exist_ok=True)
                if os.name == "nt":
                    os.startfile(str(folder))
                self._send_json({"ok": True, "path": str(folder)})
                return

            if path == "/api/song/prefetch":
                cfg = cache_mgr.get_config()
                if not cfg.get("preloadNext", True):
                    self._send_json({"ok": True, "skipped": True})
                    return
                sid = int(payload.get("id") or 0)
                level = str(payload.get("level") or "exhigh")
                cover_url = str(payload.get("coverUrl") or "")

                def _prefetch() -> None:
                    if sid > 0:
                        try:
                            client.get_lyrics(sid)
                        except Exception:
                            pass
                        try:
                            if cache_mgr.find_audio(sid, level) is None:
                                client.get_song_url(sid, level=level)
                        except Exception:
                            pass
                    if cover_url and _is_allowed_proxy_url(cover_url):
                        _fetch_image_cached(cover_url)

                threading.Thread(target=_prefetch, daemon=True).start()
                self._send_json({"ok": True})
                return

            if path == "/api/login/qr/create":
                self._send_json(client.qr_create())
                return

            if path == "/api/logout":
                self._send_json(client.logout())
                return

            if path == "/api/song/like":
                sid = int(payload.get("id") or 0)
                like = bool(payload.get("like", True))
                self._send_json(client.toggle_like(sid, like))
                return

            if path == "/api/skin/open":
                css_path = get_custom_css_path()
                if os.name == "nt":
                    os.startfile(str(css_path))
                self._send_json({"ok": True, "path": str(css_path)})
                return

            self._send_empty(404)
        except Exception as exc:
            self._send_json({"ok": False, "error": str(exc)}, status=500)


def create_server(host: str = HOST, port: int = PORT) -> ThreadingHTTPServer:
    """Bind to requested port, falling back to an ephemeral localhost port if busy."""
    try:
        return _FastThreadingHTTPServer((host, port), AppHandler)
    except OSError:
        return _FastThreadingHTTPServer((host, 0), AppHandler)


def main() -> None:
    srv = create_server(HOST, PORT)
    actual_port = srv.server_address[1]
    print(f"[AppleNeteaseMusic] Server listening on http://{HOST}:{actual_port}", flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        srv.server_close()


if __name__ == "__main__":
    main()
