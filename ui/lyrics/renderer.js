let lyricNodes = [];
let lyricRenderCache = []; // Per-line style cache avoids redundant Chromium style writes
let wordNodesByLine = [];
let lyricTextNodes = [];
let lyricBadgeNodes = [];
let wordStates = []; // Per-word state cache on active line
let hydratedLines = new Set(); // Only active & adjacent lines hold per-word <span> nodes (~30 vs 1200+)
let lyricCenters = []; // Real measured cumulative center Y per line (prevents ANY wrapped-line overlap!)
// ---------- Fixed Circular Arc Lyrics Wheel (O(1)/O(log n) lookup + Split Dirty-Checked Updates) ----------
function findActiveLineIndex(t) {
  t -= lyricOffset / 1000;
  const lines = currentTrack()?.lyrics || [];
  const n = lines.length;
  if (!n) return 0;
  const cur = state.activeLineIndex;
  // O(1) fast path during normal sequential playback
  if (cur >= 0 && cur < n && t >= lines[cur].start - 0.08) {
    if (cur + 1 >= n || t < lines[cur + 1].start - 0.08) return cur;
    if (cur + 2 >= n || t < lines[cur + 2].start - 0.08) return cur + 1;
  }
  // Binary search on seeks/jumps
  let lo = 0, hi = n - 1, ans = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (t >= lines[mid].start - 0.08) { ans = mid; lo = mid + 1; }
    else hi = mid - 1;
  }
  return ans;
}

function measureLyricCenters() {
  state.lyricMetricsDirty = false;
  if (!lyricNodes.length) {
    lyricCenters = [];
    return;
  }
  // Batch ALL offsetHeight reads in one pass (zero forced layout thrash!)
  const extraGap = Math.max(18, Math.round(22 * settings.lineSpacing));
  const heights = new Array(lyricNodes.length);
  for (let i = 0; i < lyricNodes.length; i++) {
    heights[i] = Math.max(36, lyricNodes[i].offsetHeight || 54);
  }
  lyricCenters = new Array(lyricNodes.length);
  let cursor = 0;
  for (let i = 0; i < lyricNodes.length; i++) {
    const h = heights[i];
    if (i === 0) {
      lyricCenters[0] = 0;
      cursor = h * 0.5;
    } else {
      cursor += extraGap + h * 0.5;
      lyricCenters[i] = cursor;
      cursor += h * 0.5;
    }
  }
}

function getCenterAtPos(pos) {
  if (!lyricCenters.length) return 0;
  if (pos <= 0) return lyricCenters[0] + pos * 68;
  const last = lyricCenters.length - 1;
  if (pos >= last) return lyricCenters[last] + (pos - last) * 68;
  const lo = Math.floor(pos);
  const hi = Math.min(last, lo + 1);
  return lerp(lyricCenters[lo], lyricCenters[hi], pos - lo);
}

function ensureLineWords(idx) {
  const lines = currentTrack()?.lyrics || [];
  if (idx < 0 || idx >= lines.length || !lyricTextNodes[idx]) return null;
  if (wordNodesByLine[idx]) return wordNodesByLine[idx];
  const line = lines[idx];
  const textDiv = lyricTextNodes[idx];
  const words = line.words?.length ? line.words : [{ t: line.text, s: line.start, e: line.end }];
  const frag = document.createDocumentFragment();
  const wNodes = new Array(words.length);
  for (let wi = 0; wi < words.length; wi++) {
    const sp = document.createElement("span");
    sp.className = "lyric-word";
    sp.textContent = words[wi].t;
    frag.appendChild(sp);
    wNodes[wi] = sp;
  }
  textDiv.replaceChildren(frag);
  wordNodesByLine[idx] = wNodes;
  hydratedLines.add(idx);
  return wNodes;
}

function dehydrateFarLines(activeIdx) {
  if (hydratedLines.size <= 5) return;
  const lines = currentTrack()?.lyrics || [];
  for (const idx of hydratedLines) {
    if (idx >= activeIdx - 2 && idx <= activeIdx + 1) continue;
    const textDiv = lyricTextNodes[idx];
    const line = lines[idx];
    if (textDiv && line) {
      const words = line.words?.length ? line.words : null;
      textDiv.textContent = words ? words.map((w) => w.t).join("") : (line.text || "");
    }
    wordNodesByLine[idx] = null;
    hydratedLines.delete(idx);
  }
}

