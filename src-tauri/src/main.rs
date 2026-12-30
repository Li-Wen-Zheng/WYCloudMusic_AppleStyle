#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod audio;
mod store;
mod cache;
mod crypto;
mod http_server;
mod json_cache;
mod netease;
mod webview_mem;
mod win32;

use cache::{app_data_dir, app_root, CacheManager};
use crossbeam_channel::unbounded;
use http_server::{spawn_server, ServerCtx, WinCommand};
use netease::NeteaseClient;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::{Manager, PhysicalPosition, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use webview_mem::WebViewPowerState;
use win32::{
    acquire_single_instance, apply_win11_dwm, shutdown_tray, spawn_tray_and_hotkeys,
    start_native_drag, update_tray_state, TrayEvent, APP_TITLE,
};

fn build_bridge_script(token: &str) -> String {
    format!(
        r#"(function() {{
  const __TOK = "{tok}";
  const callWin = (cmd, payload) => fetch("/api/win/" + cmd, {{
    method: "POST",
    keepalive: cmd === "report_listening",
    headers: {{ "Content-Type": "application/json", "X-App-Token": __TOK }},
    body: JSON.stringify(payload || {{}}),
  }}).then(r => r.json()).catch(() => ({{}}));
  window.pywebview = {{
    api: {{
      report_listening: event => callWin("report_listening", event),
      account_level: userId => callWin("account_level", {{ userId }}),
      store: payload => callWin("store", payload),
      audio: payload => callWin("audio", payload),
      cached_audio: payload => callWin("cached_audio", payload),
      prepare_audio: (id, bytes, signal) => fetch("/api/win/pcm?id=" + id, {{
        method:"POST", headers:{{"X-App-Token":__TOK}}, body:bytes, signal
      }}).then(r => r.json()),
      library: payload => callWin("library", payload),
      start_drag: () => {{ callWin("start_drag"); }},
      minimize: () => {{ callWin("minimize"); }},
      toggle_maximize: () => callWin("toggle_maximize").then(r => !!r.value),
      toggle_ontop: () => callWin("toggle_ontop").then(r => !!r.value),
      close: () => {{ callWin("close"); }},
      force_exit: () => {{ callWin("force_exit"); }},
      pick_cache_dir: (initial) => callWin("pick_cache_dir", {{ initial: initial || "" }}).then(r => r.value || ""),
      open_folder: (kind) => callWin("open_folder", {{ kind: kind || "cache" }}).then(r => r.value || ""),
      open_custom_css: () => callWin("open_custom_css").then(r => r.value || ""),
      update_tray_state: (text, playing) => {{ callWin("update_tray_state", {{ text: text || "", playing: !!playing }}); }},
    }},
  }};
}})();"#,
        tok = token
    )
}

fn save_window_geom(win: &tauri::WebviewWindow, cache: &CacheManager) {
    let is_max = win.is_maximized().unwrap_or(false);
    if !is_max {
        let scale = win.scale_factor().unwrap_or(1.0).max(0.5);
        if let (Ok(sz), Ok(pos)) = (win.inner_size(), win.outer_position()) {
            let lw = (sz.width as f64 / scale).round() as i32;
            let lh = (sz.height as f64 / scale).round() as i32;
            if lw >= 920 && lh >= 620 {
                let _ = cache.update_config_patch(&serde_json::json!({
                    "window": {
                        "width": lw,
                        "height": lh,
                        "x": pos.x,
                        "y": pos.y,
                        "maximized": false,
                    }
                }));
            }
        }
    } else {
        let _ = cache.update_config_patch(&serde_json::json!({
            "window": { "maximized": true }
        }));
    }
}

// The HTTP server lives in this process. Let the webview finish the last
// listening request before exiting, with a deadline even if the UI is hung.
fn request_exit(
    win: &tauri::WebviewWindow,
    cache: &CacheManager,
    quitting: &AtomicBool,
    power: &WebViewPowerState,
) {
    if quitting.swap(true, Ordering::SeqCst) {
        return;
    }
    power.resume_for_background_eval(win);
    save_window_geom(win, cache);
    let handle = win.app_handle().clone();
    let _ = win.eval("Promise.resolve(window.__finishListening?.()).finally(() => window.pywebview.api.force_exit())");
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(2));
        crate::store::checkpoint();
        shutdown_tray();
        handle.exit(0);
    });
}

