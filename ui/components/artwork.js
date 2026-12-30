// ---------- Cover Art, Dynamic Ambient Backdrop & Palette Extraction ----------
const COVER_CANVAS_SIZE = 512;
const VINYL_CANVAS_SIZE = 280;
const COVER_CACHE_LIMIT = 24;

function ensureCanvasSize(canvas, size) {
  if (!canvas) return false;
  if (canvas.width !== size || canvas.height !== size) {
    canvas.width = size;
    canvas.height = size;
    return true;
  }
  return false;
}

function paintProceduralToCtx(ctx, W, H, track) {
  const pal = track.palette || ["#2c2422", "#5a423a", "#c87a5e", "#201e20"];
  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, pal[0]);
  bg.addColorStop(0.55, pal[1]);
  bg.addColorStop(1, pal[3] || pal[2]);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);
  const scale = W / 640;
  ctx.save();
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = "rgba(255,255,255,0.92)";
  ctx.font = `700 ${Math.max(11, Math.round(44 * scale))}px -apple-system, 'PingFang SC', 'Microsoft YaHei', sans-serif`;
  ctx.fillText((track.title || "").slice(0, 10), W * 0.5, H * 0.37);
  ctx.fillStyle = "rgba(255,255,255,0.72)";
  ctx.font = `500 ${Math.max(8, Math.round(22 * scale))}px -apple-system, 'PingFang SC', sans-serif`;
  ctx.fillText((track.artist || "").slice(0, 18), W * 0.5, H * 0.65);
  ctx.restore();
}

function buildCoverAmbientDataUrl(source, palette) {
  if (!bgSmallCtx || !bgAmbientCtx || !source) return "";
  try {
    const sw = bgSmallCanvas.width, sh = bgSmallCanvas.height;
    bgSmallCtx.imageSmoothingEnabled = true;
    bgSmallCtx.imageSmoothingQuality = "high";
    const srcW = source.naturalWidth || source.width || sw;
    const srcH = source.naturalHeight || source.height || sh;
    if (!srcW || !srcH) return "";
    // Center-crop square sample into 32x32 to strip noisy text/edges cleanly
    const side = Math.min(srcW, srcH);
    const sx = (srcW - side) * 0.5;
    const sy = (srcH - side) * 0.5;
    bgSmallCtx.drawImage(source, sx, sy, side, side, 0, 0, sw, sh);

    const W = bgAmbientCanvas.width, H = bgAmbientCanvas.height;
    const p0 = palette?.[0] || [26, 24, 30];
    const p1 = palette?.[1] || [90, 72, 92];
    const p2 = palette?.[2] || [64, 56, 86];
    bgAmbientCtx.save();
    bgAmbientCtx.globalAlpha = 1;
    bgAmbientCtx.filter = "none";
    bgAmbientCtx.fillStyle = `rgb(${p0[0]},${p0[1]},${p0[2]})`;
    bgAmbientCtx.fillRect(0, 0, W, H);

    // Pass 1: faithful album-cover color composition with soft edge bleed
    try { bgAmbientCtx.filter = "blur(6.5px) saturate(1.58) contrast(1.12)"; } catch {}
    bgAmbientCtx.drawImage(bgSmallCanvas, -14, -14, W + 28, H + 28);

    // Pass 2: subtle diagonal zoomed cover swirl (Apple Music ambient depth)
    bgAmbientCtx.globalAlpha = 0.36;
    try { bgAmbientCtx.filter = "blur(11px) saturate(1.68)"; } catch {}
    bgAmbientCtx.translate(W * 0.5, H * 0.5);
    bgAmbientCtx.rotate(0.36);
    bgAmbientCtx.scale(1.36, 1.36);
    bgAmbientCtx.drawImage(bgSmallCanvas, -W * 0.5, -H * 0.5, W, H);
    bgAmbientCtx.restore();

    // Pass 3: dimensional cover-palette light & shadow wash for luminous frosted glass refraction
    bgAmbientCtx.save();
    bgAmbientCtx.filter = "none";
    const g1 = bgAmbientCtx.createRadialGradient(W * 0.22, H * 0.2, 0, W * 0.22, H * 0.2, W * 0.72);
    g1.addColorStop(0, `rgba(${p1[0]},${p1[1]},${p1[2]},0.30)`);
    g1.addColorStop(1, "rgba(0,0,0,0)");
    bgAmbientCtx.fillStyle = g1;
    bgAmbientCtx.fillRect(0, 0, W, H);

    const g2 = bgAmbientCtx.createRadialGradient(W * 0.8, H * 0.82, 0, W * 0.8, H * 0.82, W * 0.72);
    g2.addColorStop(0, `rgba(${p2[0]},${p2[1]},${p2[2]},0.26)`);
    g2.addColorStop(1, "rgba(0,0,0,0)");
    bgAmbientCtx.fillStyle = g2;
    bgAmbientCtx.fillRect(0, 0, W, H);

    const g3 = bgAmbientCtx.createRadialGradient(W * 0.86, H * 0.14, 0, W * 0.86, H * 0.14, W * 0.65);
    g3.addColorStop(0, `rgba(${p0[0]},${p0[1]},${p0[2]},0.34)`);
    g3.addColorStop(1, "rgba(0,0,0,0)");
    bgAmbientCtx.fillStyle = g3;
    bgAmbientCtx.fillRect(0, 0, W, H);
    bgAmbientCtx.restore();

    return bgAmbientCanvas.toDataURL("image/jpeg", 0.78);
  } catch {
    return "";
  }
}

