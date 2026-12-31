let lyricNodes = [];
let lyricRenderCache = []; // Per-line style cache avoids redundant Chromium style writes
let wordNodesByLine = [];
let lyricTextNodes = [];
let lyricBadgeNodes = [];
let wordStates = []; // Per-word state cache on active line
let hydratedLines = new Set(); // Only active & adjacent lines hold per-word <span> nodes (~30 vs 1200+)
let lyricCenters = []; // Real measured cumulative center Y per line (prevents ANY wrapped-line overlap!)
let lyricStageHeight = 640;
let lineSprings = []; // Per-line staggered elastic spring & focus states
let springTarget = 0;
let springEpoch = 0;
let springsActive = false;
let lastFocusKey = "";

function getLyricLayout() {
  if (settings.lyricLayout === "arc" || settings.lyricLayout === "left" || settings.lyricLayout === "center") {
    return settings.lyricLayout;
  }
  if (settings.lyricAlign === "center") return "center";
  return settings.motionMode === "flat" ? "left" : "arc";
}

function getLyricScrollMode() {
  return settings.lyricScrollMode === "smooth" ? "smooth" : "spring";
}

function lineHasWordTiming(line) {
  if (!line) return false;
  if (line.isWordTimed === false) return false;
  if (line.isWordTimed === true) return Array.isArray(line.words) && line.words.length > 0;
  return !!state.currentHasYrc && Array.isArray(line.words) && line.words.length > 1;
}

function trackHasWordTiming(lines = currentTrack()?.lyrics) {
  if (!Array.isArray(lines) || !lines.length) return false;
  if (state.currentHasYrc) {
    for (let i = 0; i < lines.length; i++) {
      if (lineHasWordTiming(lines[i])) return true;
    }
    return false;
  }
  for (let i = 0; i < lines.length; i++) {
    if (lines[i]?.isWordTimed === true && Array.isArray(lines[i]?.words) && lines[i].words.length > 0) return true;
  }
  return false;
}

function isWordHighlightActive(line) {
  if (!settings.wordHighlight) return false;
  return line ? lineHasWordTiming(line) : trackHasWordTiming();
}

function syncWholeLineModeClass() {
  if (!el.lyricsStage) return;
  const lines = currentTrack()?.lyrics || [];
  const activeLine = lines[state.activeLineIndex];
  const useWords = activeLine ? isWordHighlightActive(activeLine) : isWordHighlightActive();
  el.lyricsStage.classList.toggle("whole-line-mode", !useWords);
}

function resetLyricSprings(pos = state.wheelPos, keepFocus = false) {
  const n = lyricNodes.length;
  const prev = keepFocus ? lineSprings : null;
  const activeIdx = state.activeLineIndex;
  const canFocus = !state.isUserScrolling;
  lineSprings = new Array(n);
  for (let i = 0; i < n; i++) {
    const defaultFocus = (canFocus && i === activeIdx) ? 1 : 0;
    lineSprings[i] = {
      pos,
      vel: 0,
      curTarget: pos,
      pendingTarget: pos,
      pendingAt: 0,
      stiff: 102,
      damp: 15.2,
      focus: (prev && prev[i]) ? prev[i].focus : defaultFocus,
    };
  }
  springTarget = pos;
  springsActive = false;
  lastFocusKey = `${activeIdx}|${state.isUserScrolling ? 1 : 0}`;
  springEpoch++;
}

function syncLyricScrollMode() {
  const n = lyricNodes.length;
  if (!n) return;
  if (lineSprings.length !== n) {
    resetLyricSprings(state.wheelPos, false);
    return;
  }
  const target = state.activeLineIndex + state.userScrollOffset;
  for (let i = 0; i < n; i++) {
    const sp = lineSprings[i];
    sp.pos = state.wheelPos;
    sp.vel = state.wheelVel;
    sp.curTarget = target;
    sp.pendingTarget = target;
    sp.pendingAt = 0;
  }
  springTarget = target;
  springsActive = Math.abs(target - state.wheelPos) >= 0.0012 || Math.abs(state.wheelVel) >= 0.008;
  springEpoch++;
  state.lastWheelKey = "";
}

function snapLyricSpringsNear(targetPos, startPos) {
  state.wheelPos = startPos;
  state.wheelVel = 0;
  for (let i = 0; i < lineSprings.length; i++) {
    const sp = lineSprings[i];
    sp.pos = startPos;
    sp.vel = 0;
    sp.curTarget = startPos;
    sp.pendingTarget = startPos;
    sp.pendingAt = 0;
    if (Math.abs(i - targetPos) > 2) sp.focus = 0;
  }
  springTarget = startPos;
  springsActive = Math.abs(targetPos - startPos) >= 0.0012;
  lastFocusKey = "";
  springEpoch++;
}

