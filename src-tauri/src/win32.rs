//! Native Win32 helpers for Tauri v2 desktop client:
//! - Single-instance mutex (activates existing window if launched twice)
//! - DPAPI protect/unprotect for session.dpapi
//! - Win11 DWM rounded corners & dark mode
//! - Zero-lag native window dragging (ReleaseCapture + WM_NCLBUTTONDOWN HTCAPTION)
//! - Native Win32 System Tray (Shell_NotifyIconW) + Global Hotkeys

use crossbeam_channel::Sender;
use std::ffi::OsStr;
use std::os::windows::ffi::OsStrExt;
use std::path::Path;
use std::ptr::{null, null_mut};
use std::sync::atomic::{AtomicBool, AtomicIsize, Ordering};
use std::sync::OnceLock;
use windows_sys::Win32::Foundation::{
    CloseHandle, GetLastError, LocalFree, ERROR_ALREADY_EXISTS, HANDLE, HWND, LPARAM, LRESULT,
    POINT, WPARAM,
};
use windows_sys::Win32::Graphics::Dwm::DwmSetWindowAttribute;
use windows_sys::Win32::Security::Cryptography::{
    CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::System::Threading::CreateMutexW;
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, RegisterHotKey, ReleaseCapture, UnregisterHotKey, MOD_ALT, MOD_CONTROL,
    MOD_NOREPEAT, VK_LEFT, VK_LBUTTON, VK_RIGHT, VK_SPACE,
};
use windows_sys::Win32::UI::Shell::{
    ShellExecuteW, Shell_NotifyIconW, NIF_ICON, NIF_MESSAGE, NIF_TIP, NIM_ADD, NIM_DELETE,
    NIM_MODIFY, NOTIFYICONDATAW,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    AppendMenuW, CreatePopupMenu, CreateWindowExW, DefWindowProcW, DestroyIcon, DestroyMenu,
    DispatchMessageW, FindWindowW, GetCursorPos, GetMessageW, LoadIconW, LoadImageW, PostMessageW,
    RegisterClassW, SendMessageW, SetForegroundWindow, ShowWindow, TrackPopupMenu, TranslateMessage,
    HICON, HTCAPTION, IDI_APPLICATION, IMAGE_ICON, LR_DEFAULTSIZE, LR_LOADFROMFILE, MF_SEPARATOR,
    MF_STRING, MSG, SW_RESTORE, SW_SHOW, TPM_BOTTOMALIGN, TPM_LEFTALIGN, TPM_NONOTIFY,
    TPM_RETURNCMD, WM_COMMAND, WM_HOTKEY, WM_LBUTTONDBLCLK, WM_NULL, WM_NCLBUTTONDOWN,
    WM_RBUTTONUP, WM_USER, WNDCLASSW,
};

pub const APP_TITLE: &str = "Apple 网易云 · Liquid Glass";
const MUTEX_NAME: &str = "Local\\WYCloudMusic_AppleStyle_Tauri_SingleInstance";
const WM_TRAYICON: u32 = WM_USER + 101;
const WM_UPDATE_TRAY: u32 = WM_USER + 102;
const WM_QUIT_TRAY: u32 = WM_USER + 103;

const CMD_SHOW: usize = 1001;
const CMD_TOGGLE_PLAY: usize = 1002;
const CMD_PREV: usize = 1003;
const CMD_NEXT: usize = 1004;
const CMD_CACHE: usize = 1005;
const CMD_EXIT: usize = 1006;

const HK_PLAY: i32 = 2001;
const HK_PREV: i32 = 2002;
const HK_NEXT: i32 = 2003;

#[derive(Clone, Copy, Debug)]
pub enum TrayEvent {
    Show,
    TogglePlay,
    Prev,
    Next,
    Exit,
}

static TRAY_HWND: AtomicIsize = AtomicIsize::new(0);
static TRAY_PLAYING: AtomicBool = AtomicBool::new(false);
static TRAY_TX: OnceLock<Sender<TrayEvent>> = OnceLock::new();
static CACHE_DIR_STR: OnceLock<parking_lot::Mutex<String>> = OnceLock::new();
static TRAY_TIP_STR: OnceLock<parking_lot::Mutex<String>> = OnceLock::new();

