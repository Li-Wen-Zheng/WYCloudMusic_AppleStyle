"""Native frameless Windows desktop app wrapper (Edge WebView2 via pywebview).

Desktop client features:
- Single-instance Win32 mutex (activates existing window if launched twice)
- Native Windows System Tray icon (zero extra deps via System.Windows.Forms.NotifyIcon)
- Zero-lag native Win32 DWM window dragging & Aero Snap
- Native folder picker dialog for customizable local cache directory
- Persistent window geometry (width/height/x/y/maximized)
"""

from __future__ import annotations

import ctypes
from ctypes import wintypes
import json
import os
import sys
import threading
import time
import urllib.request
from pathlib import Path

import webview

import server as app_server
from cache_manager import get_app_data_dir, get_app_root

# Native Win32 constants & properly typed 64-bit signatures for zero-lag window dragging
_WM_NCLBUTTONDOWN = 0x00A1
_HTCAPTION = 2
_VK_LBUTTON = 0x01
_SW_RESTORE = 9
_MUTEX_NAME = "Local\\WYCloudMusic_AppleStyle_SingleInstance"
_APP_TITLE = "Apple 网易云 · Liquid Glass"

if os.name == "nt":
    _user32 = ctypes.windll.user32
    _kernel32 = ctypes.windll.kernel32
    _user32.ReleaseCapture.argtypes = []
    _user32.ReleaseCapture.restype = wintypes.BOOL
    _user32.SendMessageW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
    _user32.SendMessageW.restype = ctypes.c_ssize_t
    _user32.GetAsyncKeyState.argtypes = [ctypes.c_int]
    _user32.GetAsyncKeyState.restype = ctypes.c_short
    _user32.FindWindowW.argtypes = [wintypes.LPCWSTR, wintypes.LPCWSTR]
    _user32.FindWindowW.restype = wintypes.HWND
    _user32.ShowWindow.argtypes = [wintypes.HWND, ctypes.c_int]
    _user32.ShowWindow.restype = wintypes.BOOL
    _user32.SetForegroundWindow.argtypes = [wintypes.HWND]
    _user32.SetForegroundWindow.restype = wintypes.BOOL
    _kernel32.CreateMutexW.argtypes = [ctypes.c_void_p, wintypes.BOOL, wintypes.LPCWSTR]
    _kernel32.CreateMutexW.restype = wintypes.HANDLE
    _kernel32.GetLastError.argtypes = []
    _kernel32.GetLastError.restype = wintypes.DWORD
    import clr
    clr.AddReference("System.Windows.Forms")
    clr.AddReference("System.Drawing")
    import System
    import System.Drawing as Drawing
    import System.Windows.Forms as WinForms
else:
    _user32 = None
    _kernel32 = None
    System = None
    Drawing = None
    WinForms = None


def _get_icon_path() -> Path | None:
    for base in (app_server.get_resource_base(), get_app_root()):
        p = base / "icon.ico"
        if p.is_file():
            return p
    return None


def _acquire_single_instance() -> object | None:
    """Return mutex handle if primary instance, or None if another instance is already running."""
    if os.name != "nt" or _kernel32 is None:
        return True
    handle = _kernel32.CreateMutexW(None, False, _MUTEX_NAME)
    if handle and _kernel32.GetLastError() == 183:  # ERROR_ALREADY_EXISTS
        hwnd = _user32.FindWindowW(None, _APP_TITLE)
        if hwnd:
            _user32.ShowWindow(hwnd, _SW_RESTORE)
            _user32.SetForegroundWindow(hwnd)
        return None
    return handle


def _is_up(port: int) -> bool:
    try:
        with urllib.request.urlopen(f"http://{app_server.HOST}:{port}/api/health", timeout=0.6) as resp:
            return resp.status == 200
    except Exception:
        return False


def _validate_window_geom(win_cfg: dict) -> tuple[int, int, int | None, int | None, bool]:
    w = max(920, min(3840, int(win_cfg.get("width") or 1280)))
    h = max(620, min(2160, int(win_cfg.get("height") or 800)))
    x = win_cfg.get("x")
    y = win_cfg.get("y")
    is_max = bool(win_cfg.get("maximized", False))
    if x is not None and y is not None and WinForms is not None:
        try:
            xi, yi = int(x), int(y)
            valid = False
            for scr in WinForms.Screen.AllScreens:
                b = scr.WorkingArea
                if xi + 120 > b.Left and xi < b.Right - 120 and yi + 60 > b.Top and yi < b.Bottom - 60:
                    valid = True
                    break
            if not valid:
                x, y = None, None
            else:
                x, y = xi, yi
        except Exception:
            x, y = None, None
    else:
        x, y = None, None
    return w, h, x, y, is_max