function applyCoverAmbientLayer(ambientUrl) {
  if (!el.bgLayerA || !el.bgLayerB) return;
  if (!ambientUrl) {
    state.bgCurrentUrl = "";
    el.bgLayerA.classList.remove("is-active");
    el.bgLayerB.classList.remove("is-active");
    el.bgLayerA.style.backgroundImage = "";
    el.bgLayerB.style.backgroundImage = "";
    return;
  }
  if (ambientUrl === state.bgCurrentUrl) return;
  state.bgCurrentUrl = ambientUrl;
  const nextSlot = state.bgActiveSlot === 0 ? 1 : 0;
  const incoming = nextSlot === 0 ? el.bgLayerA : el.bgLayerB;
  const outgoing = nextSlot === 0 ? el.bgLayerB : el.bgLayerA;
  incoming.style.backgroundImage = `url("${ambientUrl}")`;
  incoming.classList.add("is-active");
  outgoing.classList.remove("is-active");
  state.bgActiveSlot = nextSlot;
}

function drawProceduralCover(track) {
  state.coverImage = null;
  state.coverHiResUrl = "";
  state.coverHiResLoaded = false;
  state.coverCanvasDirty = !state.immersiveOpen;
  state.vinylCanvasDirty = true;
  if (state.immersiveOpen) {
    ensureCanvasSize(el.coverCanvas, COVER_CANVAS_SIZE);
    paintProceduralToCtx(coverCtx, COVER_CANVAS_SIZE, COVER_CANVAS_SIZE, track);
    if (settings.coverStyle === "vinyl") {
      ensureCanvasSize(el.vinylLabelCanvas, VINYL_CANVAS_SIZE);
      syncVinylLabelCanvas();
      state.vinylCanvasDirty = false;
    }
  }
  if (thumbCtx) {
    paintProceduralToCtx(thumbCtx, thumbCanvas.width, thumbCanvas.height, track);
    el.miniCover.src = thumbCanvas.toDataURL("image/jpeg", 0.65);
  } else if (state.immersiveOpen) {
    el.miniCover.src = el.coverCanvas.toDataURL("image/jpeg", 0.65);
  }
  const rgbPalette = Array.isArray(track.palette) && track.palette.length >= 4
    ? track.palette.map(hexToRgb)
    : [[32, 28, 30], [72, 54, 48], [136, 86, 68], [34, 30, 44]];
  state.targetPalette = rgbPalette;
  state.coverAvgLum = Math.round(
    (rgbPalette[1][0] * 0.299 + rgbPalette[1][1] * 0.587 + rgbPalette[1][2] * 0.114) * 0.65 +
    (rgbPalette[0][0] * 0.299 + rgbPalette[0][1] * 0.587 + rgbPalette[0][2] * 0.114) * 0.35
  );
  if (track.glowColor) {
    el.artworkGlow.style.background = "";
    document.documentElement.style.setProperty("--accent-glow", track.glowColor);
  }
  const ambSource = thumbCtx ? thumbCanvas : el.coverCanvas;
  applyCoverAmbientLayer(buildCoverAmbientDataUrl(ambSource, rgbPalette));
  updateLyricGlowVars();
  state.paletteConverged = false;
  state.cachedBgTintKey = "";
  renderBackground(performance.now(), true);
}

function drawImageCoverFit(img) {
  ensureCanvasSize(el.coverCanvas, COVER_CANVAS_SIZE);
  const W = el.coverCanvas.width, H = el.coverCanvas.height;
  const s = Math.max(W / img.width, H / img.height);
  const dw = img.width * s, dh = img.height * s;
  coverCtx.drawImage(img, (W - dw) / 2, (H - dh) / 2, dw, dh);
}

function releaseImmersiveCanvases() {
  if (state.immersiveOpen) return;
  if (state.pendingHiResImg) {
    state.pendingHiResImg.onload = null;
    state.pendingHiResImg.onerror = null;
    state.pendingHiResImg = null;
  }
  state.coverImage = null;
  state.coverCanvasDirty = true;
  state.vinylCanvasDirty = true;
  state.coverHiResLoaded = false;
  if (el.coverCanvas && (el.coverCanvas.width > 1 || el.coverCanvas.height > 1)) {
    el.coverCanvas.width = 1;
    el.coverCanvas.height = 1;
  }
  if (el.vinylLabelCanvas && (el.vinylLabelCanvas.width > 1 || el.vinylLabelCanvas.height > 1)) {
    el.vinylLabelCanvas.width = 1;
    el.vinylLabelCanvas.height = 1;
  }
}

