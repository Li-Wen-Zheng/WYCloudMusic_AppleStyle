"""Native frameless desktop window wrapper for Apple-style NetEase Cloud Music companion.

Uses Windows Edge WebView2 via pywebview:
- Zero browser chrome, zero address bar, zero outer frame
- Real draggable titlebar (header bar) via .pywebview-drag-region
- Real macOS-style traffic light buttons (Close / Minimize / Maximize)
- Automatically runs the local SMTC bridge + lyrics proxy in-process
"""

from __future__ import annotations

import os
import socket
import threading
import time
import urllib.request
from http.server import ThreadingHTTPServer
from pathlib import Path

import webview

import server as smtc_server

HOST = smtc_server.HOST
PORT = smtc_server.PORT
APP_URL = f"http://{HOST}:{PORT}/?desktop=1"


def is_server_up() -> bool:
    try:
        with urllib.request.urlopen(f"http://{HOST}:{PORT}/api/health", timeout=0.6) as resp:
            return resp.status == 200
    except Exception:
        return False


def ensure_backend_server() -> ThreadingHTTPServer | None:
    if is_server_up():
        return None
    smtc_server.start_watcher()
    httpd = ThreadingHTTPServer((HOST, PORT), smtc_server.CompanionHandler)
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()
    for _ in range(25):
        if is_server_up():
            break
        time.sleep(0.08)
    return httpd


class WindowApi:
    def __init__(self) -> None:
        self._window: webview.Window | None = None
        self._maximized = False
        self._on_top = False

    def attach(self, window: webview.Window) -> None:
        self._window = window

    def minimize(self) -> None:
        if self._window:
            self._window.minimize()

    def toggle_maximize(self) -> bool:
        if not self._window:
            return False
        if self._maximized:
            self._window.restore()
            self._maximized = False
        else:
            self._window.maximize()
            self._maximized = True
        return self._maximized

    def toggle_ontop(self) -> bool:
        if not self._window:
            return False
        self._on_top = not self._on_top
        self._window.on_top = self._on_top
        return self._on_top

    def close(self) -> None:
        if self._window:
            self._window.destroy()


def main() -> None:
    # Ensure relative paths resolve correctly even when launched via shortcut
    os.chdir(Path(__file__).resolve().parent)
    httpd = ensure_backend_server()
    api = WindowApi()

    window = webview.create_window(
        title="网易云 · 苹果风格沉浸伴侣",
        url=APP_URL,
        width=1240,
        height=760,
        min_size=(880, 600),
        frameless=True,
        easy_drag=False,
        resizable=True,
        background_color="#090b14",
        js_api=api,
    )
    api.attach(window)

    try:
        webview.start(gui="edgechromium", debug=False)
    finally:
        if httpd is not None:
            try:
                httpd.shutdown()
                httpd.server_close()
            except Exception:
                pass
            smtc_server.stop_watcher()


if __name__ == "__main__":
    main()
