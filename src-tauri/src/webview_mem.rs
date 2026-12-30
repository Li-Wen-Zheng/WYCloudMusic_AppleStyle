//! WebView2 memory optimization & safe tray-hide suspension controller.
//!
//! - Lean Chromium launch flags disabling unused browser services and capping caches.
//! - Switches WebView2 to `COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW` while hidden in tray.
//! - After a 30s grace period in tray, calls `ICoreWebView2_3::TrySuspend` ONLY when either:
//!   1. Playback is paused/idle, OR
//!   2. Audio is being rendered by the Rust native WASAPI engine (`cpal`),
//!   so HTML `<audio>` / WebAudio playback is never interrupted.
//! - Automatically resumes before foreground show, tray/hotkey commands, native audio
//!   track transitions, single-instance focus activation, and graceful exit.

use parking_lot::{Condvar, Mutex};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::WebviewWindow;
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2_19, ICoreWebView2_3, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW,
    COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
};
use webview2_com::TrySuspendCompletedHandler;
use windows_core::Interface;

/// Chromium/WebView2 launch arguments that strip unused browser features and cap
/// redundant browser caches (since the Rust backend already maintains local caches),
/// without touching GPU compositing, CSS rendering, or audio quality.
pub const BROWSER_ARGS: &str = concat!(
    "--disable-background-networking ",
    "--disable-component-update ",
    "--disable-sync ",
    "--disable-default-apps ",
    "--disable-domain-reliability ",
    "--disable-extensions ",
    "--disable-print-preview ",
    "--no-first-run ",
    "--disk-cache-size=16777216 ",
    "--media-cache-size=8388608 ",
    "--js-flags=--max-old-space-size=128 ",
    "--disable-features=Translate,OptimizationHints,MediaRouter,DialMediaRouteProvider,InterestFeedContentSuggestions,AutofillServerCommunication"
);

const TRAY_SUSPEND_DELAY: Duration = Duration::from_secs(30);

struct TimerSlot {
    deadline: Option<(u64, Instant)>,
}

pub struct WebViewPowerState {
    hidden: AtomicBool,
    suspended: AtomicBool,
    low_mem: AtomicBool,
    gen: AtomicU64,
    timer: Mutex<TimerSlot>,
    cv: Condvar,
    trim_backend: Arc<dyn Fn() + Send + Sync>,
}

impl WebViewPowerState {
    pub fn spawn(
        win: WebviewWindow,
        trim_backend: impl Fn() + Send + Sync + 'static,
    ) -> Arc<Self> {
        let state = Arc::new(Self {
            hidden: AtomicBool::new(false),
            suspended: AtomicBool::new(false),
            low_mem: AtomicBool::new(false),
            gen: AtomicU64::new(0),
            timer: Mutex::new(TimerSlot { deadline: None }),
            cv: Condvar::new(),
            trim_backend: Arc::new(trim_backend),
        });
        let worker = state.clone();
        let _ = std::thread::Builder::new()
            .name("webview-power".into())
            .spawn(move || worker.timer_loop(win));
        state
    }

    pub fn is_hidden(&self) -> bool {
        self.hidden.load(Ordering::SeqCst)
    }

    pub fn is_suspended(&self) -> bool {
        self.suspended.load(Ordering::SeqCst)
    }

    pub fn is_low_mem(&self) -> bool {
        self.low_mem.load(Ordering::SeqCst)
    }

    /// Decide whether calling `TrySuspend` is safe right now without cutting off audio.
    fn can_safely_suspend(tray_playing: bool, native_playing: bool) -> bool {
        !tray_playing || native_playing
    }

    fn set_memory_target(win: &WebviewWindow, low: bool) {
        let level = if low {
            COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW
        } else {
            COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL
        };
        let _ = win.with_webview(move |wv| unsafe {
            if let Ok(core) = wv.controller().CoreWebView2() {
                if let Ok(wv19) = core.cast::<ICoreWebView2_19>() {
                    let _ = wv19.SetMemoryUsageTargetLevel(level);
                }
            }
        });
    }

    /// Schedule a delayed suspend check after `TRAY_SUSPEND_DELAY` while hidden in tray.
    pub fn schedule_suspend(&self) {
        if !self.hidden.load(Ordering::SeqCst) {
            return;
        }
        let my_gen = self.gen.fetch_add(1, Ordering::SeqCst) + 1;
        let mut slot = self.timer.lock();
        slot.deadline = Some((my_gen, Instant::now() + TRAY_SUSPEND_DELAY));
        self.cv.notify_one();
    }

    /// Called when the window is minimized to the taskbar (reclaims idle browser & backend caches
    /// without suspending or interrupting HTML5/WASAPI playback).
    pub fn on_minimize(&self, win: &WebviewWindow) {
        if !self.low_mem.swap(true, Ordering::SeqCst) {
            Self::set_memory_target(win, true);
        }
        (self.trim_backend)();
    }

    /// Called when the window is hidden to the system tray.
    pub fn on_hide_to_tray(&self, win: &WebviewWindow) {
        self.hidden.store(true, Ordering::SeqCst);
        self.low_mem.store(true, Ordering::SeqCst);
        Self::set_memory_target(win, true);
        self.schedule_suspend();
    }