function refreshLyricTimeBadges() {
  const lines = currentTrack()?.lyrics || [];
  for (let i = 0; i < lyricBadgeNodes.length && i < lines.length; i++) {
    lyricBadgeNodes[i].textContent = formatTime(Math.max(0, lines[i].start + lyricOffset / 1000));
  }
}

function buildLyricsDom() {
  const lines = currentTrack()?.lyrics || [];
  state.lyricsDirty = !state.immersiveOpen || state.playerSubView !== "lyrics";
  if (el.lyricsWheel.firstChild) el.lyricsWheel.replaceChildren();
  lyricNodes = [];
  lyricRenderCache = [];
  wordNodesByLine = [];
  lyricTextNodes = [];
  lyricBadgeNodes = [];
  wordStates = [];
  hydratedLines.clear();
  lyricCenters = [];
  state.visRangeStart = 0;
  state.visRangeEnd = -1;
  state.lyricMetricsDirty = true;
  state.lastLyricRenderKey = "";
  state.lastWheelKey = "";
  state.lastActiveWordsLine = -1;
  state.lastActiveWordsTime = -1;

  if (state.lyricsDirty) return;
  state.activeLineIndex = findActiveLineIndex(state.currentTime);
  state.wheelPos = state.activeLineIndex + state.userScrollOffset;
  state.wheelVel = 0;
  if (!lines.length) {
    el.lyricsWheel.innerHTML = `<div class="empty-state" style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;">暂无歌词</div>`;
    return;
  }

  // Single DocumentFragment insertion: inactive lines use 1 plain text node instead of 10-20 <span>s!
  const frag = document.createDocumentFragment();
  lines.forEach((line, idx) => {
    const isCredit = !!(line.isCredit || CLIENT_CREDIT_RE.test(line.text || ""));
    const node = document.createElement("div");
    node.className = isCredit ? "lyric-line is-culled is-credit" : "lyric-line is-culled";
    node.dataset.index = String(idx);

    const textDiv = document.createElement("div");
    textDiv.className = "lyric-text";
    const words = line.words?.length ? line.words : null;
    textDiv.textContent = words ? words.map((w) => w.t).join("") : (line.text || "");
    node.appendChild(textDiv);

    if (line.trans) {
      const tr = document.createElement("div");
      tr.className = "lyric-trans";
      tr.textContent = line.trans;
      node.appendChild(tr);
    }

    const badge = document.createElement("span");
    badge.className = "lyric-time-badge";
    badge.textContent = formatTime(Math.max(0,line.start + lyricOffset / 1000));
    node.appendChild(badge);

    frag.appendChild(node);
    lyricNodes.push(node);
    lyricTextNodes.push(textDiv);
    lyricBadgeNodes.push(badge);
    lyricRenderCache.push({ culled: true, tx: "", op: "", fl: "", z: "", act: null, pst: null });
    wordNodesByLine.push(null);
  });
  el.lyricsWheel.appendChild(frag);

  // One single delegated click listener for ALL lyric lines (replaces 100+ listeners/song!)
  if (!delegatedContainers.has(el.lyricsWheel)) {
    delegatedContainers.add(el.lyricsWheel);
    el.lyricsWheel.addEventListener("click", (ev) => {
      if (!state.immersiveOpen || state.playerSubView !== "lyrics" || state.dragMoved) return;
      const lineNode = ev.target.closest(".lyric-line");
      if (!lineNode) return;
      ev.stopPropagation();
      const idx = Number(lineNode.dataset.index);
      const ln = currentTrack()?.lyrics?.[idx];
      if (!ln) return;
      if (performance.now() - state.lastSeekAt < 180) return;
      state.lastSeekAt = performance.now();
      seekTo(ln.start + lyricOffset / 1000, true, true);
    });
  }

  updateLyricsLayout(true);
  wakeLoop();
}