function syncCoverCanvases() {
  if (!state.immersiveOpen) return;
  const track = currentTrack();
  if (!track) return;
  if (state.coverCanvasDirty) {
    if (state.coverImage && state.coverImage.naturalWidth > 0) {
      drawImageCoverFit(state.coverImage);
      state.coverCanvasDirty = false;
      state.vinylCanvasDirty = true;
      if (state.coverHiResLoaded || !state.coverHiResUrl) state.coverImage = null;
    } else if (!track.coverUrl) {
      ensureCanvasSize(el.coverCanvas, COVER_CANVAS_SIZE);
      paintProceduralToCtx(coverCtx, COVER_CANVAS_SIZE, COVER_CANVAS_SIZE, track);
      state.coverCanvasDirty = false;
      state.vinylCanvasDirty = true;
    } else if (el.miniCover && el.miniCover.getAttribute("src") === state.coverThumbUrl && el.miniCover.complete && el.miniCover.naturalWidth > 0) {
      // Zero-flash preview from already-decoded dock thumbnail while hi-res loads
      drawImageCoverFit(el.miniCover);
      state.coverCanvasDirty = false;
      state.vinylCanvasDirty = true;
    }
  }
  if (state.coverHiResUrl && !state.coverHiResLoaded && !state.pendingHiResImg) {
    const targetUrl = state.coverHiResUrl;
    const hiImg = new Image();
    hiImg.crossOrigin = "anonymous";
    state.pendingHiResImg = hiImg;
    hiImg.onload = () => {
      if (state.pendingHiResImg === hiImg) state.pendingHiResImg = null;
      if (track !== currentTrack() || !state.immersiveOpen) return;
      drawImageCoverFit(hiImg);
      state.coverHiResLoaded = true;
      state.coverCanvasDirty = false;
      state.coverImage = null;
      if (settings.coverStyle === "vinyl") {
        ensureCanvasSize(el.vinylLabelCanvas, VINYL_CANVAS_SIZE);
        syncVinylLabelCanvas();
        state.vinylCanvasDirty = false;
      } else {
        state.vinylCanvasDirty = true;
      }
    };
    hiImg.onerror = () => {
      if (state.pendingHiResImg === hiImg) state.pendingHiResImg = null;
      state.coverHiResLoaded = true;
    };
    hiImg.src = targetUrl;
  }
  if (state.vinylCanvasDirty && settings.coverStyle === "vinyl" && el.coverCanvas.width > 1) {
    ensureCanvasSize(el.vinylLabelCanvas, VINYL_CANVAS_SIZE);
    syncVinylLabelCanvas();
    state.vinylCanvasDirty = false;
  }
}

function rgbDist(a, b) {
  const dr = a.r - b.r, dg = a.g - b.g, db = a.b - b.b;
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

function extractPalette(img) {
  try {
    paletteCtx.drawImage(img, 0, 0, 18, 18);
    const data = paletteCtx.getImageData(0, 0, 18, 18).data;
    const list = [];
    let lumSum = 0;
    let totalCount = 0;
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const max = Math.max(r, g, b), min = Math.min(r, g, b);
      const sat = max ? (max - min) / max : 0;
      const lum = r * 0.299 + g * 0.587 + b * 0.114;
      lumSum += lum;
      totalCount++;
      if (lum > 18 && lum < 238) {
        const midWeight = 1 - Math.min(1, Math.abs(lum - 132) / 145);
        list.push({ r, g, b, lum, score: sat * 1.65 + midWeight * 0.65 });
      }
    }
    const avgLum = totalCount ? Math.round(lumSum / totalCount) : 90;
    list.sort((a, b) => b.score - a.score);
    const p1 = list[0] || { r: 74, g: 60, b: 64 };
    const p2 = list.find((c) => rgbDist(c, p1) >= 68)
      || list.find((c) => rgbDist(c, p1) >= 36)
      || list[Math.floor(list.length * 0.35)]
      || { r: 132, g: 82, b: 68 };
    const p3 = list.find((c) => rgbDist(c, p1) >= 56 && rgbDist(c, p2) >= 56)
      || list[Math.floor(list.length * 0.7)]
      || { r: 44, g: 40, b: 56 };
    const base = [
      clamp(Math.round((p1.r * 0.55 + p3.r * 0.45) * 0.25), 16, 54),
      clamp(Math.round((p1.g * 0.55 + p3.g * 0.45) * 0.24), 15, 50),
      clamp(Math.round((p1.b * 0.55 + p3.b * 0.45) * 0.27), 18, 58),
    ];
    const palette = [base, [p1.r, p1.g, p1.b], [p2.r, p2.g, p2.b], [p3.r, p3.g, p3.b]];
    const ambientUrl = buildCoverAmbientDataUrl(img, palette);
    return { palette, glow: `rgba(${p1.r},${p1.g},${p1.b},0.58)`, avgLum, ambientUrl };
  } catch {
    return null;
  }
}