function cascadeWaveDelayMs(step, compact, ultra) {
  // Fluid Apple Music / AMLL top-to-bottom wave cadence:
  // tapering ~52ms -> 26ms phase step per line keeps lines visually linked in a continuous ripple
  // with crisp rhythmic phrasing and zero awkward freeze gap behind the active line.
  if (step <= 0) return 0;
  let ms = 0;
  for (let k = 1; k <= step; k++) {
    ms += Math.max(26, 56 - k * 4);
  }
  ms = Math.min(310, ms);
  if (compact) ms *= 0.45;
  if (ultra) ms *= 0.5;
  return ms;
}

function scheduleLyricCascade(newTarget, now, mode) {
  const n = lineSprings.length;
  const prevTarget = springTarget;
  springTarget = newTarget;
  if (!n) return;

  if (mode === "drag" || mode === "wheel") {
    const stiff = mode === "drag" ? 260 : 142;
    const damp = mode === "drag" ? 30.5 : 22.6;
    const lo = Math.max(0, Math.floor(Math.min(state.wheelPos, newTarget)) - 12);
    const hi = Math.min(n - 1, Math.ceil(Math.max(state.wheelPos, newTarget)) + 16);
    for (let i = 0; i < n; i++) {
      const sp = lineSprings[i];
      if (i < lo || i > hi) {
        sp.pos = sp.curTarget = sp.pendingTarget = newTarget;
        sp.vel = 0;
        sp.pendingAt = 0;
        sp.focus = 0;
      } else {
        sp.curTarget = newTarget;
        sp.pendingTarget = newTarget;
        sp.pendingAt = 0;
        sp.stiff = stiff;
        sp.damp = damp;
      }
    }
    springsActive = true;
    return;
  }

  const delta = newTarget - prevTarget;
  const absDelta = Math.abs(delta);
  const compact = absDelta > 1.5;
  const ultra = state.clientConfig.perfMode === "ultra";
  const dir = delta >= 0 ? 1 : -1;
  if (compact && Math.abs(newTarget - state.wheelPos) > 5.5) {
    state.wheelPos = newTarget - dir * 2.3;
    state.wheelVel = 0;
  }
  const lo = Math.max(0, Math.floor(Math.min(prevTarget, state.wheelPos, newTarget)) - 10);
  const hi = Math.min(n - 1, Math.ceil(Math.max(prevTarget, state.wheelPos, newTarget)) + 15);
  const activeLeadMs = ultra ? 12 : (compact ? 12 : 32);

  for (let i = 0; i < n; i++) {
    const sp = lineSprings[i];
    if (i < lo || i > hi) {
      sp.pos = sp.curTarget = sp.pendingTarget = newTarget;
      sp.vel = 0;
      sp.pendingAt = 0;
      sp.focus = 0;
      continue;
    }

    if (compact && Math.abs(newTarget - sp.pos) > 4.5) {
      sp.pos = newTarget - dir * 2.3;
      sp.curTarget = sp.pos;
      sp.vel = 0;
    }

    const rel = i - newTarget;
    let delayMs = 0;
    let stiff = 102;
    let damp = 15.2;

    if (dir > 0) {
      // Scrolling forward (lyrics gliding upward):
      // Departing lines lift immediately to open breathing room -> incoming active line rises into focus
      // with a plush underdamped Apple/AMLL spring -> trailing lines ripple up in one cohesive wave.
      if (rel < 0) {
        delayMs = 0;
        stiff = compact ? 150 : 112;
        damp = compact ? 22.0 : 18.0;
      } else if (rel === 0) {
        delayMs = activeLeadMs;
        stiff = compact ? 148 : 102;
        damp = compact ? 21.0 : 15.2;
      } else {
        delayMs = activeLeadMs + cascadeWaveDelayMs(Math.ceil(rel), compact, ultra);
        stiff = compact ? 136 : 94;
        damp = compact ? 20.2 : 14.4;
      }
    } else {
      // Scrolling backward (lyrics moving down): mirror wave bottom-to-top to prevent collision.
      if (rel > 0) {
        delayMs = 0;
        stiff = compact ? 150 : 112;
        damp = compact ? 22.0 : 18.0;
      } else if (rel === 0) {
        delayMs = activeLeadMs;
        stiff = compact ? 148 : 102;
        damp = compact ? 21.0 : 15.2;
      } else {
        delayMs = activeLeadMs + cascadeWaveDelayMs(Math.ceil(-rel), compact, ultra);
        stiff = compact ? 136 : 94;
        damp = compact ? 20.2 : 14.4;
      }
    }

    // In Ultra battery mode settle slightly tighter; on rapid consecutive lines avoid double-hitching.
    if (ultra) damp *= 1.15;
    if (delayMs > 0 && sp.vel * dir > 0.35) delayMs *= 0.55;

    sp.stiff = stiff;
    sp.damp = damp;

    if (delayMs <= 0) {
      sp.curTarget = newTarget;
      sp.pendingTarget = newTarget;
      sp.pendingAt = 0;
    } else {
      const nextAt = now + delayMs;
      const sameDirWaiting = sp.pendingTarget !== sp.curTarget &&
        (sp.pendingTarget - sp.curTarget) * delta > 0 &&
        sp.pendingAt > now;
      sp.pendingTarget = newTarget;
      // Preserve an earlier pending trigger on rapid consecutive lines so trailing lines stay fluid,
      // while keeping sp.curTarget active so in-flight lines never freeze mid-air.
      sp.pendingAt = sameDirWaiting ? Math.min(sp.pendingAt, nextAt) : nextAt;
    }
  }
  springsActive = true;
}