    /// Called when the window is shown / focused / restored from tray or single-instance.
    pub fn on_show_window(&self, win: &WebviewWindow) {
        let was_hidden = self.hidden.swap(false, Ordering::SeqCst);
        let was_suspended = self.suspended.swap(false, Ordering::SeqCst);
        let was_low = self.low_mem.swap(false, Ordering::SeqCst);
        self.gen.fetch_add(1, Ordering::SeqCst);
        self.timer.lock().deadline = None;
        if !was_hidden && !was_suspended && !was_low {
            return;
        }
        let _ = win.with_webview(move |wv| unsafe {
            let ctrl = wv.controller();
            let _ = ctrl.SetIsVisible(true);
            if let Ok(core) = ctrl.CoreWebView2() {
                if let Ok(wv3) = core.cast::<ICoreWebView2_3>() {
                    let _ = wv3.Resume();
                }
                if let Ok(wv19) = core.cast::<ICoreWebView2_19>() {
                    let _ = wv19.SetMemoryUsageTargetLevel(
                        COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
                    );
                }
            }
        });
    }

    /// Synchronously resume the WebView if it is currently suspended so that a background
    /// JS evaluation (tray control, hotkey, native audio transition, or exit) can run.
    pub fn resume_for_background_eval(&self, win: &WebviewWindow) {
        self.gen.fetch_add(1, Ordering::SeqCst);
        self.timer.lock().deadline = None;
        if !self.suspended.swap(false, Ordering::SeqCst) {
            return;
        }
        let (tx, rx) = crossbeam_channel::bounded::<()>(1);
        let dispatched = win.with_webview(move |wv| unsafe {
            if let Ok(core) = wv.controller().CoreWebView2() {
                if let Ok(wv3) = core.cast::<ICoreWebView2_3>() {
                    let _ = wv3.Resume();
                }
            }
            let _ = tx.send(());
        });
        if dispatched.is_ok() {
            let _ = rx.recv_timeout(Duration::from_millis(500));
        }
    }

    fn timer_loop(self: Arc<Self>, win: WebviewWindow) {
        loop {
            let target_gen = {
                let mut slot = self.timer.lock();
                loop {
                    match slot.deadline {
                        None => self.cv.wait(&mut slot),
                        Some((g, when)) => {
                            let now = Instant::now();
                            if now >= when {
                                slot.deadline = None;
                                break g;
                            }
                            self.cv.wait_until(&mut slot, when);
                        }
                    }
                }
            };

            if !self.hidden.load(Ordering::SeqCst)
                || self.gen.load(Ordering::SeqCst) != target_gen
                || self.suspended.load(Ordering::SeqCst)
            {
                continue;
            }

            // Reclaim rebuildable Rust RAM caches once idle in tray for 30s.
            (self.trim_backend)();

            if !Self::can_safely_suspend(
                crate::win32::is_tray_playing(),
                crate::audio::is_native_playing(),
            ) {
                // HTML <audio>/WebAudio is actively playing: keep LOW memory target
                // without freezing the renderer process.
                continue;
            }

            let state_cb = self.clone();
            let _ = win.with_webview(move |wv| unsafe {
                // Re-check on UI thread to eliminate race with foreground restore.
                if !state_cb.hidden.load(Ordering::SeqCst)
                    || state_cb.gen.load(Ordering::SeqCst) != target_gen
                {
                    return;
                }
                let ctrl = wv.controller();
                // WebView2 requires IsVisible = false before TrySuspend will succeed.
                if ctrl.SetIsVisible(false).is_err() {
                    return;
                }
                let Ok(core) = ctrl.CoreWebView2() else {
                    let _ = ctrl.SetIsVisible(true);
                    return;
                };
                let Ok(wv3) = core.cast::<ICoreWebView2_3>() else {
                    let _ = ctrl.SetIsVisible(true);
                    return;
                };
                let state_done = state_cb.clone();
                let ctrl_done = ctrl.clone();
                let wv3_done = wv3.clone();
                let handler = TrySuspendCompletedHandler::create(Box::new(
                    move |hr, is_successful| {
                        let still_valid = state_done.hidden.load(Ordering::SeqCst)
                            && state_done.gen.load(Ordering::SeqCst) == target_gen;
                        if hr.is_ok() && is_successful {
                            if still_valid {
                                state_done.suspended.store(true, Ordering::SeqCst);
                            } else {
                                // Window woke up while TrySuspend was in flight.
                                let _ = ctrl_done.SetIsVisible(true);
                                let _ = wv3_done.Resume();
                                state_done.suspended.store(false, Ordering::SeqCst);
                            }
                        } else {
                            // Suspend declined (e.g. active media): restore controller visibility
                            // so future renders/restores remain clean.
                            let _ = ctrl_done.SetIsVisible(true);
                        }
                        Ok(())
                    },
                ));
                if wv3.TrySuspend(&handler).is_err() {
                    let _ = ctrl.SetIsVisible(true);
                }
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn suspend_safety_never_freezes_browser_audio() {
        assert!(WebViewPowerState::can_safely_suspend(false, false));
        assert!(WebViewPowerState::can_safely_suspend(true, true));
        assert!(!WebViewPowerState::can_safely_suspend(true, false));
    }

    #[test]
    fn browser_args_cap_caches_and_preserve_gpu() {
        assert!(BROWSER_ARGS.contains("--disk-cache-size="));
        assert!(BROWSER_ARGS.contains("--max-old-space-size="));
        assert!(!BROWSER_ARGS.contains("--disable-gpu"));
    }
}