function updateWheelPositions(force = false) {
  const lines = currentTrack()?.lyrics || [];
  if (!lyricNodes.length || !lines.length) return;
  if (state.lyricMetricsDirty || lyricCenters.length !== lyricNodes.length) measureLyricCenters();

  const wKey = `${(state.wheelPos * 1000) | 0}|${state.activeLineIndex}|${state.isUserScrolling ? 1 : 0}`;
  if (!force && wKey === state.lastWheelKey) return;
  state.lastWheelKey = wKey;

  const isCircular = settings.motionMode === "circular";
  const isCentered = settings.lyricAlign === "center";
  const arcK = isCircular ? settings.arcCurve : 0;
  const focalY = getCenterAtPos(state.wheelPos);
  const R = 390;

  // Rotate the dashed orbit ring smoothly in lockstep with wheel scroll!
  if (el.orbitRing) {
    const nextOrbit = `translateY(-50%) rotate(${(-state.wheelPos * 12.5 * settings.lineSpacing).toFixed(1)}deg)`;
    if (el.orbitRing._lastTx !== nextOrbit) {
      el.orbitRing._lastTx = nextOrbit;
      el.orbitRing.style.transform = nextOrbit;
    }
  }

  const activeIdx = state.activeLineIndex;
  const doBlur = state.clientConfig.perfMode !== "ultra" && settings.blurEnabled && settings.blurStrength > 0;
  const nLines = lyricNodes.length;
  // O(visible) sliding window scan instead of scanning all 150-300 nodes every frame!
  const estCenter = clamp(Math.round(state.wheelPos), 0, nLines - 1);
  // Minimum center spacing is 36 + 18 px. Even on a long seek, only
  // the old visible rows and the new +/- 520 px window can change.
  const scanStart = Math.max(0, estCenter - 11);
  const scanEnd = Math.min(nLines - 1, estCenter + 11);
  for (let i = state.visRangeStart; i <= state.visRangeEnd; i++) {
    if (i >= scanStart && i <= scanEnd) continue;
    lyricRenderCache[i].culled = true;
    lyricNodes[i].classList.add("is-culled");
  }
  let nextVisStart = nLines;
  let nextVisEnd = -1;
  for (let i = scanStart; i <= scanEnd; i++) {
    const node = lyricNodes[i];
    const cache = lyricRenderCache[i];
    const rel = i - state.wheelPos;
    const absRel = Math.abs(rel);
    const y = lyricCenters[i] - focalY;

    if (Math.abs(y) > 520) {
      if (cache.culled !== true) {
        cache.culled = true;
        node.classList.add("is-culled");
      }
      continue;
    }
    if (i < nextVisStart) nextVisStart = i;
    if (i > nextVisEnd) nextVisEnd = i;
    if (cache.culled !== false) {
      cache.culled = false;
      node.classList.remove("is-culled");
    }

    // 3D drum wheel motion (arcX + rotateX + rotateZ + controlled z depth so right edge never clips!)
    const angle = isCircular ? clamp(y / R, -1.35, 1.35) : 0;
    const curveFactor = isCentered ? arcK * 0.16 : arcK;
    const arcX = isCircular ? (Math.cos(angle) - 1) * R * curveFactor * 0.85 : 0;
    const z = isCircular ? Math.max(0, 26 - absRel * 10) * Math.max(0.35, arcK) : 0;
    const rotX = isCircular ? -angle * 57.2957795 * 0.42 : 0;
    const rotZ = (isCircular && !isCentered) ? angle * 5.2 * clamp(arcK, 0, 1.35) : 0;
    const scale = i === activeIdx ? 1.05 : clamp(1.04 - absRel * 0.095, 0.66, 1.02);
    const opacityRaw = (i === activeIdx && !state.isUserScrolling)
      ? 1
      : clamp(1 - Math.pow(absRel / 3.9, 1.25), 0, 0.88);
    const opacity = Math.round(opacityRaw * 100) / 100;

    // Quantize blur to 0.5px steps & skip blur on nearly transparent lines (10-30x fewer GPU re-blurs!)
    let blur = 0;
    if (doBlur && opacity >= 0.08) {
      const baseBlur = state.isUserScrolling
        ? clamp(Math.max(0, absRel - 0.5) * 0.72, 0, 2.8)
        : (i === activeIdx ? 0 : clamp(absRel * 1.08, 0.5, 3.6));
      blur = Math.round(Math.min(3.6, baseBlur * settings.blurStrength) * 2) * 0.5;
    }

    const nextTx = isCircular
      ? `translate3d(${(Math.round(arcX * 2) * 0.5).toFixed(1)}px, ${(Math.round(y * 2) * 0.5).toFixed(1)}px, ${(Math.round(z * 2) * 0.5).toFixed(1)}px) translateY(-50%) rotateX(${rotX.toFixed(1)}deg) rotateZ(${rotZ.toFixed(1)}deg) scale(${scale.toFixed(3)})`
      : `translate3d(0px, ${(Math.round(y * 2) * 0.5).toFixed(1)}px, 0px) translateY(-50%) scale(${scale.toFixed(3)})`;
    if (cache.tx !== nextTx) { cache.tx = nextTx; node.style.transform = nextTx; }

    const nextOp = opacity.toFixed(2);
    if (cache.op !== nextOp) { cache.op = nextOp; node.style.opacity = nextOp; }

    const nextFilter = blur >= 0.5 ? `blur(${blur}px)` : "none";
    if (cache.fl !== nextFilter) { cache.fl = nextFilter; node.style.filter = nextFilter; }

    const nextZ = String(Math.round(100 - absRel * 10));
    if (cache.z !== nextZ) { cache.z = nextZ; node.style.zIndex = nextZ; }

    const isActive = i === activeIdx;
    const isPast = i < activeIdx;
    if (cache.act !== isActive) { cache.act = isActive; node.classList.toggle("is-active", isActive); }
    if (cache.pst !== isPast) { cache.pst = isPast; node.classList.toggle("is-past", isPast); }
  }
  state.visRangeStart = nextVisStart;
  state.visRangeEnd = nextVisEnd;
}