function stepLyricFocus(lo, hi, stepDt) {
  const activeIdx = state.activeLineIndex;
  const canFocus = !state.isUserScrolling;
  let status = 0; // 0 = unchanged, 1 = changed & settled, 2 = changed & moving
  for (let i = lo; i <= hi; i++) {
    const sp = lineSprings[i];
    const target = (canFocus && i === activeIdx) ? 1 : 0;
    const diff = target - sp.focus;
    if (Math.abs(diff) >= 0.003) {
      const rate = diff > 0 ? 12 : 8.5;
      sp.focus += diff * (1 - Math.exp(-rate * stepDt));
      if (Math.abs(target - sp.focus) < 0.003) {
        sp.focus = target;
        if (status < 1) status = 1;
      } else {
        status = 2;
      }
    } else if (sp.focus !== target) {
      sp.focus = target;
      if (status < 1) status = 1;
    }
  }
  return status;
}

function stepLyricSprings(targetIdx, now, dt) {
  const n = lineSprings.length;
  if (!n) {
    state.wheelPos = targetIdx;
    state.wheelVel = 0;
    return false;
  }

  const scrollMode = getLyricScrollMode();
  const mode = state.isDraggingLyrics ? "drag" : (state.isUserScrolling ? "wheel" : "auto");
  const focusKey = `${state.activeLineIndex}|${state.isUserScrolling ? 1 : 0}`;
  const focusDirty = focusKey !== lastFocusKey;

  // Honor external snap (e.g., unit tests resetting state.wheelPos = targetIdx directly)
  if (!springsActive && state.wheelVel === 0 &&
      Math.abs(state.wheelPos - targetIdx) < 0.0015 &&
      Math.abs(springTarget - targetIdx) >= 0.0015) {
    resetLyricSprings(targetIdx);
    return false;
  }

  const stepDt = Math.min(0.05, Math.max(0.001, dt));
  const substeps = Math.min(8, Math.max(1, Math.ceil(stepDt / 0.008)));
  const subDt = stepDt / substeps;
  const lo = Math.max(0, Math.floor(Math.min(state.wheelPos, targetIdx)) - 12);
  const hi = Math.min(n - 1, Math.ceil(Math.max(state.wheelPos, targetIdx)) + 16);

  if (scrollMode === "smooth") {
    // Classic unified smooth scroll wheel (original pre-cascade physics: all lines glide in unison)
    const dist = targetIdx - state.wheelPos;
    const wheelNeedsStep = Math.abs(dist) >= 0.0012 || Math.abs(state.wheelVel) >= 0.008;
    if (!springsActive && !wheelNeedsStep && !focusDirty) {
      springTarget = targetIdx;
      return false;
    }
    let anyMoving = false;
    let anyChanged = false;
    if (wheelNeedsStep) {
      const stiffness = state.isDraggingLyrics ? 260 : 52;
      const damping = state.isDraggingLyrics ? 28 : 13.2;
      for (let s = 0; s < substeps; s++) {
        state.wheelVel += (targetIdx - state.wheelPos) * stiffness * subDt;
        state.wheelVel *= Math.exp(-damping * subDt);
        state.wheelPos += state.wheelVel * subDt;
      }
      if (Math.abs(targetIdx - state.wheelPos) < 0.0012 && Math.abs(state.wheelVel) < 0.008) {
        state.wheelPos = targetIdx;
        state.wheelVel = 0;
      } else {
        anyMoving = true;
      }
      anyChanged = true;
    }
    const focusStatus = stepLyricFocus(lo, hi, stepDt);
    if (focusStatus >= 1) anyChanged = true;
    if (focusStatus === 2) anyMoving = true;
    lastFocusKey = focusKey;
    springTarget = targetIdx;
    springsActive = anyMoving;
    if (anyChanged) springEpoch++;
    return anyMoving;
  }

  if (Math.abs(targetIdx - springTarget) >= 0.0005) {
    scheduleLyricCascade(targetIdx, now, mode);
  }

  const focalDist = targetIdx - state.wheelPos;
  const focalMoving = Math.abs(focalDist) >= 0.0012 || Math.abs(state.wheelVel) >= 0.008;
  if (!springsActive && !focalMoving && !focusDirty) return false;

  // Step master focal spring (drives orbit ring & visibility scan center smoothly)
  let anyMoving = false;
  let anyChanged = false;
  if (focalMoving) {
    const fStiff = mode === "drag" ? 260 : (mode === "wheel" ? 142 : 102);
    const fDamp = mode === "drag" ? 30.5 : (mode === "wheel" ? 22.6 : 15.6);
    for (let s = 0; s < substeps; s++) {
      const force = (targetIdx - state.wheelPos) * fStiff - state.wheelVel * fDamp;
      state.wheelVel += force * subDt;
      state.wheelPos += state.wheelVel * subDt;
    }
    if (Math.abs(targetIdx - state.wheelPos) < 0.0012 && Math.abs(state.wheelVel) < 0.008) {
      state.wheelPos = targetIdx;
      state.wheelVel = 0;
    } else {
      anyMoving = true;
    }
    anyChanged = true;
  }

  // Step only the active visible window of per-line elastic wave springs (O(visible), ~28 lines max)
  for (let i = lo; i <= hi; i++) {
    const sp = lineSprings[i];
    if (sp.pendingTarget !== sp.curTarget) {
      if (now >= sp.pendingAt) {
        sp.curTarget = sp.pendingTarget;
        sp.pendingAt = 0;
      } else {
        anyMoving = true;
      }
    }
    const dist = sp.curTarget - sp.pos;
    if (Math.abs(dist) >= 0.0012 || Math.abs(sp.vel) >= 0.008) {
      for (let s = 0; s < substeps; s++) {
        const force = (sp.curTarget - sp.pos) * sp.stiff - sp.vel * sp.damp;
        sp.vel += force * subDt;
        sp.pos += sp.vel * subDt;
      }
      if (Math.abs(sp.curTarget - sp.pos) < 0.0012 && Math.abs(sp.vel) < 0.008) {
        sp.pos = sp.curTarget;
        sp.vel = 0;
      } else {
        anyMoving = true;
      }
      anyChanged = true;
    }
  }

  const focusStatus = stepLyricFocus(lo, hi, stepDt);
  if (focusStatus >= 1) anyChanged = true;
  if (focusStatus === 2) anyMoving = true;
  lastFocusKey = focusKey;

  springsActive = anyMoving;
  if (anyChanged) springEpoch++;
  return anyMoving;
}
// ---------- Fixed Circular Arc / Left / Center Lyrics Wheel (O(1)/O(log n) lookup + Split Dirty-Checked Updates) ----------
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
  if (el.lyricsStage) {
    const sh = el.lyricsStage.clientHeight;
    if (sh > 120) lyricStageHeight = sh;
  }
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
  if (!lineHasWordTiming(line)) return null;
  const textDiv = lyricTextNodes[idx];
  const words = line.words;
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
  lineSprings = [];
  springsActive = false;
  state.visRangeStart = 0;
  state.visRangeEnd = -1;
  state.lyricMetricsDirty = true;
  state.lastLyricRenderKey = "";
  state.lastWheelKey = "";
  state.lastActiveWordsLine = -1;
  state.lastActiveWordsTime = -1;

  syncWholeLineModeClass();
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
    badge.textContent = formatTime(Math.max(0, line.start + lyricOffset / 1000));
    node.appendChild(badge);

    frag.appendChild(node);
    lyricNodes.push(node);
    lyricTextNodes.push(textDiv);
    lyricBadgeNodes.push(badge);
    lyricRenderCache.push({ culled: true, tx: "", op: "", fl: "", z: "", act: null, pst: null });
    wordNodesByLine.push(null);
  });
  el.lyricsWheel.appendChild(frag);
  resetLyricSprings(state.wheelPos);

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
  if (lineSprings.length !== lyricNodes.length) resetLyricSprings(state.wheelPos);

  const layout = getLyricLayout();
  const isSpringScroll = getLyricScrollMode() === "spring";
  const wKey = `${(state.wheelPos * 1000) | 0}|${springEpoch}|${state.activeLineIndex}|${state.isUserScrolling ? 1 : 0}|${layout}|${isSpringScroll ? 1 : 0}`;
  if (!force && wKey === state.lastWheelKey) return;
  state.lastWheelKey = wKey;

  const isArc = layout === "arc";
  const isLeft = layout === "left";
  const arcK = isArc ? settings.arcCurve : 0;
  const focalY = isSpringScroll ? 0 : getCenterAtPos(state.wheelPos);
  const R = 390;

  // Rotate the dashed orbit ring smoothly in lockstep with master focal wheel scroll!
  if (el.orbitRing) {
    const nextOrbit = `translateY(-50%) rotate(${(-state.wheelPos * 12.5 * settings.lineSpacing).toFixed(2)}deg)`;
    if (el.orbitRing._lastTx !== nextOrbit) {
      el.orbitRing._lastTx = nextOrbit;
      el.orbitRing.style.transform = nextOrbit;
    }
  }

  const activeIdx = state.activeLineIndex;
  const doBlur = state.clientConfig.perfMode !== "ultra" && settings.blurEnabled && settings.blurStrength > 0;
  const nLines = lyricNodes.length;
  // O(visible) sliding window scan (<= 23 rows max)
  const estCenter = clamp(Math.round(state.wheelPos), 0, nLines - 1);
  const scanStart = Math.max(0, estCenter - (isLeft ? 8 : 11));
  const scanEnd = Math.min(nLines - 1, estCenter + (isLeft ? 14 : 11));
  const topCull = isLeft ? -(lyricStageHeight * 0.46 + 130) : -(lyricStageHeight * 0.58 + 130);
  const botCull = isLeft ? (lyricStageHeight * 0.72 + 150) : (lyricStageHeight * 0.58 + 150);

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
    const sp = lineSprings[i];
    const linePos = (isSpringScroll && sp) ? sp.pos : state.wheelPos;
    const rel = i - linePos;
    const absRel = Math.abs(rel);
    const y = isSpringScroll ? (lyricCenters[i] - getCenterAtPos(linePos)) : (lyricCenters[i] - focalY);

    if (y < topCull || y > botCull) {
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

    // Smooth per-line focus crossfade (zero 1-frame snap on opacity, scale, or blur when switching lines!)
    const highlightT = sp ? sp.focus : ((i === activeIdx && !state.isUserScrolling) ? 1 : 0);

    let scale, opacityRaw, blur = 0, nextTx;
    if (isArc) {
      // 3D drum wheel motion (arcX + rotateX + rotateZ + controlled z depth)
      const angle = clamp(y / R, -1.35, 1.35);
      const arcX = (Math.cos(angle) - 1) * R * arcK * 0.85;
      const z = Math.max(0, 26 - absRel * 10) * Math.max(0.35, arcK);
      const rotX = -angle * 57.2957795 * 0.42;
      const rotZ = angle * 5.2 * clamp(arcK, 0, 1.35);
      const baseScale = clamp(1.02 - absRel * 0.088, 0.66, 1.02);
      scale = lerp(baseScale, 1.05, highlightT);
      const baseOp = state.isUserScrolling
        ? clamp(1 - Math.pow(absRel / 4.2, 1.2), 0, 0.88)
        : clamp(1 - Math.pow(absRel / 3.9, 1.25), 0, 0.84);
      opacityRaw = lerp(baseOp, 1, highlightT);
      if (doBlur && opacityRaw >= 0.08) {
        const distBlur = state.isUserScrolling
          ? clamp(Math.max(0, absRel - 0.5) * 0.72, 0, 2.8)
          : clamp(Math.max(0, absRel - 0.12) * 1.12, 0, 3.6);
        const rawBlur = distBlur * (1 - highlightT);
        blur = Math.round(Math.min(3.6, rawBlur * settings.blurStrength) * 2) * 0.5;
      }
      nextTx = `translate3d(${arcX.toFixed(2)}px, ${y.toFixed(2)}px, ${z.toFixed(1)}px) translateY(-50%) rotateX(${rotX.toFixed(2)}deg) rotateZ(${rotZ.toFixed(2)}deg) scale(${scale.toFixed(4)})`;
    } else if (isLeft) {
      // Classic Apple Music left-aligned cascade: readable scale, generous upcoming depth
      const baseScale = clamp(0.955 - absRel * 0.014, 0.88, 0.955);
      scale = lerp(baseScale, 1.03, highlightT);
      const upcomingOp = clamp(0.64 - Math.pow(absRel / 6.2, 1.15) * 0.46, 0.14, 0.64);
      const pastOp = clamp(0.50 - absRel * 0.13, 0.08, 0.50);
      const baseOp = state.isUserScrolling
        ? clamp(0.92 - absRel * 0.075, 0.24, 0.92)
        : lerp(upcomingOp, pastOp, clamp(-rel, 0, 1));
      opacityRaw = lerp(baseOp, 1, highlightT);
      if (doBlur && opacityRaw >= 0.08) {
        const distBlur = state.isUserScrolling
          ? clamp(Math.max(0, absRel - 0.6) * 0.55, 0, 2.2)
          : clamp(Math.max(0, absRel - 0.12) * 0.76, 0, 2.8);
        const rawBlur = distBlur * (1 - highlightT);
        blur = Math.round(Math.min(2.8, rawBlur * settings.blurStrength) * 2) * 0.5;
      }
      nextTx = `translate3d(0px, ${y.toFixed(2)}px, 0px) translateY(-50%) scale(${scale.toFixed(4)})`;
    } else {
      // Centered vertical cascade
      const baseScale = clamp(0.96 - absRel * 0.034, 0.78, 0.96);
      scale = lerp(baseScale, 1.05, highlightT);
      const baseOp = state.isUserScrolling
        ? clamp(0.92 - absRel * 0.085, 0.2, 0.92)
        : clamp(0.68 - Math.pow(absRel / 5.0, 1.2) * 0.54, 0.1, 0.68);
      opacityRaw = lerp(baseOp, 1, highlightT);
      if (doBlur && opacityRaw >= 0.08) {
        const distBlur = state.isUserScrolling
          ? clamp(Math.max(0, absRel - 0.5) * 0.65, 0, 2.5)
          : clamp(Math.max(0, absRel - 0.12) * 0.96, 0, 3.2);
        const rawBlur = distBlur * (1 - highlightT);
        blur = Math.round(Math.min(3.2, rawBlur * settings.blurStrength) * 2) * 0.5;
      }
      nextTx = `translate3d(0px, ${y.toFixed(2)}px, 0px) translateY(-50%) scale(${scale.toFixed(4)})`;
    }

    const opacity = Math.round(opacityRaw * 100) / 100;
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
  const line = lines[activeIdx];
  const doHighlight = isWordHighlightActive(line);
  const nowMs = performance.now();
  if (!force && state.lastActiveWordsLine === activeIdx && lyricTime() >= state.lastActiveWordsTime) {
    if (!doHighlight) return;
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
      const keepLifted = settings.wordLift && isWordHighlightActive(lines[prevIdx]) && prevIdx < activeIdx;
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
    syncWholeLineModeClass();
    if (doHighlight) {
      ensureLineWords(activeIdx);
      if (activeIdx + 1 < lines.length && isWordHighlightActive(lines[activeIdx + 1])) ensureLineWords(activeIdx + 1);
      dehydrateFarLines(activeIdx);
    }
    wordStates = new Array(wordNodesByLine[activeIdx]?.length || 0).fill("");
  }

  const doLift = settings.wordLift && doHighlight;
  if (!doHighlight) {
    state.nextWordTime = Infinity;
    const wNodes = wordNodesByLine[activeIdx];
    if (wNodes?.length) {
      for (let wi = 0; wi < wNodes.length; wi++) {
        if (wordStates[wi] !== "w") {
          wordStates[wi] = "w";
          wNodes[wi].classList.add("sung");
          wNodes[wi].classList.remove("singing");
          wNodes[wi].style.removeProperty("--wp-pos");
          wNodes[wi].style.transform = "";
        }
      }
    }
    return;
  }

  const wNodes = ensureLineWords(activeIdx);
  if (!wNodes?.length) return;
  const words = line.words;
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