fn to_wide(s: &str) -> Vec<u16> {
    OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
}

pub fn acquire_single_instance() -> Option<isize> {
    let name = to_wide(MUTEX_NAME);
    unsafe {
        let h: HANDLE = CreateMutexW(null(), 0, name.as_ptr());
        if !h.is_null() && GetLastError() == ERROR_ALREADY_EXISTS {
            let title = to_wide(APP_TITLE);
            let existing = FindWindowW(null(), title.as_ptr());
            if !existing.is_null() {
                ShowWindow(existing, SW_RESTORE);
                SetForegroundWindow(existing);
            }
            CloseHandle(h);
            return None;
        }
        Some(h as isize)
    }
}

pub fn apply_win11_dwm(hwnd_raw: isize, is_dark: bool) {
    if hwnd_raw == 0 {
        return;
    }
    let hwnd = hwnd_raw as HWND;
    unsafe {
        let dark: i32 = if is_dark { 1 } else { 0 };
        let _ = DwmSetWindowAttribute(hwnd, 20, &dark as *const _ as *const _, 4);
        let corner: i32 = 2; // DWMWCP_ROUND
        let _ = DwmSetWindowAttribute(hwnd, 33, &corner as *const _ as *const _, 4);
    }
}

pub fn start_native_drag(hwnd_raw: isize) {
    if hwnd_raw == 0 {
        return;
    }
    unsafe {
        if (GetAsyncKeyState(VK_LBUTTON as i32) as u16 & 0x8000) == 0 {
            return;
        }
        ReleaseCapture();
        SendMessageW(hwnd_raw as HWND, WM_NCLBUTTONDOWN, HTCAPTION as WPARAM, 0);
    }
}

pub fn open_path(path: &Path) {
    let op = to_wide("open");
    let target = to_wide(&path.to_string_lossy());
    unsafe {
        ShellExecuteW(null_mut(), op.as_ptr(), target.as_ptr(), null(), null(), SW_SHOW);
    }
}