function updateActiveLineWords(force = false) {
  const lines = currentTrack()?.lyrics || [];
  const activeIdx = state.activeLineIndex;
  if (!lines.length || activeIdx < 0 || activeIdx >= lines.length) return;
  const nowMs = performance.now();
  if (!force && state.lastActiveWordsLine === activeIdx && lyricTime() >= state.lastActiveWordsTime) {
    if (lyricTime() < state.nextWordTime || nowMs - state.lastWordsDrawMs < 33 ||
        lyricTime() - state.lastActiveWordsTime < 0.012) return;
  }
  state.lastWordsDrawMs = nowMs;
  state.lastActiveWordsTime = lyricTime();

  // Clean up previous active line words ONLY once when changing line!
  if (force || state.lastActiveWordsLine !== activeIdx) {
    const prevIdx = state.lastActiveWordsLine;
    if (prevIdx >= 0 && wordNodesByLine[prevIdx]) {
      const prevNodes = wordNodesByLine[prevIdx];
      const keepLifted = settings.wordLift && settings.wordHighlight && prevIdx < activeIdx;
      for (let wi = 0; wi < prevNodes.length; wi++) {
        const pNode = prevNodes[wi];
        const wasLit = pNode.classList.contains("sung") || pNode.classList.contains("singing");
        pNode.classList.remove("sung", "singing");
        pNode.style.removeProperty("--wp-pos");
        // Keep lifted words floating up when moving forward; reset only on rewind or lift-off
        if (keepLifted && wasLit) pNode.style.transform = "translateY(-2.6px)";
        else pNode.style.transform = "";
      }
    }
    state.lastActiveWordsLine = activeIdx;
    if (settings.wordHighlight) {
      ensureLineWords(activeIdx);
      if (activeIdx + 1 < lines.length) ensureLineWords(activeIdx + 1);
      dehydrateFarLines(activeIdx);
    }
    wordStates = new Array(wordNodesByLine[activeIdx]?.length || 0).fill("");
  }

  const doHighlight = settings.wordHighlight;
  const doLift = settings.wordLift;
  if (!doHighlight) {
    state.nextWordTime = Infinity;
    const wNodes = wordNodesByLine[activeIdx];
    if (wNodes?.length) {
      for (let wi = 0; wi < wNodes.length; wi++) {
        if (wordStates[wi] !== "w") {
          wordStates[wi] = "w";
          wNodes[wi].classList.add("sung");
          wNodes[wi].classList.remove("singing");
          wNodes[wi].style.transform = "";
        }
      }
    }
    return;
  }

  const wNodes = ensureLineWords(activeIdx);
  if (!wNodes?.length) return;
  const line = lines[activeIdx];
  const words = line.words?.length ? line.words : [{ t: line.text, s: line.start, e: line.end }];
  const t = lyricTime();
  state.nextWordTime = Infinity;

  for (let wi = 0; wi < wNodes.length; wi++) {
    const sp = wNodes[wi];
    const w = words[wi];
    if (t >= w.e) {
      const tag = doLift ? "g1" : "g0";
      if (wordStates[wi] !== tag) {
        wordStates[wi] = tag;
        sp.classList.add("sung");
        sp.classList.remove("singing");
        sp.style.removeProperty("--wp-pos");
        // Stay floated up permanently once sung — never drop back down!
        sp.style.transform = doLift ? "translateY(-2.6px)" : "";
      }
    } else if (t >= w.s) {
      state.nextWordTime = t;
      const p = clamp((t - w.s) / Math.max(0.05, w.e - w.s), 0, 1);
      const q = Math.round(p * 100);
      const tag = `s${q}|${doLift ? 1 : 0}`;
      if (wordStates[wi] !== tag) {
        wordStates[wi] = tag;
        if (!sp.classList.contains("singing")) {
          sp.classList.add("singing");
          sp.classList.remove("sung");
        }
        sp.style.setProperty("--wp-pos", `${100 - q}%`);
        // Monotonic ease-out float-up (0 -> -2.6px) quantized to 0.1px steps with zero bounce-down!
        sp.style.transform = doLift ? `translateY(${(-Math.round(26 * (1 - Math.pow(1 - p, 2.4))) * 0.1).toFixed(1)}px)` : "";
      }
    } else {
      state.nextWordTime = Math.min(state.nextWordTime, w.s);
      if (wordStates[wi] === "u") continue;
      wordStates[wi] = "u";
      sp.classList.remove("sung", "singing");
      sp.style.removeProperty("--wp-pos");
      sp.style.transform = "";
    }
  }
}