function parseRgbStr(str) {
  const m = String(str || "").match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

function syncRangeFill(input) {
  if (!input) return;
  const min = Number(input.min || 0);
  const max = Number(input.max || 100);
  const val = Number(input.value || 0);
  const pct = max > min ? clamp(((val - min) / (max - min)) * 100, 0, 100) : 0;
  input.style.setProperty("--range-pct", `${pct.toFixed(1)}%`);
}

function syncAllRangeFills() {
  const ranges = [
    el.qlpFontSize, el.qlpLetterSpacing, el.qlpLineSpacing, el.qlpGlowIntensity,
    el.optFontSize, el.optLetterSpacing, el.optTransSize, el.optGlowIntensity,
    el.optBlurStrength, el.optArcCurve, el.optLineSpacing, el.optBgBrightness,
  ];
  for (let i = 0; i < ranges.length; i++) syncRangeFill(ranges[i]);
}

let lastGlowVarKey = "";
function updateLyricGlowVars() {
  const root = document.documentElement.style;
  const stageStyle = el.lyricsStage?.style || root;
  const track = currentTrack();
  const styleId = STYLE_THEMES[settings.lyricStyle] ? settings.lyricStyle : "apple";
  const st = STYLE_THEMES[styleId];
  const isLight = settings.theme === "light";
  const isGlass = settings.theme === "glass";

  const coverRgb = parseRgbStr(track?.glowColor) || state.targetPalette[1] || [98, 216, 255];
  const baseRgb = state.targetPalette[0] || [32, 28, 30];
  const key = `${styleId}|${settings.theme}|${settings.glowEnabled ? 1 : 0}|${Number(settings.glowIntensity).toFixed(2)}|${settings.glowColorMode}|${settings.fontWeight}|${coverRgb.join(",")}|${baseRgb.join(",")}`;
  if (key === lastGlowVarKey) return;
  lastGlowVarKey = key;

  document.documentElement.setAttribute("data-lyric-style", styleId);

  // Resolve active accent RGB/gradient from glowColorMode + current lyric style
  let rgbArr = isLight ? st.lightRgb : st.rgb;
  let accentGrad = isLight ? st.lightGrad : st.grad;
  let rimGrad = st.rim;
  let btnFg = isLight ? st.lightBtnFg : st.btnFg;
  let knobOn = isLight ? "#ffffff" : st.knobOn;
  let isOverride = false;

  if (settings.glowColorMode === "red") {
    rgbArr = isLight ? [225, 29, 72] : [255, 59, 92];
    accentGrad = isLight ? "linear-gradient(135deg, #e11d48, #fb7185)" : "linear-gradient(135deg, #ff3b5c, #ff8598)";
    rimGrad = "linear-gradient(90deg, transparent 0%, #ff3b5c 50%, transparent 100%)";
    btnFg = "#ffffff"; knobOn = "#ffffff"; isOverride = true;
  } else if (settings.glowColorMode === "cover" || (settings.glowColorMode === "auto" && st.useCover)) {
    // Boost vividness slightly so cover-tinted panels never look muddy
    const maxC = Math.max(coverRgb[0], coverRgb[1], coverRgb[2], 1);
    const boost = isLight ? 0.78 : Math.min(1.25, 225 / maxC);
    const cr = clamp(Math.round(coverRgb[0] * boost), 0, 255);
    const cg = clamp(Math.round(coverRgb[1] * boost), 0, 255);
    const cb = clamp(Math.round(coverRgb[2] * boost), 0, 255);
    const cr2 = clamp(cr + (isLight ? -18 : 38), 0, 255);
    const cg2 = clamp(cg + (isLight ? 12 : 24), 0, 255);
    const cb2 = clamp(cb + (isLight ? 26 : 44), 0, 255);
    rgbArr = [cr, cg, cb];
    accentGrad = `linear-gradient(135deg, rgb(${cr},${cg},${cb}), rgb(${cr2},${cg2},${cb2}))`;
    rimGrad = `linear-gradient(90deg, transparent 0%, rgba(${cr},${cg},${cb},0.9) 50%, transparent 100%)`;
    const lum = cr * 0.299 + cg * 0.587 + cb * 0.114;
    btnFg = lum > 158 ? "#12151e" : "#ffffff";
    knobOn = lum > 165 ? "#12151e" : "#ffffff";
    isOverride = settings.glowColorMode === "cover";
  } else if (settings.glowColorMode === "white") {
    rgbArr = isLight ? [22, 30, 48] : [255, 255, 255];
    accentGrad = isLight ? "linear-gradient(135deg, #1b2234, #3b4662)" : "linear-gradient(135deg, rgba(255,255,255,0.96), rgba(215,225,244,0.88))";
    rimGrad = isLight ? "linear-gradient(90deg, transparent 0%, rgba(28,36,56,0.45) 50%, transparent 100%)" : "linear-gradient(90deg, transparent 0%, rgba(255,255,255,0.72) 50%, transparent 100%)";
    btnFg = isLight ? "#ffffff" : "#11151e";
    knobOn = isLight ? "#ffffff" : "#161922";
    isOverride = !st.isNeutral;
  }

  const rgb = `${rgbArr[0]}, ${rgbArr[1]}, ${rgbArr[2]}`;
  const rawK = settings.glowEnabled ? clamp(settings.glowIntensity, 0, 2) : 0;
  const k = st.noGlow && !isOverride ? Math.min(rawK, 0.25) : rawK;

  // Lyric glow vars (scoped directly to .lyrics-stage to avoid full-document Style Recalc!)
  const alphaMain = clamp((isLight ? 0.34 : 0.54) * k, 0, 0.92).toFixed(2);
  const alphaSung = clamp((isLight ? 0.14 : 0.22) * k, 0, 0.52).toFixed(2);
  stageStyle.setProperty("--lyric-glow-color", k > 0.01 ? `rgba(${rgb}, ${alphaMain})` : "transparent");
  stageStyle.setProperty("--lyric-glow-blur", k > 0.01 ? `${(13 * k).toFixed(1)}px` : "0px");
  stageStyle.setProperty("--lyric-sung-glow-color", k > 0.01 ? `rgba(${rgb}, ${alphaSung})` : "transparent");
  stageStyle.setProperty("--lyric-sung-glow-blur", k > 0.01 ? `${(7 * k).toFixed(1)}px` : "0px");

  // Compute cohesive translucent panel surface tint from album base + active style accent!
  const mix = isOverride ? 0.16 : st.tintMix;
  const mixC = (b, a, m, floor, ceil) => clamp(Math.round(b * (1 - m) + a * m), floor, ceil);
  if (isLight) {
    const tr = mixC(249, rgbArr[0], Math.min(0.11, mix * 0.45), 220, 255);
    const tg = mixC(250, rgbArr[1], Math.min(0.11, mix * 0.45), 220, 255);
    const tb = mixC(253, rgbArr[2], Math.min(0.11, mix * 0.45), 224, 255);
    root.setProperty("--ui-panel-bg", `linear-gradient(165deg, rgba(${tr},${tg},${tb},0.88) 0%, rgba(${Math.max(216, tr - 8)},${Math.max(220, tg - 8)},${Math.max(228, tb - 6)},0.92) 100%)`);
    root.setProperty("--ui-fab-bg", `rgba(${tr},${tg},${tb},0.82)`);
    root.setProperty("--ui-card-bg", `rgba(${rgb}, 0.065)`);
    root.setProperty("--ui-card-border", `rgba(${rgb}, 0.14)`);
    root.setProperty("--ui-panel-border", `rgba(${rgb}, ${k > 0.2 ? "0.28" : "0.18"})`);
    root.setProperty("--ui-panel-shadow", `0 24px 56px rgba(24,34,58,0.18), 0 0 ${(18 * k).toFixed(0)}px rgba(${rgb}, ${(0.1 * k).toFixed(2)}), inset 0 1px 0 rgba(255,255,255,0.95)`);
    root.setProperty("--ui-chip-active-bg", st.isNeutral && !isOverride ? `rgba(${rgb}, 0.14)` : accentGrad);
    root.setProperty("--ui-chip-active-fg", st.isNeutral && !isOverride ? `rgb(${rgb})` : btnFg);
    root.setProperty("--ui-chip-active-border", `rgba(${rgb}, ${st.isNeutral && !isOverride ? "0.28" : "0.42"})`);
    root.setProperty("--ui-chip-active-shadow", k > 0.05 ? `0 3px 12px rgba(${rgb}, ${(0.24 * clamp(k, 0.3, 1.3)).toFixed(2)})` : "none");
  } else {
    // Keep dark panels rich and readable while absorbing album cover warmth & style mood
    const darkScale = isGlass ? 1.15 : 0.92;
    const br = clamp(Math.round(baseRgb[0] * darkScale), 16, 56);
    const bg = clamp(Math.round(baseRgb[1] * darkScale), 16, 52);
    const bb = clamp(Math.round(baseRgb[2] * darkScale), 18, 60);
    const tr = mixC(br, rgbArr[0], mix * 0.42, 16, 68);
    const tg = mixC(bg, rgbArr[1], mix * 0.42, 16, 64);
    const tb = mixC(bb, rgbArr[2], mix * 0.42, 20, 74);
    const tr2 = Math.max(11, tr - 12), tg2 = Math.max(11, tg - 12), tb2 = Math.max(14, tb - 10);
    const a1 = isGlass ? "0.60" : "0.74";
    const a2 = isGlass ? "0.70" : "0.84";
    root.setProperty("--ui-panel-bg", `linear-gradient(165deg, rgba(${tr},${tg},${tb},${a1}) 0%, rgba(${tr2},${tg2},${tb2},${a2}) 100%)`);
    root.setProperty("--ui-fab-bg", `rgba(${tr},${tg},${tb},${isGlass ? "0.52" : "0.68"})`);
    root.setProperty("--ui-card-bg", st.isNeutral && !isOverride ? "rgba(255,255,255,0.065)" : `rgba(${rgb}, 0.085)`);
    root.setProperty("--ui-card-border", st.isNeutral && !isOverride ? "rgba(255,255,255,0.12)" : `rgba(${rgb}, 0.18)`);
    root.setProperty("--ui-panel-border", `rgba(${rgb}, ${(0.18 + Math.min(0.22, k * 0.12)).toFixed(2)})`);
    root.setProperty("--ui-panel-shadow", `0 26px 64px rgba(0,0,0,0.46), 0 0 ${(26 * k).toFixed(0)}px rgba(${rgb}, ${(0.14 * k).toFixed(2)}), inset 0 1px 0 rgba(255,255,255,0.28), inset 0 -1px 0 rgba(255,255,255,0.05)`);
    // Unified crisp translucent glass active chips (never flat maroon on white Apple mode!)
    const chipBg = st.isNeutral && !isOverride
      ? "rgba(255, 255, 255, 0.2)"
      : `linear-gradient(135deg, rgba(${rgb}, 0.34), rgba(${rgb}, 0.18))`;
    root.setProperty("--ui-chip-active-bg", chipBg);
    root.setProperty("--ui-chip-active-fg", "#ffffff");
    root.setProperty("--ui-chip-active-border", `rgba(${rgb}, ${st.isNeutral && !isOverride ? "0.38" : "0.56"})`);
    root.setProperty("--ui-chip-active-shadow", k > 0.05
      ? `0 2px 12px rgba(${rgb}, ${(0.22 * clamp(k, 0.35, 1.3)).toFixed(2)}), inset 0 1px 0 rgba(255,255,255,0.28)`
      : "inset 0 1px 0 rgba(255,255,255,0.22)");
  }

  // Unified accent tokens for sliders, switches, rim highlight, modal, progress & orbit dot
  root.setProperty("--ui-accent", `rgb(${rgb})`);
  root.setProperty("--ui-accent-rgb", rgb);
  root.setProperty("--ui-accent-grad", accentGrad);
  root.setProperty("--ui-rim-gradient", rimGrad);
  root.setProperty("--ui-rim-opacity", st.noGlow && !isOverride ? "0.35" : clamp(0.45 + k * 0.4, 0.35, 0.98).toFixed(2));
  root.setProperty("--ui-fab-border", `rgba(${rgb}, ${(0.18 + Math.min(0.24, k * 0.12)).toFixed(2)})`);
  root.setProperty("--ui-slider-fill", st.isNeutral && !isOverride ? (isLight ? "linear-gradient(90deg, #1c2233, #1c2233)" : "linear-gradient(90deg, rgba(255,255,255,0.9), rgba(255,255,255,0.9))") : accentGrad);
  root.setProperty("--ui-slider-thumb", st.isNeutral && !isOverride ? (isLight ? "#1c2233" : "#ffffff") : `rgb(${rgb})`);
  root.setProperty("--ui-slider-glow", k > 0.05 ? `0 0 ${(9 * clamp(k, 0.4, 1.5)).toFixed(1)}px rgba(${rgb}, ${(0.48 * clamp(k, 0.3, 1.2)).toFixed(2)})` : "none");
  root.setProperty("--ui-switch-on", st.isNeutral && !isOverride ? (isLight ? "#1c2233" : "rgba(255,255,255,0.88)") : accentGrad);
  root.setProperty("--ui-switch-knob-on", knobOn);
  root.setProperty("--ui-switch-glow", k > 0.05 ? `0 0 ${(10 * clamp(k, 0.4, 1.5)).toFixed(1)}px rgba(${rgb}, ${(0.34 * clamp(k, 0.3, 1.2)).toFixed(2)})` : "none");
  root.setProperty("--ui-btn-primary-bg", accentGrad);
  root.setProperty("--ui-btn-primary-fg", btnFg);
  root.setProperty("--ui-btn-primary-border", `rgba(${rgb}, 0.55)`);
  root.setProperty("--ui-btn-primary-shadow", k > 0.05 ? `0 8px 20px rgba(${rgb}, ${(0.28 * clamp(k, 0.4, 1.3)).toFixed(2)}), inset 0 1px 0 rgba(255,255,255,0.32)` : "0 6px 16px rgba(0,0,0,0.22)");
  root.setProperty("--ui-progress-fill", st.isNeutral && !isOverride ? "var(--track-fill)" : accentGrad);
  root.setProperty("--ui-orbit-dot", st.isNeutral && !isOverride ? "var(--orbit-dot)" : `rgb(${rgb})`);
  root.setProperty("--ui-modal-glow", st.isNeutral && !isOverride ? (track?.glowColor || "var(--accent-glow)") : `rgba(${rgb}, 0.58)`);
  root.setProperty("--ui-panel-font-style", st.italic ? "italic" : "normal");
  root.setProperty("--ui-panel-font-weight", String(clamp(Math.round(Number(settings.fontWeight || 650)), 580, 750)));

  // Harmonize audio visualizer tint with active lyric style
  state.cachedVizColor = st.isNeutral && !isOverride
    ? (isLight ? "rgba(24, 32, 54, 0.56)" : (isGlass ? "rgba(255, 255, 255, 0.84)" : "rgba(255, 255, 255, 0.74)"))
    : `rgba(${rgb}, ${isLight ? "0.72" : "0.86"})`;
  state.vizWasIdle = false;
}

function applyCoverPalette(track, ex) {
  state.targetPalette = ex.palette;
  state.coverAvgLum = typeof ex.avgLum === "number" ? ex.avgLum : 90;
  state.paletteConverged = false;
  state.cachedBgTintKey = "";
  el.artworkGlow.style.background = "";
  document.documentElement.style.setProperty("--accent-glow", ex.glow);
  track.glowColor = ex.glow;
  if (ex.ambientUrl) applyCoverAmbientLayer(ex.ambientUrl);
  updateLyricGlowVars();
  renderBackground(performance.now(), true);
}

function loadCoverArtwork(track) {
  if (state.pendingCoverImg) {
    state.pendingCoverImg.onload = null;
    state.pendingCoverImg.onerror = null;
    state.pendingCoverImg = null;
  }
  if (state.pendingHiResImg) {
    state.pendingHiResImg.onload = null;
    state.pendingHiResImg.onerror = null;
    state.pendingHiResImg = null;
  }
  if (!track.coverUrl) {
    drawProceduralCover(track);
    return;
  }
  // Two-stage low-memory loading:
  // 1) Immediate 160x160 thumb for dock, palette & 112x112 ambient backdrop (16x smaller RAM!)
  // 2) Lazy 640x640 hi-res cover ONLY when immersive overlay is actually open!
  const thumbUrl = proxyImg(track.coverThumb || track.coverUrl, "160y160");
  const hiResUrl = proxyImg(track.coverUrl);
  state.coverImage = null;
  state.coverThumbUrl = thumbUrl;
  state.coverHiResUrl = hiResUrl;
  state.coverHiResLoaded = false;
  state.coverCanvasDirty = true;
  state.vinylCanvasDirty = true;
  el.miniCover.src = thumbUrl;

  const cached = coverPaletteCache.get(track.coverUrl);
  if (cached) {
    // Refresh LRU order & apply immediately with ZERO image decode when immersive is closed
    coverPaletteCache.delete(track.coverUrl);
    coverPaletteCache.set(track.coverUrl, cached);
    applyCoverPalette(track, cached);
    if (state.immersiveOpen) syncCoverCanvases();
    return;
  }

  const img = new Image();
  img.crossOrigin = "anonymous";
  state.pendingCoverImg = img;
  img.onload = () => {
    if (state.pendingCoverImg === img) state.pendingCoverImg = null;
    if (track !== currentTrack()) return; // Race guard on rapid skipping
    const ex = extractPalette(img);
    if (ex) {
      if (coverPaletteCache.size >= COVER_CACHE_LIMIT) {
        coverPaletteCache.delete(coverPaletteCache.keys().next().value);
      }
      coverPaletteCache.set(track.coverUrl, ex);
      applyCoverPalette(track, ex);
    }
    if (state.immersiveOpen) {
      state.coverImage = img;
      state.coverCanvasDirty = true;
      state.vinylCanvasDirty = true;
      syncCoverCanvases();
    }
  };
  img.onerror = () => {
    if (state.pendingCoverImg === img) state.pendingCoverImg = null;
    if (track === currentTrack()) drawProceduralCover(track);
  };
  img.src = thumbUrl;
}

// A capsule's normals point away from its centre line. Sample back towards
// the centre along the curved lip. The flat interior has zero displacement.
function capsuleMap(width, height) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  const pixels = ctx.createImageData(width, height);
  const r = height / 2;
  for (let y = 0; y < height; y++) {
    const dy = r - y - .5;
    for (let x = 0; x < width; x++) {
      const dx = clamp(x + .5, r, width - r) - x - .5;
      const distance = Math.sqrt(dx * dx + dy * dy);
      const lip = clamp((distance / r - .68) / .32, 0, 1);
      const bend = 126 * lip * lip / Math.max(distance, 1);
      const i = (y * width + x) * 4;
      pixels.data[i] = 128 + dx * bend;
      pixels.data[i + 1] = 128 + dy * bend;
      pixels.data[i + 3] = 255;
    }
  }
  ctx.putImageData(pixels, 0, 0);
  return canvas.toDataURL();
}

