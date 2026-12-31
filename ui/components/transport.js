function syncMuteUI() {
  const muted = state.muted || state.volume <= 0.001;
  el.muteBtn?.classList.toggle("is-muted", muted);
  el.dockMuteBtn?.classList.toggle("is-muted", muted);
}

function updateMediaSession() {
  if (!("mediaSession" in navigator)) return;
  const t = currentTrack();
  if (!t) return;
  try {
    const art = t.coverUrl ? [{ src: proxyImg(t.coverUrl, "320y320"), sizes: "320x320", type: "image/jpeg" }] : [];
    navigator.mediaSession.metadata = new MediaMetadata({ title: t.title, artist: t.artist, album: t.album || "", artwork: art });
    navigator.mediaSession.playbackState = state.isPlaying ? "playing" : "paused";
  } catch {}
}

function seekTo(sec, toast = true, flash = toast) {
  if (!queue.length) return;
  sampleListening();
  const dur = audio.usingLocalFile && isFinite(audio.audioEl.duration) ? audio.audioEl.duration : (currentTrack().duration || 180);
  const target = clamp(sec, 0, Math.max(1, dur - 0.1));
  state.currentTime = target;
  state.lastFrameTime = performance.now();
  if (audio.usingLocalFile) { audio.seekLocal(target); maybeBufferPrepared(); }
  state.userScrollOffset = 0;
  state.isUserScrolling = false;
  el.syncBackBtn.classList.remove("visible");
  const idx = findActiveLineIndex(target);
  state.activeLineIndex = idx;
  // Let the wheel glide smoothly when close; only jump near target on very long seeks (>5 lines)
  if (Math.abs(idx - state.wheelPos) > 5.5) {
    const startPos = idx + (state.wheelPos < idx ? -2.2 : 2.2);
    if (typeof snapLyricSpringsNear === "function") snapLyricSpringsNear(idx, startPos);
    else { state.wheelPos = startPos; state.wheelVel = 0; }
  }
  // Only flash highlight on discrete lyric-click seeks, NEVER during progress-bar scrubbing!
  if (flash) {
    const lineEl = lyricNodes[idx];
    if (lineEl) {
      lineEl.classList.remove("seek-flash");
      void lineEl.offsetWidth;
      lineEl.classList.add("seek-flash");
    }
  }
  state.lastLyricRenderKey = "";
  state.lastWheelKey = "";
  if (toast) showToast(`已跳转至 ${formatTime(target)}`);
  updateProgressUI(dur, true);
  if (state.immersiveOpen && state.playerSubView === "lyrics") {
    updateWheelPositions(true);
    updateActiveLineWords(true);
  }
  wakeLoop();
}

function updateProgressUI(dur, force = false) {
  const now = performance.now();
  if (!force && now - state.lastProgDrawMs < 100) return;
  state.lastProgDrawMs = now;
  const ratio = dur > 0 ? clamp(state.currentTime / dur, 0, 1) : 0;
  // Pure GPU compositor translate3d inside clipped pill rail (zero scaleX squish/blur!)
  if (state.immersiveOpen) {
    if (force || Math.abs(ratio - state.lastProgressRatio) > 0.0004) {
      state.lastProgressRatio = ratio;
      el.progressFill.style.transform = barTranslate(ratio);
      if (el.progressKnob) el.progressKnob.style.setProperty("--knob-x", `${(ratio * state.cachedTrackWidth - 6).toFixed(1)}px`);
    }
  } else if (force || Math.abs(ratio - state.lastMiniProgressRatio) > 0.0004) {
    state.lastMiniProgressRatio = ratio;
    el.miniProgressFill.style.transform = barTranslate(ratio);
    if (el.dockProgressKnob) el.dockProgressKnob.style.setProperty("--knob-x", `${(ratio * state.cachedDockTrackWidth - 6).toFixed(1)}px`);
  }
  // Only touch textContent when whole second changes (1x/sec instead of 60x/sec!)
  const curSec = Math.floor(Math.max(0, state.currentTime));
  const durSec = Math.floor(Math.max(0, dur));
  if (force || curSec !== state.lastSecCur || durSec !== state.lastSecDur) {
    state.lastSecCur = curSec;
    state.lastSecDur = durSec;
    const curStr = formatTime(curSec);
    if (state.immersiveOpen || force) {
      el.timeCurrent.textContent = curStr;
      el.timeRemain.textContent = `-${formatTime(Math.max(0, durSec - curSec))}`;
    }
    if (!state.immersiveOpen || force) {
      el.miniCurTime.textContent = curStr;
      el.miniDurTime.textContent = formatTime(durSec);
    }
  }
}