class WindowApi:
    def __init__(self) -> None:
        self._window: webview.Window | None = None
        self._maximized = False
        self._on_top = False
        self._force_quitting = False
        self._tray = None
        self._tray_play_item = None
        self._tray_icon_obj = None
        self._hidden_to_tray = False

    def attach(self, window: webview.Window) -> None:
        self._window = window

    def _native(self):
        return getattr(self._window, "native", None) if self._window else None

    def _run_js_safe(self, code: str) -> None:
        if not self._window:
            return
        try:
            self._window.evaluate_js(code)
        except Exception:
            pass

    def _save_geometry(self) -> None:
        native = self._native()
        if native is None or WinForms is None:
            return
        try:
            is_max = native.WindowState == WinForms.FormWindowState.Maximized
            bounds = native.RestoreBounds if is_max else native.Bounds
            if bounds.Width >= 920 and bounds.Height >= 620:
                app_server.cache_mgr.update_config({
                    "window": {
                        "width": int(bounds.Width),
                        "height": int(bounds.Height),
                        "x": int(bounds.X),
                        "y": int(bounds.Y),
                        "maximized": bool(is_max),
                    }
                })
        except Exception:
            pass

    def setup_tray(self, restore_maximized: bool = False) -> None:
        if os.name != "nt" or WinForms is None:
            return
        native = self._native()
        if native is None:
            return

        def _init_on_ui() -> None:
            try:
                if restore_maximized:
                    native.WindowState = WinForms.FormWindowState.Maximized
                    self._maximized = True
                icon_path = _get_icon_path()
                if icon_path is not None:
                    try:
                        self._tray_icon_obj = Drawing.Icon(str(icon_path))
                        native.Icon = self._tray_icon_obj
                    except Exception:
                        self._tray_icon_obj = Drawing.SystemIcons.Application
                else:
                    self._tray_icon_obj = Drawing.SystemIcons.Application

                menu = WinForms.ContextMenuStrip()
                show_item = WinForms.ToolStripMenuItem("显示主窗口")
                show_item.Click += lambda s, e: self.show_from_tray()
                self._tray_play_item = WinForms.ToolStripMenuItem("播放 / 暂停")
                self._tray_play_item.Click += lambda s, e: self._run_js_safe("window.__trayCmd?.('togglePlay')")
                prev_item = WinForms.ToolStripMenuItem("上一首")
                prev_item.Click += lambda s, e: self._run_js_safe("window.__trayCmd?.('prev')")
                next_item = WinForms.ToolStripMenuItem("下一首")
                next_item.Click += lambda s, e: self._run_js_safe("window.__trayCmd?.('next')")
                cache_item = WinForms.ToolStripMenuItem("打开缓存目录")
                cache_item.Click += lambda s, e: self.open_folder("cache")
                exit_item = WinForms.ToolStripMenuItem("退出网易云")
                exit_item.Click += lambda s, e: self.force_exit()

                menu.Items.Add(show_item)
                menu.Items.Add(WinForms.ToolStripSeparator())
                menu.Items.Add(self._tray_play_item)
                menu.Items.Add(prev_item)
                menu.Items.Add(next_item)
                menu.Items.Add(WinForms.ToolStripSeparator())
                menu.Items.Add(cache_item)
                menu.Items.Add(exit_item)

                tray = WinForms.NotifyIcon()
                tray.Icon = self._tray_icon_obj
                tray.Text = _APP_TITLE
                tray.ContextMenuStrip = menu
                tray.Visible = True
                tray.DoubleClick += lambda s, e: self.show_from_tray()
                self._tray = tray
            except Exception:
                pass

        try:
            native.BeginInvoke(System.Action(_init_on_ui))
        except Exception:
            pass

    def dispose_tray(self) -> None:
        if self._tray is not None:
            try:
                self._tray.Visible = False
                self._tray.Dispose()
            except Exception:
                pass
            self._tray = None

    def show_from_tray(self) -> None:
        native = self._native()
        if native is None:
            return

        def _show() -> None:
            try:
                self._hidden_to_tray = False
                native.Show()
                if native.WindowState == WinForms.FormWindowState.Minimized:
                    native.WindowState = WinForms.FormWindowState.Normal
                native.Activate()
                native.BringToFront()
            except Exception:
                pass

        try:
            native.BeginInvoke(System.Action(_show))
        except Exception:
            pass
        self._run_js_safe("window.__onAppVisibility?.(true)")

    def hide_to_tray(self) -> None:
        native = self._native()
        if native is None:
            return
        self._save_geometry()

        def _hide() -> None:
            try:
                self._hidden_to_tray = True
                native.Hide()
            except Exception:
                pass

        try:
            native.BeginInvoke(System.Action(_hide))
        except Exception:
            pass
        self._run_js_safe("window.__onAppVisibility?.(false)")

    def update_tray_state(self, text: str = "", playing: bool = False) -> None:
        if self._tray is None:
            return
        native = self._native()
        if native is None:
            return
        tip = (text or _APP_TITLE)[:62]

        def _upd() -> None:
            try:
                if self._tray is not None:
                    self._tray.Text = tip
                if self._tray_play_item is not None:
                    self._tray_play_item.Text = "暂停" if playing else "播放"
            except Exception:
                pass

        try:
            native.BeginInvoke(System.Action(_upd))
        except Exception:
            pass

    def start_drag(self) -> None:
        """Hand window dragging straight to native Win32 DWM (0 JS mousemove IPC, 120/240Hz smooth + Snap!)."""
        if os.name != "nt" or _user32 is None:
            return
        native = self._native()
        if native is None:
            return
        hwnd = wintypes.HWND(int(native.Handle.ToInt64()))

        def _do_drag() -> None:
            if (_user32.GetAsyncKeyState(_VK_LBUTTON) & 0x8000) == 0:
                return
            _user32.ReleaseCapture()
            _user32.SendMessageW(hwnd, _WM_NCLBUTTONDOWN, _HTCAPTION, 0)

        try:
            native.BeginInvoke(System.Action(_do_drag))
        except Exception:
            pass

    def minimize(self) -> None:
        if self._window:
            self._window.minimize()

    def toggle_maximize(self) -> bool:
        if not self._window:
            return False
        native = self._native()
        if native is not None and WinForms is not None:
            try:
                is_max = native.WindowState == WinForms.FormWindowState.Maximized
            except Exception:
                is_max = self._maximized
        else:
            is_max = self._maximized
        if is_max:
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

    def pick_cache_dir(self, initial_dir: str = "") -> str:
        """Open native Windows FolderBrowserDialog on the WinForms UI thread."""
        if os.name != "nt" or WinForms is None:
            return ""
        native = self._native()
        if native is None:
            return ""
        result_box = {"path": ""}
        done = threading.Event()

        def _pick() -> None:
            try:
                dlg = WinForms.FolderBrowserDialog()
                dlg.Description = "选择本地缓存保存目录（音频 / 封面 / 歌词）"
                dlg.ShowNewFolderButton = True
                start = initial_dir or str(app_server.cache_mgr.cache_dir)
                if start and os.path.isdir(start):
                    dlg.SelectedPath = start
                if dlg.ShowDialog(native) == WinForms.DialogResult.OK:
                    result_box["path"] = str(dlg.SelectedPath)
            except Exception:
                pass
            finally:
                done.set()

        try:
            native.BeginInvoke(System.Action(_pick))
            done.wait(timeout=120)
        except Exception:
            pass
        return result_box["path"]

    def open_folder(self, kind: str = "cache") -> str:
        if kind == "data":
            target = get_app_data_dir()
        elif kind == "root":
            target = get_app_root()
        else:
            target = app_server.cache_mgr.cache_dir
        target.mkdir(parents=True, exist_ok=True)
        try:
            if os.name == "nt":
                os.startfile(str(target))
        except Exception:
            pass
        return str(target)

    def open_custom_css(self) -> str:
        css_path = app_server.get_custom_css_path()
        try:
            if os.name == "nt":
                os.startfile(str(css_path))
        except Exception:
            pass
        return str(css_path)

    def close(self) -> None:
        cfg = app_server.cache_mgr.get_config()
        if cfg.get("closeBehavior") == "tray" and self._tray is not None and not self._force_quitting:
            self.hide_to_tray()
            return
        self.force_exit()

    def force_exit(self) -> None:
        self._force_quitting = True
        self._save_geometry()
        self.dispose_tray()
        if self._window:
            try:
                self._window.destroy()
            except Exception:
                pass