// Bake only when the size settles. Leave CSS frost in place on low power.
let glassObserver, glassTimer;
function syncPlayLens() {
  const enabled = settings.theme === "glass" && state.clientConfig.perfMode !== "ultra";
  if (!enabled) {
    clearTimeout(glassTimer);
    glassObserver?.disconnect();
    glassObserver = null;
    const button = el.homeRoamBtn?.querySelector(".feature-play");
    const image = document.querySelector("#playLens feImage");
    if (button) button.style.removeProperty("--lens");
    if (image) {
      image.removeAttribute("href");
      delete image.dataset.size;
    }
    return;
  }
  if (glassObserver || !window.ResizeObserver || !CSS.supports("backdrop-filter", "url(#playLens)")) return;
  const button = el.homeRoamBtn.querySelector(".feature-play");
  const image = document.querySelector("#playLens feImage");
  glassObserver = new ResizeObserver(() => {
    clearTimeout(glassTimer);
    glassTimer = setTimeout(() => {
      const w = button.offsetWidth, h = button.offsetHeight;
      const size = `${w}x${h}`;
      if (!h || w < h || image.dataset.size === size) return;
      image.setAttribute("href", capsuleMap(w, h));
      image.dataset.size = size;
      button.style.setProperty("--lens", "url(#playLens)");
    }, 100);
  });
  glassObserver.observe(button);
}