function bindTransport() {
  // Dock player
  el.dockOpenPlayerBtn.addEventListener("click", () => openImmersive("lyrics"));
  el.miniLyricsBtn.addEventListener("click", () => openImmersive("lyrics"));
  el.miniCommentsBtn.addEventListener("click", () => openImmersive("comments"));
  el.miniQueueBtn.addEventListener("click", () => openImmersive("queue"));
  el.miniPlayBtn.addEventListener("click", () => setPlaying(!state.isPlaying));
  el.miniPrevBtn.addEventListener("click", prevTrack);
  el.miniNextBtn.addEventListener("click", nextTrack);
  el.miniHeartBtn.addEventListener("click", () => { const t = currentTrack(); if (t?.id) toggleLikeSong(t.id, !t.liked); });

  // Immersive Overlay
  el.immBackBtn.addEventListener("click", closeImmersive);
  el.subViewLyricsBtn.addEventListener("click", () => switchPlayerSubView("lyrics"));
  el.subViewQueueBtn.addEventListener("click", () => switchPlayerSubView("queue"));
  el.subViewCommentsBtn.addEventListener("click", () => switchPlayerSubView("comments"));
  el.playBtn.addEventListener("click", () => setPlaying(!state.isPlaying));
  el.prevBtn.addEventListener("click", prevTrack);
  el.nextBtn.addEventListener("click", nextTrack);
  el.heartBtn.addEventListener("click", () => { const t = currentTrack(); if (t?.id) toggleLikeSong(t.id, !t.liked); });

  const dragSeek = (node, onUpdate, onCommit) => {
    let dragging = false;
    let rect = null;
    const end = (e) => {
      if (!dragging) return;
      dragging = false;
      node.classList.remove("dragging");
      try { if (e && node.hasPointerCapture?.(e.pointerId)) node.releasePointerCapture(e.pointerId); } catch {}
      if (onCommit && e && rect) onCommit(e.clientX, rect);
      rect = null;
    };
    node.addEventListener("pointerdown", (e) => {
      e.stopPropagation();
      dragging = true;
      rect = node.getBoundingClientRect();
      node.classList.add("dragging");
      onUpdate(e.clientX, rect);
      try { node.setPointerCapture(e.pointerId); } catch {}
    });
    node.addEventListener("pointermove", (e) => { if (dragging && rect) onUpdate(e.clientX, rect); });
    node.addEventListener("pointerup", end);
    node.addEventListener("pointercancel", end);
    node.addEventListener("lostpointercapture", () => { dragging = false; rect = null; node.classList.remove("dragging"); });
  };
  let lastDragSeekMs = 0;
  const previewOrSeek = (rect, x, commit = false) => {
    if (!rect || rect.width <= 0) return;
    if (!queue.length) return;
    const dur = audio.usingLocalFile && isFinite(audio.audioEl.duration) ? audio.audioEl.duration : (currentTrack().duration || 180);
    const target = clamp((x - rect.left) / rect.width, 0, 1) * dur;
    state.currentTime = target;
    state.activeLineIndex = findActiveLineIndex(target);
    updateProgressUI(dur, true);
    const now = performance.now();
    if (commit || now - lastDragSeekMs > 70) {
      lastDragSeekMs = now;
      seekTo(target, false, false);
    }
  };
  dragSeek(el.progressTrack, (x, r) => previewOrSeek(r, x, false), (x, r) => previewOrSeek(r, x, true));
  dragSeek(el.miniProgressTrack, (x, r) => previewOrSeek(r, x, false), (x, r) => previewOrSeek(r, x, true));

  const setVol = (v) => {
    state.volume = clamp(v, 0, 1);
    state.muted = false;
    const tx = barTranslate(state.volume);
    el.volFill.style.transform = tx;
    el.dockVolFill.style.transform = tx;
    window.uiFx?.syncVolumeKnobs(state.volume);
    audio.setVolume(state.volume);
    syncMuteUI();
  };
  dragSeek(el.volTrack, (x, r) => { if (r.width > 0) setVol((x - r.left) / r.width); });
  dragSeek(el.dockVolTrack, (x, r) => { if (r.width > 0) setVol((x - r.left) / r.width); });
  const toggleMute = () => {
    state.muted = !state.muted;
    const tx = barTranslate(state.muted ? 0 : state.volume);
    el.volFill.style.transform = tx;
    el.dockVolFill.style.transform = tx;
    window.uiFx?.syncVolumeKnobs(state.muted ? 0 : state.volume);
    audio.setVolume(state.muted ? 0 : state.volume);
    syncMuteUI();
  };
  el.muteBtn.addEventListener("click", toggleMute);
  el.dockMuteBtn.addEventListener("click", toggleMute);

  // Utility chips: cycle 圆弧轮盘 -> 左对齐 -> 居中
  el.modeToggleBtn.addEventListener("click", () => {
    const order = ["arc", "left", "center"];
    const cur = getLyricLayout();
    settings.lyricLayout = order[(order.indexOf(cur) + 1) % order.length];
    settings.motionMode = settings.lyricLayout === "arc" ? "circular" : "flat";
    settings.lyricAlign = settings.lyricLayout === "center" ? "center" : "left";
    state.activePreset = "";
    applySettings();
  });
  el.transToggleBtn.addEventListener("click", () => { settings.showTrans = !settings.showTrans; applySettings(); });
  el.vinylToggleBtn.addEventListener("click", () => { settings.coverStyle = settings.coverStyle === "vinyl" ? "cover" : "vinyl"; applySettings(); });
  el.artworkWrap.addEventListener("click", (e) => { if (!e.target.closest("#qualityBadge")) { settings.coverStyle = settings.coverStyle === "vinyl" ? "cover" : "vinyl"; applySettings(); } });
  el.qualityBadge.addEventListener("click", () => {
    const i = AUDIO_LEVEL_ORDER.indexOf(settings.audioLevel);
    void changeQuality(AUDIO_LEVEL_ORDER[(i + 1) % AUDIO_LEVEL_ORDER.length]);
  });
  el.speedTag.addEventListener("click", () => { const i = SPEEDS.indexOf(Number(settings.playbackRate) || 1); settings.playbackRate = String(SPEEDS[(i + 1) % SPEEDS.length]); applySettings(); });

  return { setVol, toggleMute };
}