pub fn dpapi_protect(plain: &[u8]) -> Option<Vec<u8>> {
    unsafe {
        let mut in_blob = CRYPT_INTEGER_BLOB {
            cbData: plain.len() as u32,
            pbData: plain.as_ptr() as *mut u8,
        };
        let mut out_blob = CRYPT_INTEGER_BLOB {
            cbData: 0,
            pbData: null_mut(),
        };
        let ok = CryptProtectData(
            &mut in_blob,
            null(),
            null(),
            null(),
            null(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut out_blob,
        );
        if ok == 0 || out_blob.pbData.is_null() {
            return None;
        }
        let res = std::slice::from_raw_parts(out_blob.pbData, out_blob.cbData as usize).to_vec();
        LocalFree(out_blob.pbData as _);
        Some(res)
    }
}

pub fn dpapi_unprotect(cipher: &[u8]) -> Option<Vec<u8>> {
    unsafe {
        let mut in_blob = CRYPT_INTEGER_BLOB {
            cbData: cipher.len() as u32,
            pbData: cipher.as_ptr() as *mut u8,
        };
        let mut out_blob = CRYPT_INTEGER_BLOB {
            cbData: 0,
            pbData: null_mut(),
        };
        let ok = CryptUnprotectData(
            &mut in_blob,
            null_mut(),
            null(),
            null(),
            null(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut out_blob,
        );
        if ok == 0 || out_blob.pbData.is_null() {
            return None;
        }
        let res = std::slice::from_raw_parts(out_blob.pbData, out_blob.cbData as usize).to_vec();
        LocalFree(out_blob.pbData as _);
        Some(res)
    }
}

pub fn is_tray_playing() -> bool {
    TRAY_PLAYING.load(Ordering::SeqCst)
}

pub fn update_tray_state(tip: &str, playing: bool, cache_dir: &str) {
    TRAY_PLAYING.store(playing, Ordering::SeqCst);
    if let Some(m) = TRAY_TIP_STR.get() {
        *m.lock() = if tip.is_empty() {
            APP_TITLE.to_string()
        } else {
            tip.chars().take(62).collect()
        };
    }
    if let Some(c) = CACHE_DIR_STR.get() {
        *c.lock() = cache_dir.to_string();
    }
    let hwnd = TRAY_HWND.load(Ordering::SeqCst);
    if hwnd != 0 {
        unsafe { PostMessageW(hwnd as HWND, WM_UPDATE_TRAY, 0, 0) };
    }
}

pub fn shutdown_tray() {
    let hwnd = TRAY_HWND.load(Ordering::SeqCst);
    if hwnd != 0 {
        unsafe { PostMessageW(hwnd as HWND, WM_QUIT_TRAY, 0, 0) };
    }
}

fn fill_tip(buf: &mut [u16; 128], text: &str) {
    buf.fill(0);
    let w: Vec<u16> = text.encode_utf16().take(127).collect();
    buf[..w.len()].copy_from_slice(&w);
}

fn send_ev(ev: TrayEvent) {
    if let Some(tx) = TRAY_TX.get() {
        let _ = tx.send(ev);
    }
}

unsafe extern "system" fn tray_wnd_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    match msg {
        WM_TRAYICON => {
            let ev = lparam as u32;
            if ev == WM_LBUTTONDBLCLK {
                send_ev(TrayEvent::Show);
                return 0;
            }
            if ev == WM_RBUTTONUP {
                let menu = CreatePopupMenu();
                if !menu.is_null() {
                    let play_label = if TRAY_PLAYING.load(Ordering::SeqCst) { "暂停" } else { "播放 / 暂停" };
                    AppendMenuW(menu, MF_STRING, CMD_SHOW, to_wide("显示主窗口").as_ptr());
                    AppendMenuW(menu, MF_SEPARATOR, 0, null());
                    AppendMenuW(menu, MF_STRING, CMD_TOGGLE_PLAY, to_wide(play_label).as_ptr());
                    AppendMenuW(menu, MF_STRING, CMD_PREV, to_wide("上一首").as_ptr());
                    AppendMenuW(menu, MF_STRING, CMD_NEXT, to_wide("下一首").as_ptr());
                    AppendMenuW(menu, MF_SEPARATOR, 0, null());
                    AppendMenuW(menu, MF_STRING, CMD_CACHE, to_wide("打开缓存目录").as_ptr());
                    AppendMenuW(menu, MF_STRING, CMD_EXIT, to_wide("退出网易云").as_ptr());
                    let mut pt = POINT { x: 0, y: 0 };
                    GetCursorPos(&mut pt);
                    SetForegroundWindow(hwnd);
                    let cmd = TrackPopupMenu(
                        menu,
                        TPM_RETURNCMD | TPM_NONOTIFY | TPM_LEFTALIGN | TPM_BOTTOMALIGN,
                        pt.x,
                        pt.y,
                        0,
                        hwnd,
                        null(),
                    );
                    PostMessageW(hwnd, WM_NULL, 0, 0);
                    DestroyMenu(menu);
                    match cmd as usize {
                        CMD_SHOW => send_ev(TrayEvent::Show),
                        CMD_TOGGLE_PLAY => send_ev(TrayEvent::TogglePlay),
                        CMD_PREV => send_ev(TrayEvent::Prev),
                        CMD_NEXT => send_ev(TrayEvent::Next),
                        CMD_CACHE => {
                            if let Some(m) = CACHE_DIR_STR.get() {
                                let d = m.lock().clone();
                                if !d.is_empty() {
                                    open_path(Path::new(&d));
                                }
                            }
                        }
                        CMD_EXIT => send_ev(TrayEvent::Exit),
                        _ => {}
                    }
                }
                return 0;
            }
        }
        WM_HOTKEY => {
            match wparam as i32 {
                HK_PLAY => send_ev(TrayEvent::TogglePlay),
                HK_PREV => send_ev(TrayEvent::Prev),
                HK_NEXT => send_ev(TrayEvent::Next),
                _ => {}
            }
            return 0;
        }
        WM_COMMAND => return 0,
        _ => {}
    }
    DefWindowProcW(hwnd, msg, wparam, lparam)
}

pub fn spawn_tray_and_hotkeys(
    tx: Sender<TrayEvent>,
    icon_path: Option<std::path::PathBuf>,
    initial_cache_dir: String,
) {
    let _ = TRAY_TX.set(tx);
    let _ = CACHE_DIR_STR.set(parking_lot::Mutex::new(initial_cache_dir));
    let _ = TRAY_TIP_STR.set(parking_lot::Mutex::new(APP_TITLE.to_string()));

    std::thread::Builder::new()
        .name("win32-tray".into())
        .spawn(move || unsafe {
            let hinst = GetModuleHandleW(null());
            let class_name = to_wide("AppleNeteaseTauriTrayCls");
            let wc = WNDCLASSW {
                lpfnWndProc: Some(tray_wnd_proc),
                hInstance: hinst,
                lpszClassName: class_name.as_ptr(),
                ..std::mem::zeroed()
            };
            RegisterClassW(&wc);
            let hwnd = CreateWindowExW(
                0,
                class_name.as_ptr(),
                class_name.as_ptr(),
                0,
                0,
                0,
                0,
                0,
                null_mut(),
                null_mut(),
                hinst,
                null(),
            );
            if hwnd.is_null() {
                return;
            }
            TRAY_HWND.store(hwnd as isize, Ordering::SeqCst);

            let mut hicon: HICON = null_mut();
            let mut custom_icon = false;
            if let Some(p) = icon_path {
                if p.is_file() {
                    let wp = to_wide(&p.to_string_lossy());
                    let loaded = LoadImageW(
                        null_mut(),
                        wp.as_ptr(),
                        IMAGE_ICON,
                        32,
                        32,
                        LR_LOADFROMFILE | LR_DEFAULTSIZE,
                    );
                    if !loaded.is_null() {
                        hicon = loaded as _;
                        custom_icon = true;
                    }
                }
            }
            if hicon.is_null() {
                hicon = LoadIconW(null_mut(), IDI_APPLICATION);
            }

            let mut nid: NOTIFYICONDATAW = std::mem::zeroed();
            nid.cbSize = std::mem::size_of::<NOTIFYICONDATAW>() as u32;
            nid.hWnd = hwnd;
            nid.uID = 1;
            nid.uFlags = NIF_MESSAGE | NIF_ICON | NIF_TIP;
            nid.uCallbackMessage = WM_TRAYICON;
            nid.hIcon = hicon;
            fill_tip(&mut nid.szTip, APP_TITLE);
            Shell_NotifyIconW(NIM_ADD, &nid);

            let mods = MOD_CONTROL | MOD_ALT | MOD_NOREPEAT;
            RegisterHotKey(hwnd, HK_PLAY, mods, VK_SPACE as u32);
            RegisterHotKey(hwnd, HK_PREV, mods, VK_LEFT as u32);
            RegisterHotKey(hwnd, HK_NEXT, mods, VK_RIGHT as u32);

            let mut msg: MSG = std::mem::zeroed();
            while GetMessageW(&mut msg, null_mut(), 0, 0) > 0 {
                if msg.message == WM_UPDATE_TRAY {
                    if let Some(t) = TRAY_TIP_STR.get() {
                        let txt = t.lock().clone();
                        fill_tip(&mut nid.szTip, &txt);
                        Shell_NotifyIconW(NIM_MODIFY, &nid);
                    }
                    continue;
                }
                if msg.message == WM_QUIT_TRAY {
                    break;
                }
                TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }

            UnregisterHotKey(hwnd, HK_PLAY);
            UnregisterHotKey(hwnd, HK_PREV);
            UnregisterHotKey(hwnd, HK_NEXT);
            Shell_NotifyIconW(NIM_DELETE, &nid);
            if custom_icon && !hicon.is_null() {
                DestroyIcon(hicon);
            }
            TRAY_HWND.store(0, Ordering::SeqCst);
        })
        .ok();
}