// ---------- Single-Shot Pure-GPU Cover Ambient Palette Updater (0Hz once applied!) ----------
function renderBackground(nowMs, force = false) {
  if (!force && state.paletteConverged) return;
  state.lastBgDrawMs = nowMs;

  // Snap currentPalette directly — visual crossfade is handled on the GPU compositor by .bg-ambient-layer opacity!
  for (let i = 0; i < 4; i++) {
    const cur = state.currentPalette[i];
    const tgt = state.targetPalette[i];
    cur[0] = tgt[0];
    cur[1] = tgt[1];
    cur[2] = tgt[2];
  }
  state.paletteConverged = true;

  const theme = settings.theme;
  const bgBri = clamp(Number(settings.bgBrightness) || 1, 0.5, 1.35);
  const avgLum = clamp(state.coverAvgLum || 90, 0, 255);
  const tintKey = `${theme}|${bgBri.toFixed(2)}|${avgLum}|${state.currentPalette[0].join(",")}|${state.currentPalette[1].join(",")}`;
  if (state.cachedBgTintKey === tintKey && !force) return;

  const bri = theme === "light" ? 1.34 : (theme === "glass" ? bgBri * 1.12 : bgBri);
  const sat = theme === "light" ? 0.92 : (theme === "glass" ? 1.48 : 1.22);
  const tint = (rgb) => {
    const luma = rgb[0] * 0.299 + rgb[1] * 0.587 + rgb[2] * 0.114;
    const r = Math.min(255, Math.max(0, Math.round((luma + (rgb[0] - luma) * sat) * bri)));
    const g = Math.min(255, Math.max(0, Math.round((luma + (rgb[1] - luma) * sat) * bri)));
    const b = Math.min(255, Math.max(0, Math.round((luma + (rgb[2] - luma) * sat) * bri)));
    return `${r},${g},${b}`;
  };
  const c0 = tint(state.currentPalette[0]);
  const c1 = tint(state.currentPalette[1]);
  const c2 = tint(state.currentPalette[2]);
  const c3 = tint(state.currentPalette[3]);

  // Adaptive cover visibility & contrast scrim (keeps white text razor-sharp even on bright white covers!)
  const brightPenalty = avgLum > 132 ? clamp((avgLum - 132) / 118, 0, 1) : 0;
  let coverOpacity, centerScrim, scrimAlpha;
  if (theme === "light") {
    coverOpacity = clamp(0.36 * bgBri, 0.16, 0.56);
    centerScrim = 0;
    scrimAlpha = clamp(0.68 - (bgBri - 1) * 0.18, 0.46, 0.8);
  } else if (theme === "glass") {
    coverOpacity = clamp(0.92 * bgBri - brightPenalty * 0.34, 0.36, 1.0);
    centerScrim = clamp(0.1 - (bgBri - 1) * 0.12 + brightPenalty * 0.48, 0.04, 0.62);
    scrimAlpha = clamp(0.38 - (bgBri - 1) * 0.2 + brightPenalty * 0.38, 0.18, 0.78);
  } else {
    coverOpacity = clamp(0.66 * bgBri - brightPenalty * 0.28, 0.24, 0.86);
    centerScrim = clamp(0.12 - (bgBri - 1) * 0.12 + brightPenalty * 0.42, 0.06, 0.6);
    scrimAlpha = clamp(0.56 - (bgBri - 1) * 0.18 + brightPenalty * 0.28, 0.34, 0.82);
  }

  // Scope background palette tokens to .bg-stage (contain: strict)
  const bgStyle = el.bgStage?.style || document.documentElement.style;
  bgStyle.setProperty("--bg-c0", `rgb(${c0})`);
  bgStyle.setProperty("--bg-c1", `rgba(${c1}, 0.82)`);
  bgStyle.setProperty("--bg-c2", `rgba(${c2}, 0.8)`);
  bgStyle.setProperty("--bg-c3", `rgba(${c3}, 0.78)`);
  bgStyle.setProperty("--bg-c1-soft", `rgba(${c1}, 0.28)`);
  bgStyle.setProperty("--bg-c2-soft", `rgba(${c2}, 0.26)`);
  bgStyle.setProperty("--bg-c3-soft", `rgba(${c3}, 0.24)`);
  bgStyle.setProperty("--bg-cover-opacity", coverOpacity.toFixed(3));
  bgStyle.setProperty("--bg-center-scrim", centerScrim.toFixed(3));
  bgStyle.setProperty("--bg-scrim-alpha", scrimAlpha.toFixed(3));

  // Harmonize frosted glass surfaces (sidebar, dock, dropdowns, rim glow) with the album cover
  const rootStyle = document.documentElement.style;
  const b0 = state.currentPalette[0];
  const p1 = state.currentPalette[1];
  const glassTint = [
    clamp(Math.round(b0[0] * 0.72 + p1[0] * 0.18), 16, 62),
    clamp(Math.round(b0[1] * 0.72 + p1[1] * 0.18), 16, 58),
    clamp(Math.round(b0[2] * 0.72 + p1[2] * 0.18), 18, 66),
  ];
  const maxP = Math.max(p1[0], p1[1], p1[2], 1);
  const glowBoost = Math.min(1.35, 235 / maxP);
  const glassGlow = [
    clamp(Math.round(p1[0] * glowBoost), 90, 255),
    clamp(Math.round(p1[1] * glowBoost), 90, 255),
    clamp(Math.round(p1[2] * glowBoost), 90, 255),
  ];
  rootStyle.setProperty("--cover-tint-rgb", glassTint.join(", "));
  rootStyle.setProperty("--cover-glow-rgb", glassGlow.join(", "));

  state.cachedBgTintKey = tintKey;
  state.cachedBgTint = [c0, c1, c2, c3];
}

