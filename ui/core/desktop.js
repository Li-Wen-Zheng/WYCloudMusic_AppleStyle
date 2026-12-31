function syncTrayInfo() {
  const t = currentTrack();
  const label = t ? `${t.title} - ${t.artist}` : "Apple 网易云";
  window.pywebview?.api?.update_tray_state?.(label, !!state.isPlaying);
}
function bindDesktop({ setVol, toggleMute }) {
  // Native Win32 zero-lag window dragging (replaces pywebview's slow JS mousemove IPC!)
  const isInteractiveDragHit = (target) => !!target?.closest?.("button, input, textarea, a, .win-controls, .topbar-actions, .segmented-control, .imm-back-btn, .icon-chrome-btn, .sidebar-search");
  document.querySelectorAll("[data-drag-region]").forEach((region) => {
    region.addEventListener("mousedown", (e) => {
      if (e.button !== 0 || isInteractiveDragHit(e.target)) return;
      if (window.pywebview?.api?.start_drag) {
        e.preventDefault();
        window.pywebview.api.start_drag();
      }
    });
    region.addEventListener("dblclick", (e) => {
      if (e.button !== 0 || isInteractiveDragHit(e.target)) return;
      window.pywebview?.api?.toggle_maximize?.();
    });
  });

  // Native window controls
  const doClose = () => window.pywebview?.api?.close?.();
  const doMin = () => window.pywebview?.api?.minimize?.();
  const doMax = () => window.pywebview?.api?.toggle_maximize?.();
  [el.winCloseBtn, el.immCloseBtn].forEach((b) => b.addEventListener("click", doClose));
  [el.winMinBtn, el.immMinBtn].forEach((b) => b.addEventListener("click", doMin));
  [el.winMaxBtn, el.immMaxBtn].forEach((b) => b.addEventListener("click", doMax));
  el.pinBtn.addEventListener("click", async () => {
    if (window.pywebview?.api?.toggle_ontop) { const p = await window.pywebview.api.toggle_ontop(); el.pinBtn.classList.toggle("active", p); showToast(p ? "已置顶" : "取消置顶"); }
  });

  // ResizeObserver keeps track bar & lyric heights accurate with zero timeout spam
  if (typeof ResizeObserver !== "undefined") {
    const ro = new ResizeObserver(() => {
      state.lyricMetricsDirty = true;
      refreshTrackMetrics();
      if (state.immersiveOpen) {
        measureLyricCenters();
        updateProgressUI(state.duration, true);
        updateWheelPositions(true);
      }
      wakeLoop();
    });
    if (el.progressTrack) ro.observe(el.progressTrack);
    if (el.miniProgressTrack) ro.observe(el.miniProgressTrack);
    if (el.lyricsStage) ro.observe(el.lyricsStage);
  } else {
    window.addEventListener("resize", () => {
      if (state.resizeRafId) return;
      state.resizeRafId = requestAnimationFrame(() => {
        state.resizeRafId = 0;
        state.lyricMetricsDirty = true;
        refreshTrackMetrics();
        if (state.immersiveOpen) {
          measureLyricCenters();
          updateProgressUI(state.duration, true);
          updateWheelPositions(true);
        }
        wakeLoop();
      });
    });
  }
  document.addEventListener("visibilitychange", () => {
    syncBgPausedClass();
    if (document.hidden) stopAllLoops();
    else wakeLoop();
  });
  window.addEventListener("focus", syncBgPausedClass);
  window.addEventListener("blur", syncBgPausedClass);
  window.addEventListener("beforeunload", () => {
    finishListening();
    void flushQueue();
  });
  // Hooks invoked by native WinForms system tray
  window.__trayCmd = (cmd) => {
    if (cmd === "togglePlay") setPlaying(!state.isPlaying);
    else if (cmd === "prev") prevTrack();
    else if (cmd === "next") nextTrack();
  };
  window.__onAppVisibility = (visible) => {
    state.appHidden = !visible;
    syncBgPausedClass();
    if (state.appHidden) {
      stopAllLoops();
      savePlaybackSnapshot();
    } else {
      updateProgressUI(state.duration, true);
      wakeLoop();
    }
  };
  window.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "r") { e.preventDefault(); reloadCustomSkin(); return; }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
      e.preventDefault();
      if (state.immersiveOpen) closeImmersive();
      el.sidebarSearchInput?.focus();
      el.sidebarSearchInput?.select();
      return;
    }
    if (["INPUT","TEXTAREA","SELECT"].includes(e.target.tagName)) return;
    if (e.code === "Space") { e.preventDefault(); setPlaying(!state.isPlaying); }
    else if (e.key === "Escape") {
      if (el.accountModal.classList.contains("open")) closeAccountModal();
      else if (state.quickPanelOpen) toggleQuickPanel(false);
      else if (state.settingsOpen) toggleSettings(false);
      else if (state.immersiveOpen) closeImmersive();
    } else if (e.key.toLowerCase() === "m") { toggleMute(); showToast(state.muted ? "已静音" : "取消静音", 1000); }
    else if (e.key.toLowerCase() === "l") { if (state.immersiveOpen) closeImmersive(); else openImmersive("lyrics"); }
    else if (e.key === "ArrowLeft") {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) prevTrack();
      else seekTo(state.currentTime - 5, true, false);
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) nextTrack();
      else seekTo(state.currentTime + 5, true, false);
    } else if (e.key === "ArrowUp") { e.preventDefault(); setVol(state.volume + 0.05); showToast(`音量 ${Math.round(state.volume * 100)}%`, 900); }
    else if (e.key === "ArrowDown") { e.preventDefault(); setVol(state.volume - 0.05); showToast(`音量 ${Math.round(state.volume * 100)}%`, 900); }
  });
  if ("mediaSession" in navigator) {
    try {
      navigator.mediaSession.setActionHandler("play", () => setPlaying(true));
      navigator.mediaSession.setActionHandler("pause", () => setPlaying(false));
      navigator.mediaSession.setActionHandler("previoustrack", prevTrack);
      navigator.mediaSession.setActionHandler("nexttrack", nextTrack);
      navigator.mediaSession.setActionHandler("seekto", (d) => { if (typeof d.seekTime === "number") seekTo(d.seekTime, false, false); });
    } catch {}
  }
}