def main() -> None:
    mutex = _acquire_single_instance()
    if mutex is None:
        return

    httpd = app_server.create_server(app_server.HOST, app_server.PORT)
    port = httpd.server_address[1]
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()

    for _ in range(75):
        if _is_up(port):
            break
        time.sleep(0.02)

    api = WindowApi()
    app_url = f"http://{app_server.HOST}:{port}/?desktop=1"
    storage_dir = get_app_data_dir() / "webview2"
    storage_dir.mkdir(parents=True, exist_ok=True)

    cfg = app_server.cache_mgr.get_config()
    w, h, x, y, was_max = _validate_window_geom(cfg.get("window") or {})

    win_kwargs = {
        "title": _APP_TITLE,
        "url": app_url,
        "width": w,
        "height": h,
        "min_size": (920, 620),
        "frameless": True,
        "easy_drag": False,
        "resizable": True,
        "background_color": "#090b14",
        "js_api": api,
    }
    if x is not None and y is not None:
        win_kwargs["x"] = x
        win_kwargs["y"] = y

    window = webview.create_window(**win_kwargs)
    api.attach(window)

    def _on_closing() -> bool:
        if api._force_quitting:
            api._save_geometry()
            api.dispose_tray()
            return True
        c = app_server.cache_mgr.get_config()
        if c.get("closeBehavior") == "tray" and api._tray is not None:
            api.hide_to_tray()
            return False
        api._force_quitting = True
        api._save_geometry()
        api.dispose_tray()
        return True

    def _on_shown() -> None:
        api.setup_tray(restore_maximized=was_max)

    window.events.closing += _on_closing
    window.events.shown += _on_shown

    try:
        webview.start(
            gui="edgechromium",
            debug=False,
            private_mode=False,
            storage_path=str(storage_dir),
        )
    finally:
        api.dispose_tray()
        try:
            httpd.shutdown()
            httpd.server_close()
        except Exception:
            pass


if __name__ == "__main__":
    main()