function renderVisualizer(nowMs) {
  const hidden = !settings.showViz || state.clientConfig.perfMode === "ultra";
  if (state.vizHidden !== hidden) {
    el.vizCanvas.classList.toggle("hidden", hidden);
    state.vizHidden = hidden;
    state.vizWasIdle = false;
  }
  if (hidden) return;
  if (!state.isPlaying && state.vizWasIdle) return;
  const minInterval = document.hasFocus() ? 40 : 120;
  if (state.isPlaying && nowMs - state.lastVizDrawMs < minInterval) return;
  state.lastVizDrawMs = nowMs;

  const W = el.vizCanvas.width, H = el.vizCanvas.height;
  vizCtx.clearRect(0, 0, W, H);
  const bars = 32;
  const levels = audio.getVisualizerLevels(bars, nowMs);
  const gap = 4;
  const bw = (W - gap * (bars - 1)) / bars;
  vizCtx.fillStyle = state.cachedVizColor;
  vizCtx.beginPath(); // Batch ALL 32 bars into ONE single fill() draw call!
  for (let i = 0; i < bars; i++) {
    const bh = Math.max(3, levels[i] * (H - 4));
    vizCtx.roundRect(i * (bw + gap), (H - bh) * 0.5, bw, bh, 3);
  }
  vizCtx.fill();
  state.vizWasIdle = !state.isPlaying;
}
