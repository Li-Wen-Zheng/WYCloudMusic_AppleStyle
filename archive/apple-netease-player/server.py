"""Local static server + Windows SMTC companion bridge + open lyrics proxy."""

from __future__ import annotations

import atexit
import json
import mimetypes
import os
import subprocess
import sys
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
HOST = "127.0.0.1"
PORT = 8765

STATE_FILE = BASE_DIR / "smtc_state.json"
COVER_FILE = BASE_DIR / "smtc_cover.bin"
CMD_FILE = BASE_DIR / "smtc_cmd.json"
WATCHER_SCRIPT = BASE_DIR / "smtc_watcher.ps1"

watcher_proc: subprocess.Popen | None = None
lyrics_cache: dict[str, dict] = {}


def start_watcher() -> None:
    global watcher_proc
    if not WATCHER_SCRIPT.exists():
        print(f"[SMTC] Missing watcher script: {WATCHER_SCRIPT}", flush=True)
        return
    flags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
    watcher_proc = subprocess.Popen(
        [
            "powershell.exe",
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            str(WATCHER_SCRIPT),
            "-DataDir",
            str(BASE_DIR),
        ],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        creationflags=flags,
    )
    print(f"[SMTC] Watcher started (PID {watcher_proc.pid})", flush=True)


def stop_watcher() -> None:
    global watcher_proc
    if watcher_proc and watcher_proc.poll() is None:
        try:
            watcher_proc.terminate()
            watcher_proc.wait(timeout=2)
        except Exception:
            try:
                watcher_proc.kill()
            except Exception:
                pass
        print("[SMTC] Watcher stopped", flush=True)


atexit.register(stop_watcher)


def read_smtc_state() -> dict:
    if not STATE_FILE.exists():
        return {"connected": False, "isPlaying": False, "title": "", "artist": "", "album": ""}
    try:
        return json.loads(STATE_FILE.read_text(encoding="utf-8-sig"))
    except Exception:
        return {"connected": False, "isPlaying": False, "title": "", "artist": "", "album": ""}


def fetch_json(url: str, timeout: float = 5.0):
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": "AppleNeteaseCompanion/1.0 (https://localhost)",
            "Accept": "application/json",
        },
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def lookup_lyrics(title: str, artist: str, duration: float | None = None) -> dict:
    cache_key = f"{title.strip().lower()}|{artist.strip().lower()}"
    if cache_key in lyrics_cache:
        return lyrics_cache[cache_key]

    result = {"found": False, "syncedLyrics": "", "plainLyrics": "", "source": ""}
    clean_title = title.strip()
    clean_artist = artist.strip()
    if not clean_title:
        return result

    # 1. Try exact match on LRCLIB
    try:
        params = {"track_name": clean_title, "artist_name": clean_artist}
        if duration and duration > 5:
            params["duration"] = str(int(round(duration)))
        url = f"https://lrclib.net/api/get?{urllib.parse.urlencode(params)}"
        data = fetch_json(url, timeout=4.5)
        if data and (data.get("syncedLyrics") or data.get("plainLyrics")):
            result = {
                "found": True,
                "syncedLyrics": data.get("syncedLyrics") or "",
                "plainLyrics": data.get("plainLyrics") or "",
                "source": "LRCLIB",
            }
            lyrics_cache[cache_key] = result
            return result
    except Exception:
        pass

    # 2. Fallback to fuzzy search on LRCLIB
    try:
        q = f"{clean_title} {clean_artist}".strip()
        url = f"https://lrclib.net/api/search?{urllib.parse.urlencode({'q': q})}"
        items = fetch_json(url, timeout=5.0)
        if isinstance(items, list) and items:
            best = next((it for it in items if it.get("syncedLyrics")), items[0])
            if best and (best.get("syncedLyrics") or best.get("plainLyrics")):
                result = {
                    "found": True,
                    "syncedLyrics": best.get("syncedLyrics") or "",
                    "plainLyrics": best.get("plainLyrics") or "",
                    "source": "LRCLIB",
                }
    except Exception:
        pass

    lyrics_cache[cache_key] = result
    return result


class CompanionHandler(BaseHTTPRequestHandler):
    def log_message(self, format: str, *args) -> None:
        return  # Quiet console

    def _send_json(self, payload: dict, status: int = 200) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path

        if path == "/api/health":
            running = watcher_proc is not None and watcher_proc.poll() is None
            self._send_json({"ok": True, "watcherRunning": running})
            return

        if path == "/api/smtc/state":
            state = read_smtc_state()
            state["watcherRunning"] = watcher_proc is not None and watcher_proc.poll() is None
            self._send_json(state)
            return

        if path == "/api/smtc/cover":
            if not COVER_FILE.exists():
                self.send_response(404)
                self.end_headers()
                return
            state = read_smtc_state()
            ctype = state.get("coverContentType") or "image/jpeg"
            data = COVER_FILE.read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", ctype)
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return

        if path == "/api/lyrics":
            qs = urllib.parse.parse_qs(parsed.query)
            title = (qs.get("title") or [""])[0]
            artist = (qs.get("artist") or [""])[0]
            dur_str = (qs.get("duration") or [""])[0]
            try:
                duration = float(dur_str) if dur_str else None
            except ValueError:
                duration = None
            res = lookup_lyrics(title, artist, duration)
            self._send_json(res)
            return

        # Static files
        rel = "index.html" if path in ("/", "") else path.lstrip("/")
        file_path = (BASE_DIR / rel).resolve()
        if not str(file_path).startswith(str(BASE_DIR)) or not file_path.is_file():
            self.send_response(404)
            self.end_headers()
            return

        mime, _ = mimetypes.guess_type(str(file_path))
        data = file_path.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", f"{mime or 'application/octet-stream'}; charset=utf-8" if (mime or "").startswith(("text/", "application/javascript", "application/json")) else (mime or "application/octet-stream"))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path != "/api/smtc/control":
            self.send_response(404)
            self.end_headers()
            return

        try:
            length = int(self.headers.get("Content-Length") or 0)
            raw = self.rfile.read(length).decode("utf-8") if length > 0 else "{}"
            payload = json.loads(raw)
        except Exception:
            self._send_json({"ok": False, "error": "Invalid JSON"}, status=400)
            return

        action = str(payload.get("action") or "").strip().lower()
        if action not in ("toggle", "play", "pause", "next", "prev", "seek"):
            self._send_json({"ok": False, "error": "Unsupported action"}, status=400)
            return

        cmd = {"action": action}
        if action == "seek" and "position" in payload:
            cmd["position"] = float(payload["position"])

        tmp = CMD_FILE.with_suffix(".tmp")
        tmp.write_text(json.dumps(cmd), encoding="utf-8")
        tmp.replace(CMD_FILE)
        self._send_json({"ok": True, "action": action})


def main() -> None:
    start_watcher()
    server = ThreadingHTTPServer((HOST, PORT), CompanionHandler)
    print(f"[SMTC Companion] Listening on http://{HOST}:{PORT}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
        stop_watcher()


if __name__ == "__main__":
    main()
