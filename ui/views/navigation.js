// ---------- Navigation & Immersive Overlay ----------
function switchAppView(view) {
  state.appView = view;
  el.navItems.forEach((b) => b.classList.toggle("active", b.dataset.appView === view));
  el.likedNavBtn.classList.remove("active");
  if (view !== "playlist") {
    state.activePlaylistId = null;
    el.sidebarPlaylists.querySelectorAll(".side-pl-btn").forEach((b) => b.classList.remove("active"));
  }
  el.viewHome.classList.toggle("active", view === "home");
  el.viewDaily.classList.toggle("active", view === "daily");
  el.viewPlaylist.classList.toggle("active", view === "playlist");
  el.viewAllPlaylists.classList.toggle("active", view === "allPlaylists");
  el.viewSearch.classList.toggle("active", view === "search");
  document.getElementById("viewLibrary").classList.toggle("active", ["recent","offline","collection"].includes(view));
  if (view === "recent") showRecent();
  if (view === "offline") showOffline();
  renderPendingLibraryView();
  window.uiFx?.syncNavIndicator(false);
  if (view === "search") {
    requestAnimationFrame(() => window.uiFx?.syncAllSegThumbs(el.viewSearch, true));
  }
}

function openImmersive(subView = "lyrics") {
  clearTimeout(state.immSettleTimer);
  clearTimeout(state.coverReleaseTimer);
  state.immersiveOpen = true;
  syncCoverCanvases();
  el.appShell.classList.add("imm-is-open");
  el.immersiveOverlay.classList.add("open");
  el.immersiveOverlay.setAttribute("aria-hidden", "false");
  switchPlayerSubView(subView);
  state.lastLyricRenderKey = "";
  state.lastWheelKey = "";
  state.lastProgressRatio = -1;
  state.vizWasIdle = false;
  updateProgressUI(state.duration, true);
  state.immSettleTimer = setTimeout(() => {
    if (state.immersiveOpen) el.appShell.classList.add("imm-settled");
  }, 280);
  requestAnimationFrame(() => {
    refreshTrackMetrics();
    updateProgressUI(state.duration, true);
    if (state.immersiveOpen && state.playerSubView === "lyrics") {
      state.lyricMetricsDirty = true;
      updateLyricsLayout(true);
    }
    wakeLoop();
  });
}

function barTranslate(ratio) {
  return `translate3d(${((clamp(ratio, 0, 1) - 1) * 100).toFixed(3)}%, 0, 0)`;
}
function syncVinylLabelCanvas() {
  if (!vinylLabelCtx || !el.vinylLabelCanvas) return;
  vinylLabelCtx.drawImage(el.coverCanvas, 0, 0, el.vinylLabelCanvas.width, el.vinylLabelCanvas.height);
}
function closeImmersive() {
  clearTimeout(state.immSettleTimer);
  clearTimeout(state.coverReleaseTimer);
  if (state.quickPanelOpen) toggleQuickPanel(false);
  state.immersiveOpen = false;
  el.appShell.classList.remove("imm-settled");
  el.appShell.classList.remove("imm-is-open");
  el.immersiveOverlay.classList.remove("open");
  el.immersiveOverlay.setAttribute("aria-hidden", "true");
  el.seekToast.classList.remove("visible");
  clearTimeout(state.toastTimer);
  state.lastMiniProgressRatio = -1;
  updateProgressUI(state.duration, true);
  // Reclaim immersive canvas GPU surfaces once the close fade finishes
  state.coverReleaseTimer = setTimeout(() => {
    if (!state.immersiveOpen) releaseImmersiveCanvases();
  }, 320);
  wakeLoop();
}

function switchPlayerSubView(sub) {
  state.playerSubView = sub;
  if (el.segControl) el.segControl.dataset.active = sub;
  el.immersiveOverlay.classList.toggle("in-lyrics", sub === "lyrics");
  el.lyricsView.classList.toggle("active", sub === "lyrics");
  el.queueView.classList.toggle("active", sub === "queue");
  el.commentsView.classList.toggle("active", sub === "comments");
  const tabs = [
    [el.subViewLyricsBtn, sub === "lyrics"],
    [el.subViewQueueBtn, sub === "queue"],
    [el.subViewCommentsBtn, sub === "comments"],
  ];
  for (let i = 0; i < tabs.length; i++) {
    tabs[i][0].classList.toggle("active", tabs[i][1]);
    tabs[i][0].setAttribute("aria-selected", String(tabs[i][1]));
  }
  if (sub === "queue") {
    renderQueue();
    requestAnimationFrame(() => {
      el.queueList.children[state.trackIndex]?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    });
  }
  if (sub === "comments") {
    if (!state.commentsRequested && currentTrack()?.source === "netease") {
      void loadTrackComments(currentTrack(), state.trackRequests?.signal);
    }
    if (state.commentsDirty) renderComments();
  }
  if (sub !== "lyrics" && state.quickPanelOpen) toggleQuickPanel(false);
  if (sub === "lyrics") {
    if (state.lyricsDirty) buildLyricsDom();
    else {
      state.lyricMetricsDirty = true;
      state.activeLineIndex = findActiveLineIndex(state.currentTime);
      if (!state.isUserScrolling && Math.abs(state.wheelPos - state.activeLineIndex) > 5.5) {
        state.wheelPos = state.activeLineIndex;
        state.wheelVel = 0;
        if (typeof resetLyricSprings === "function") resetLyricSprings(state.activeLineIndex);
      }
      updateLyricsLayout(true);
    }
    wakeLoop();
  }
}