fn main() {
    let _mutex = match acquire_single_instance() {
        Some(h) => h,
        None => return,
    };

    let cache = CacheManager::new();
    let client = NeteaseClient::new(cache.clone());
    let token = format!("{:016x}{:016x}", rand::random::<u64>(), rand::random::<u64>());
    let (win_tx, win_rx) = unbounded::<WinCommand>();
    let (tray_tx, tray_rx) = unbounded::<TrayEvent>();

    let srv_ctx = ServerCtx::new(cache.clone(), client, token.clone(), win_tx);
    let srv_ctx_trim = srv_ctx.clone();
    let port = spawn_server(srv_ctx, 18765);
    let app_url: tauri::Url = format!("http://127.0.0.1:{}/?desktop=1", port)
        .parse()
        .expect("valid localhost url");

    let cfg = cache.config();
    let init_w = (cfg.window.width as f64).clamp(920.0, 3840.0);
    let init_h = (cfg.window.height as f64).clamp(620.0, 2160.0);
    let init_x = cfg.window.x;
    let init_y = cfg.window.y;
    let was_max = cfg.window.maximized;

    let force_quit = Arc::new(AtomicBool::new(false));
    let fq_close = force_quit.clone();
    let cache_setup = cache.clone();
    let cache_close = cache.clone();
    let bridge_js = build_bridge_script(&token);
    let storage_dir = app_data_dir().join("webview2");
    let _ = std::fs::create_dir_all(&storage_dir);

    let icon_path = app_root().join("icon.ico");
    let icon_opt = if icon_path.is_file() { Some(icon_path) } else { None };
    spawn_tray_and_hotkeys(tray_tx, icon_opt, cache.cache_dir().to_string_lossy().to_string());

    let app = tauri::Builder::default()
        .setup(move |app| {
            let builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(app_url))
                .title(APP_TITLE)
                .inner_size(init_w, init_h)
                .min_inner_size(920.0, 620.0)
                .decorations(false)
                .disable_drag_drop_handler()
                .resizable(true)
                .transparent(false)
                .visible(true)
                .data_directory(storage_dir)
                .additional_browser_args(webview_mem::BROWSER_ARGS)
                .initialization_script(&bridge_js);

            let win = builder.build()?;
            let power = WebViewPowerState::spawn(win.clone(), move || srv_ctx_trim.trim_memory());
            if let (Some(x), Some(y)) = (init_x, init_y) {
                if x > -1600 && x < 7680 && y > -1600 && y < 4320 {
                    let _ = win.set_position(PhysicalPosition::new(x, y));
                } else {
                    let _ = win.center();
                }
            } else {
                let _ = win.center();
            }
            if was_max {
                let _ = win.maximize();
            }
            if let Ok(hwnd) = win.hwnd() {
                apply_win11_dwm(hwnd.0 as isize, true);
            }

            // Close interception (tray hide vs exit) & single-instance focus restore
            let win_ev = win.clone();
            let cache_ev = cache_close.clone();
            let fq_ev = fq_close.clone();
            let power_ev = power.clone();
            win.on_window_event(move |event| {
                match event {
                    WindowEvent::CloseRequested { api, .. } => {
                        api.prevent_close();
                        if cache_ev.config().close_behavior == "tray" {
                            save_window_geom(&win_ev, &cache_ev);
                            let _ = win_ev.hide();
                            let _ = win_ev.eval("window.__onAppVisibility?.(false)");
                            power_ev.on_hide_to_tray(&win_ev);
                        } else {
                            request_exit(&win_ev, &cache_ev, &fq_ev, &power_ev);
                        }
                    }
                    WindowEvent::Focused(true) => {
                        if power_ev.is_hidden() || power_ev.is_suspended() || power_ev.is_low_mem() {
                            power_ev.on_show_window(&win_ev);
                            let _ = win_ev.eval("window.__onAppVisibility?.(true)");
                        }
                    }
                    _ => {}
                }
            });

            // Background dispatcher for /api/win/* commands
            let win_cmd = win.clone();
            let cache_cmd = cache_setup.clone();
            let fq_cmd = force_quit.clone();
            let power_cmd = power.clone();
            let on_top_flag = Arc::new(AtomicBool::new(false));
            let handle_cmd = app.handle().clone();
            std::thread::Builder::new()
                .name("win-cmd".into())
                .spawn(move || {
                    while let Ok(cmd) = win_rx.recv() {
                        match cmd {
                            WinCommand::StartDrag => {
                                let w = win_cmd.clone();
                                let w_inner = w.clone();
                                let _ = w.run_on_main_thread(move || {
                                    if let Ok(hwnd) = w_inner.hwnd() {
                                        start_native_drag(hwnd.0 as isize);
                                    }
                                });
                            }
                            WinCommand::Minimize => {
                                let _ = win_cmd.minimize();
                                power_cmd.on_minimize(&win_cmd);
                            }
                            WinCommand::ToggleMaximize(reply) => {
                                let is_max = win_cmd.is_maximized().unwrap_or(false);
                                if is_max {
                                    let _ = win_cmd.unmaximize();
                                } else {
                                    let _ = win_cmd.maximize();
                                }
                                let _ = reply.send(!is_max);
                            }
                            WinCommand::ToggleOnTop(reply) => {
                                let next = !on_top_flag.load(Ordering::SeqCst);
                                on_top_flag.store(next, Ordering::SeqCst);
                                let _ = win_cmd.set_always_on_top(next);
                                let _ = reply.send(next);
                            }
                            WinCommand::Close => {
                                if cache_cmd.config().close_behavior == "tray" && !fq_cmd.load(Ordering::SeqCst) {
                                    save_window_geom(&win_cmd, &cache_cmd);
                                    let _ = win_cmd.hide();
                                    let _ = win_cmd.eval("window.__onAppVisibility?.(false)");
                                    power_cmd.on_hide_to_tray(&win_cmd);
                                } else {
                                    request_exit(&win_cmd, &cache_cmd, &fq_cmd, &power_cmd);
                                }
                            }
                            WinCommand::ForceExit => {
                                if fq_cmd.load(Ordering::SeqCst) {
                                    crate::store::checkpoint();
                                    shutdown_tray();
                                    handle_cmd.exit(0);
                                } else {
                                    request_exit(&win_cmd, &cache_cmd, &fq_cmd, &power_cmd);
                                }
                            }
                            WinCommand::PickCacheDir { initial, reply } => {
                                let mut dlg = rfd::FileDialog::new().set_title("选择本地缓存保存目录（音频 / 封面 / 歌词）");
                                if !initial.is_empty() && std::path::Path::new(&initial).is_dir() {
                                    dlg = dlg.set_directory(&initial);
                                }
                                let picked = dlg.pick_folder().map(|p| p.to_string_lossy().to_string()).unwrap_or_default();
                                let _ = reply.send(picked);
                            }
                            WinCommand::UpdateTray { text, playing } => {
                                let dir = cache_cmd.cache_dir().to_string_lossy().to_string();
                                update_tray_state(&text, playing, &dir);
                                if !playing && power_cmd.is_hidden() && !power_cmd.is_suspended() {
                                    power_cmd.schedule_suspend();
                                }
                            }
                        }
                    }
                })
                .ok();

            // Background dispatcher for Win32 Tray & Global Hotkey events
            let win_tr = win.clone();
            let cache_tr = cache_setup.clone();
            let fq_tr = force_quit.clone();
            let power_tr = power.clone();
            std::thread::Builder::new()
                .name("tray-events".into())
                .spawn(move || {
                    while let Ok(ev) = tray_rx.recv() {
                        match ev {
                            TrayEvent::Show => {
                                power_tr.on_show_window(&win_tr);
                                let _ = win_tr.show();
                                let _ = win_tr.unminimize();
                                let _ = win_tr.set_focus();
                                let _ = win_tr.eval("window.__onAppVisibility?.(true)");
                            }
                            TrayEvent::TogglePlay => {
                                power_tr.resume_for_background_eval(&win_tr);
                                let _ = win_tr.eval("window.__trayCmd?.('togglePlay')");
                                if power_tr.is_hidden() {
                                    power_tr.schedule_suspend();
                                }
                            }
                            TrayEvent::Prev => {
                                power_tr.resume_for_background_eval(&win_tr);
                                let _ = win_tr.eval("window.__trayCmd?.('prev')");
                                if power_tr.is_hidden() {
                                    power_tr.schedule_suspend();
                                }
                            }
                            TrayEvent::Next => {
                                power_tr.resume_for_background_eval(&win_tr);
                                let _ = win_tr.eval("window.__trayCmd?.('next')");
                                if power_tr.is_hidden() {
                                    power_tr.schedule_suspend();
                                }
                            }
                            TrayEvent::Exit => {
                                request_exit(&win_tr, &cache_tr, &fq_tr, &power_tr);
                            }
                        }
                    }
                })
                .ok();

            // Push instant native audio transition/error notifications to WebView
            let (audio_ev_tx, audio_ev_rx) = crossbeam_channel::bounded::<()>(4);
            crate::audio::set_notifier(audio_ev_tx);
            let win_aud = win.clone();
            let power_aud = power.clone();
            std::thread::Builder::new()
                .name("audio-events".into())
                .spawn(move || {
                    while audio_ev_rx.recv().is_ok() {
                        power_aud.resume_for_background_eval(&win_aud);
                        let _ = win_aud.eval("window.__nativeAudioNotify?.()");
                        if power_aud.is_hidden() {
                            power_aud.schedule_suspend();
                        }
                    }
                })
                .ok();

            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error building tauri app");

    app.run(|_, _| {});
}
