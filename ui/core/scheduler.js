function refreshTrackMetrics() {
  if (el.progressTrack) {
    const w = el.progressTrack.clientWidth;
    if (w > 20) state.cachedTrackWidth = w;
  }
  if (el.miniProgressTrack) {
    const dw = el.miniProgressTrack.clientWidth;
    if (dw > 20) state.cachedDockTrackWidth = dw;
  }
}
function wakeLoop() {
  if (document.hidden || state.appHidden) return;
  if (state.loopRunning) return;
  if (state.calmTimer) {
    clearTimeout(state.calmTimer);
    state.calmTimer = 0;
  } else {
    // Restart the clock only after a true pause. A timed wait is playback time.
    state.lastFrameTime = performance.now();
  }
  state.loopRunning = true;
  state.rafId = requestAnimationFrame(tick);
}
function stopAllLoops() {
  if (state.rafId) { cancelAnimationFrame(state.rafId); state.rafId = 0; }
  if (state.calmTimer) { clearTimeout(state.calmTimer); state.calmTimer = 0; }
  state.loopRunning = false;
}
function syncBgPausedClass() {
  const root = document.documentElement;
  root.classList.toggle("bg-paused", !settings.bgAnimated || state.clientConfig.perfMode === "ultra");
  root.classList.toggle("is-app-playing", !!state.isPlaying);
  root.classList.toggle("app-unfocused", !document.hasFocus());
  root.classList.toggle("app-hidden", !!document.hidden || !!state.appHidden);
}
// Wheel motion stays on every display frame. Once settled, use the earliest
// visible change (including the same 80 ms line lead as findActiveLineIndex).
function lyricFrameDelay(now, lines) {
  let delay = state.lastProgDrawMs + 100 - now;
  if (!state.vizHidden) {
    delay = Math.min(delay, state.lastVizDrawMs + (document.hasFocus() ? 40 : 120) - now);
  }
  const next = lines?.[state.activeLineIndex + 1];
  const msPerSec = 1000 / (Number(settings.playbackRate) || 1);
  if (next) delay = Math.min(delay, (next.start - 0.08 - lyricTime()) * msPerSec);
  if (settings.wordHighlight && lines?.length) {
    const word = (state.nextWordTime - lyricTime()) * msPerSec;
    delay = Math.min(delay, Math.max(word, state.lastWordsDrawMs + 33 - now));
  }
  return delay;
}

function tick(now) {
  state.loopRunning = false;
  state.rafId = 0;
  if (document.hidden || state.appHidden) return;

  const dt = Math.min(0.25, Math.max(0.001, (now - state.lastFrameTime) / 1000));
  state.lastFrameTime = now;

  const track = currentTrack();
  const dur = audio.usingLocalFile && isFinite(audio.audioEl.duration) && audio.audioEl.duration > 1 ? audio.audioEl.duration : (track?.duration || 180);
  state.duration = dur;

  const advancing = state.isPlaying && !state.trackLoading;
  if (advancing) {
    if (audio.usingLocalFile) {
      const t = audio.getLocalTime();
      if (t !== null && isFinite(t)) state.currentTime = t;
    } else {
      state.currentTime += dt * (Number(settings.playbackRate) || 1);
      audio.update(state.currentTime, track?.chords);
      if (state.currentTime >= dur) void advanceQueue(true);
    }
    updateProgressUI(dur, false);
  }

  if (!state.paletteConverged) renderBackground(now, false);

  let wheelMoving = false;
  const inLyrics = state.immersiveOpen && state.playerSubView === "lyrics";
  if (inLyrics) {
    state.activeLineIndex = findActiveLineIndex(state.currentTime);
    const targetIdx = state.activeLineIndex + state.userScrollOffset;
    const dist = targetIdx - state.wheelPos;
    if (Math.abs(dist) >= 0.0015 || Math.abs(state.wheelVel) >= 0.0015) {
      wheelMoving = true;
      const stiffness = state.isDraggingLyrics ? 260 : 52;
      const damping = state.isDraggingLyrics ? 28 : 13.2;
      const stepDt = Math.min(0.05, dt);
      state.wheelVel += dist * stiffness * stepDt;
      state.wheelVel *= Math.exp(-damping * stepDt);
      state.wheelPos += state.wheelVel * stepDt;
      if (Math.abs(targetIdx - state.wheelPos) < 0.0015 && Math.abs(state.wheelVel) < 0.0015) {
        state.wheelPos = targetIdx;
        state.wheelVel = 0;
        wheelMoving = false;
      }
    }
    renderVisualizer(now);
    updateWheelPositions(false);
    updateActiveLineWords(false);
  }

  // A track change or pause from inside tick may already have queued a frame.
  if (state.loopRunning) return;
  let delay = Infinity;
  if (advancing) delay = inLyrics ? lyricFrameDelay(now, track?.lyrics) : 250;
  if (!state.paletteConverged) delay = Math.min(delay, state.lastBgDrawMs + 40 - now);
  if (wheelMoving || delay <= 16) {
    state.loopRunning = true;
    state.rafId = requestAnimationFrame(tick);
  } else if (Number.isFinite(delay)) {
    state.calmTimer = setTimeout(wakeLoop, Math.max(0, delay - 8 - (performance.now() - now)));
  }
}