function updateLyricsLayout(force = false) {
  updateWheelPositions(force);
  updateActiveLineWords(force);
}

function bindLyrics() {
  // Lyrics wheel scroll, grab-anywhere pointer drag & delegated click-to-seek
  const markUserScrolling = () => {
    state.isUserScrolling = true;
    el.syncBackBtn.classList.add("visible");
    clearTimeout(state.userScrollTimer);
    state.userScrollTimer = setTimeout(() => {
      state.userScrollOffset = 0;
      state.isUserScrolling = false;
      el.syncBackBtn.classList.remove("visible");
      wakeLoop();
    }, 3500);
    wakeLoop();
  };
  el.lyricsStage.addEventListener("wheel", (e) => {
    if (!state.immersiveOpen || state.playerSubView !== "lyrics") return;
    e.preventDefault();
    const maxLen = Math.max(1, currentTrack()?.lyrics?.length || 1);
    state.userScrollOffset = clamp(state.userScrollOffset + e.deltaY * 0.0085, -state.activeLineIndex, maxLen - 1 - state.activeLineIndex);
    markUserScrolling();
  }, { passive: false });
  let capturedStagePointer = false;
  el.lyricsStage.addEventListener("pointerdown", (e) => {
    if (!state.immersiveOpen || state.playerSubView !== "lyrics" || e.button !== 0) return;
    if (e.target.closest(".quick-lyric-dock, .sync-back-btn")) return;
    state.isDraggingLyrics = true;
    state.dragMoved = false;
    capturedStagePointer = false;
    state.dragStartY = e.clientY;
    state.dragStartOffset = state.userScrollOffset;
  });
  el.lyricsStage.addEventListener("pointermove", (e) => {
    if (!state.isDraggingLyrics) return;
    const dy = state.dragStartY - e.clientY;
    if (!state.dragMoved) {
      if (Math.abs(dy) < 6) return;
      state.dragMoved = true;
      if (!capturedStagePointer) {
        capturedStagePointer = true;
        try { el.lyricsStage.setPointerCapture(e.pointerId); } catch {}
      }
    }
    const maxLen = Math.max(1, currentTrack()?.lyrics?.length || 1);
    state.userScrollOffset = clamp(state.dragStartOffset + dy / 72, -state.activeLineIndex, maxLen - 1 - state.activeLineIndex);
    markUserScrolling();
  });
  const endLyricsDrag = () => {
    state.isDraggingLyrics = false;
    capturedStagePointer = false;
    if (state.dragMoved) setTimeout(() => { state.dragMoved = false; }, 0);
  };
  el.lyricsStage.addEventListener("pointerup", endLyricsDrag);
  el.lyricsStage.addEventListener("pointercancel", endLyricsDrag);
  el.lyricsStage.addEventListener("lostpointercapture", () => { state.isDraggingLyrics = false; capturedStagePointer = false; });
  el.syncBackBtn.addEventListener("click", () => {
    clearTimeout(state.userScrollTimer);
    state.userScrollOffset = 0;
    state.isUserScrolling = false;
    el.syncBackBtn.classList.remove("visible");
    wakeLoop();
  });

}
