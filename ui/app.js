// Compose the desktop application after all view and engine modules are loaded.
function bindEvents() {
  bindHome();
  bindAccount();
  bindLyrics();
  bindTiming();
  bindImport();
  bindSettings();
  bindDesktop(bindTransport());
  bindPlayback();
  bindSoundSettings();
  window.enhanceGlassSelects?.(document);
  window.uiFx?.bind();
}

async function init() {
  // A webview reload must not leave the previous native stream playing.
  if (window.pywebview?.api?.audio) audio.native.clear();
  document.documentElement.setAttribute("data-perf", "balanced");
  el.immersiveOverlay.classList.add("in-lyrics");
  const tx = barTranslate(state.volume);
  el.volFill.style.transform = tx;
  el.dockVolFill.style.transform = tx;
  changeMode("loop", false);
  syncMuteUI();
  applyHomeLayout(settings.homeLayout);
  applySettings(false);
  bindEvents();
  refreshTrackMetrics();
  drawProceduralCover(currentTrack());
  updateLyricChip();
  buildLyricsDom();
  updateProgressUI(currentTrack().duration, true);
  renderBackground(performance.now(), true);
  wakeLoop();
  // Parallel cold start: load client config, account & SWR disk-cached home simultaneously!
  const config = refreshClientConfig(false);
  void fetchAccount(false).then(() => {
    if (state.account.loggedIn) return loadSidebarPlaylists();
  });
  void loadHome();
  await config;
  if (state.clientConfig.rememberPlayback && !state.playRequestToken) {
    const saved = await queueStorage("auto").catch(() => null);
    if (!state.playRequestToken && !state.isPlaying && !state.currentTime) {
      restoreQueue(saved || readStored(PLAYBACK_KEY, null), true);
    }
  }
}

init();
