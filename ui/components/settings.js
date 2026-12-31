// ---------- Settings (Split Fast Paths: zero layout reflow & scoped CSS vars when dragging sliders!) ----------
function applySettings(persist = true, scope = "all", changedKey = "") {
  if (persist) saveSettings();
  const stageStyle = el.lyricsStage?.style || document.documentElement.style;

  if (scope === "visual") {
    if (!changedKey || changedKey === "glowIntensity") {
      updateLyricGlowVars();
      el.valGlowIntensity.textContent = `${Math.round(settings.glowIntensity * 100)}%`;
      if (el.qlpGlowIntensity) { el.qlpGlowIntensity.value = settings.glowIntensity; syncRangeFill(el.qlpGlowIntensity); }
      if (el.optGlowIntensity) { el.optGlowIntensity.value = settings.glowIntensity; syncRangeFill(el.optGlowIntensity); }
    }
    if (!changedKey || changedKey === "blurStrength") {
      el.valBlurStrength.textContent = `${Math.round(settings.blurStrength * 100)}%`;
      if (el.optBlurStrength) { el.optBlurStrength.value = settings.blurStrength; syncRangeFill(el.optBlurStrength); }
    }
    if (!changedKey || changedKey === "arcCurve") {
      el.valArcCurve.textContent = Number(settings.arcCurve).toFixed(2);
      if (el.optArcCurve) { el.optArcCurve.value = settings.arcCurve; syncRangeFill(el.optArcCurve); }
    }
    if (!changedKey || changedKey === "bgBrightness") {
      state.cachedBgTintKey = "";
      el.valBgBrightness.textContent = `${Math.round(settings.bgBrightness * 100)}%`;
      if (el.optBgBrightness) { el.optBgBrightness.value = settings.bgBrightness; syncRangeFill(el.optBgBrightness); }
      renderBackground(performance.now(), true);
    }
    if (!changedKey || changedKey === "blurStrength" || changedKey === "arcCurve") {
      state.lastWheelKey = "";
      if (state.immersiveOpen && state.playerSubView === "lyrics") updateWheelPositions(true);
    }
    wakeLoop();
    return;
  }

  if (scope === "layout") {
    if (!changedKey || changedKey === "fontSize") {
      stageStyle.setProperty("--lyric-font-size", `${settings.fontSize}px`);
      el.optFontSize.value = settings.fontSize; el.valFontSize.textContent = `${settings.fontSize}px`;
      syncRangeFill(el.optFontSize);
      if (el.qlpFontSize) { el.qlpFontSize.value = settings.fontSize; el.qlpValFontSize.textContent = `${settings.fontSize}px`; syncRangeFill(el.qlpFontSize); }
    }
    if (!changedKey || changedKey === "letterSpacing") {
      stageStyle.setProperty("--lyric-letter-spacing", `${settings.letterSpacing}em`);
      el.optLetterSpacing.value = settings.letterSpacing; el.valLetterSpacing.textContent = `${settings.letterSpacing}em`;
      syncRangeFill(el.optLetterSpacing);
      if (el.qlpLetterSpacing) { el.qlpLetterSpacing.value = settings.letterSpacing; el.qlpValLetterSpacing.textContent = `${settings.letterSpacing}em`; syncRangeFill(el.qlpLetterSpacing); }
    }
    if (!changedKey || changedKey === "transSize") {
      stageStyle.setProperty("--lyric-trans-size", `${settings.transSize}px`);
      el.optTransSize.value = settings.transSize; el.valTransSize.textContent = `${settings.transSize}px`;
      syncRangeFill(el.optTransSize);
    }
    if (!changedKey || changedKey === "lineSpacing") {
      el.optLineSpacing.value = settings.lineSpacing; el.valLineSpacing.textContent = `${Math.round(settings.lineSpacing * 100)}%`;
      syncRangeFill(el.optLineSpacing);
      if (el.qlpLineSpacing) { el.qlpLineSpacing.value = settings.lineSpacing; el.qlpValLineSpacing.textContent = `${Math.round(settings.lineSpacing * 100)}%`; syncRangeFill(el.qlpLineSpacing); }
    }
    state.lyricMetricsDirty = true;
    state.lastWheelKey = "";
    if (!state.settingsMeasureRaf) {
      state.settingsMeasureRaf = requestAnimationFrame(() => {
        state.settingsMeasureRaf = 0;
        measureLyricCenters();
        updateWheelPositions(true);
        wakeLoop();
      });
    }
    return;
  }

  document.documentElement.setAttribute("data-theme", settings.theme);
  syncPlayLens();
  el.themeCards.forEach((c) => c.classList.toggle("active", c.dataset.theme === settings.theme));
  stageStyle.setProperty("--lyric-font-size", `${settings.fontSize}px`);
  stageStyle.setProperty("--lyric-letter-spacing", `${settings.letterSpacing}em`);
  stageStyle.setProperty("--lyric-font-weight", settings.fontWeight);
  stageStyle.setProperty("--lyric-trans-size", `${settings.transSize}px`);
  state.cachedBgTintKey = "";
  updateLyricGlowVars();

  const layout = getLyricLayout();
  settings.lyricLayout = layout;
  settings.motionMode = layout === "arc" ? "circular" : "flat";
  settings.lyricAlign = layout === "center" ? "center" : "left";

  el.lyricsStage.classList.toggle("layout-left", layout === "left");
  el.lyricsStage.classList.toggle("align-center", layout === "center");
  el.lyricsStage.classList.toggle("hide-trans", !settings.showTrans);
  el.lyricsStage.classList.toggle("flat-mode", layout !== "arc");
  el.lyricsStage.classList.toggle("no-glow", !settings.glowEnabled);
  syncWholeLineModeClass();
  el.lyricsStage.classList.toggle("hide-hover-time", !settings.showHoverTime);
  const showOrbit = layout === "arc" && settings.showOrbit;
  el.orbitRing.classList.toggle("hidden", !showOrbit);
  el.orbitIndicator.classList.toggle("hidden", !showOrbit);
  el.modeLabel.textContent = { arc: "圆弧轮盘", left: "左对齐", center: "居中对齐" }[layout] || "圆弧轮盘";
  el.modeToggleBtn.classList.add("active");
  el.transToggleBtn.classList.toggle("active", settings.showTrans);
  el.artworkWrap.classList.toggle("vinyl-mode", settings.coverStyle === "vinyl");
  el.vinylToggleBtn.classList.toggle("active", settings.coverStyle === "vinyl");
  if (settings.coverStyle === "vinyl" && state.immersiveOpen) syncCoverCanvases();
  audio.setPlaybackRate(Number(settings.playbackRate) || 1);
  el.speedTag.textContent = `${Number(settings.playbackRate).toFixed(settings.playbackRate === "1" ? 1 : 2).replace(/0$/, "")}x`;

  el.optShowViz.checked = settings.showViz;
  el.optFontSize.value = settings.fontSize; el.valFontSize.textContent = `${settings.fontSize}px`;
  el.optLetterSpacing.value = settings.letterSpacing; el.valLetterSpacing.textContent = `${settings.letterSpacing}em`;
  el.optTransSize.value = settings.transSize; el.valTransSize.textContent = `${settings.transSize}px`;
  el.optShowTrans.checked = settings.showTrans;
  el.optGlowEnabled.checked = settings.glowEnabled;
  el.optGlowIntensity.value = settings.glowIntensity; el.valGlowIntensity.textContent = `${Math.round(settings.glowIntensity * 100)}%`;
  el.rowGlowIntensity.classList.toggle("disabled", !settings.glowEnabled);
  el.rowGlowColor.classList.toggle("disabled", !settings.glowEnabled);
  el.optBlurEnabled.checked = settings.blurEnabled;
  el.optBlurStrength.value = settings.blurStrength; el.valBlurStrength.textContent = `${Math.round(settings.blurStrength * 100)}%`;
  el.rowBlurStrength.classList.toggle("disabled", !settings.blurEnabled);
  el.optWordHighlight.checked = settings.wordHighlight;
  el.optWordLift.checked = settings.wordLift;
  el.optArcCurve.value = settings.arcCurve; el.valArcCurve.textContent = Number(settings.arcCurve).toFixed(2);
  el.rowArcCurve.classList.toggle("disabled", layout !== "arc");
  el.rowShowOrbit?.classList.toggle("disabled", layout !== "arc");
  el.optLineSpacing.value = settings.lineSpacing; el.valLineSpacing.textContent = `${Math.round(settings.lineSpacing * 100)}%`;
  el.optShowOrbit.checked = settings.showOrbit;
  el.optShowHoverTime.checked = settings.showHoverTime;
  el.optBgAnimated.checked = settings.bgAnimated;
  el.optBgBrightness.value = settings.bgBrightness; el.valBgBrightness.textContent = `${Math.round(settings.bgBrightness * 100)}%`;

  // Sync collapsible quick lyric panel
  if (el.qlpFontSize) { el.qlpFontSize.value = settings.fontSize; el.qlpValFontSize.textContent = `${settings.fontSize}px`; }
  if (el.qlpLetterSpacing) { el.qlpLetterSpacing.value = settings.letterSpacing; el.qlpValLetterSpacing.textContent = `${settings.letterSpacing}em`; }
  if (el.qlpLineSpacing) { el.qlpLineSpacing.value = settings.lineSpacing; el.qlpValLineSpacing.textContent = `${Math.round(settings.lineSpacing * 100)}%`; }
  if (el.qlpGlowIntensity) el.qlpGlowIntensity.value = settings.glowIntensity;
  if (el.qlpGlowExtra) el.qlpGlowExtra.classList.toggle("disabled", !settings.glowEnabled);
  el.qlpToggleBtns.forEach((b) => {
    const k = b.dataset.qlpToggle;
    b.classList.toggle("active", !!settings[k]);
    if (k === "showOrbit") b.classList.toggle("disabled", layout !== "arc");
  });
  el.qlpPresetBtns.forEach((b) => b.classList.toggle("active", b.dataset.qlpPreset === settings.lyricStyle));
  el.presetBtns.forEach((b) => b.classList.toggle("active", b.dataset.preset === settings.lyricStyle));
  syncAllRangeFills();

  if (!settings.wordLift || !settings.wordHighlight) {
    for (let li = 0; li < wordNodesByLine.length; li++) {
      const wn = wordNodesByLine[li];
      if (!wn) continue;
      for (let wi = 0; wi < wn.length; wi++) {
        if (wn[wi].style.transform) wn[wi].style.transform = "";
      }
    }
  }

  el.miniSegs.forEach((seg) => {
    const key = seg.dataset.setting;
    seg.querySelectorAll("button").forEach((b) => b.classList.toggle("active", b.dataset.val === String(settings[key])));
    window.uiFx?.syncSegThumb(seg, false);
  });
  state.lyricMetricsDirty = true;
  state.lastLyricRenderKey = "";
  state.lastWheelKey = "";
  state.lastActiveWordsLine = -1;
  state.lastActiveWordsTime = -1;
  syncBgPausedClass();
  renderBackground(performance.now(), true);
  updateLyricsLayout(true);
  wakeLoop();
}

function reloadCustomSkin() {
  el.customSkinLink.href = `/api/skin/custom.css?t=${Date.now()}`;
  showToast("已重新加载 custom.css");
}

function toggleQuickPanel(force) {
  state.quickPanelOpen = typeof force === "boolean" ? force : !state.quickPanelOpen;
  if (state.quickPanelOpen && state.settingsOpen) toggleSettings(false);
  el.quickLyricDock?.classList.toggle("open", state.quickPanelOpen);
  el.quickLyricPanel?.setAttribute("aria-hidden", String(!state.quickPanelOpen));
  el.quickLyricToggleBtn?.setAttribute("aria-expanded", String(state.quickPanelOpen));
  if (state.quickPanelOpen) {
    requestAnimationFrame(() => window.uiFx?.syncAllSegThumbs(el.quickLyricPanel, true));
  }
}

function toggleSettings(force) {
  state.settingsOpen = typeof force === "boolean" ? force : !state.settingsOpen;
  if (state.settingsOpen && state.quickPanelOpen) toggleQuickPanel(false);
  el.settingsDrawer.classList.toggle("open", state.settingsOpen);
  el.settingsDrawer.setAttribute("aria-hidden", String(!state.settingsOpen));
  el.immersiveOverlay.classList.toggle("settings-open", state.settingsOpen);
  el.immSettingsBtn.classList.toggle("active", state.settingsOpen);
  el.settingsBtn.classList.toggle("active", state.settingsOpen);
  const syncAfterLayout = () => {
    refreshTrackMetrics();
    state.lyricMetricsDirty = true;
    measureLyricCenters();
    updateProgressUI(state.duration, true);
    updateWheelPositions(true);
    wakeLoop();
  };
  requestAnimationFrame(syncAfterLayout);
  // Only re-measure after grid transition when viewport actually shifts .window-body (>1080px)
  clearTimeout(state.settingsLayoutTimer);
  if (window.innerWidth > 1080) {
    state.settingsLayoutTimer = setTimeout(syncAfterLayout, 310);
  }
  if (state.settingsOpen) {
    refreshClientConfig();
    requestAnimationFrame(() => window.uiFx?.syncAllSegThumbs(el.settingsDrawer, true));
  }
}

function renderCacheStats(stats) {
  if (!stats) return;
  const total = stats.totalBytes || 0;
  const audioB = stats.audioBytes || 0;
  const imgB = stats.imageBytes || 0;
  const metaB = stats.metaBytes || 0;
  const maxB = (stats.maxMB || 0) > 0 ? stats.maxMB * 1048576 : 0;
  const denom = maxB > 0 ? Math.max(maxB, total) : Math.max(total, 1);
  if (el.cacheTotalText) el.cacheTotalText.textContent = formatBytes(total);
  if (el.cacheLimitText) {
    el.cacheLimitText.textContent = maxB > 0
      ? `上限 ${stats.maxMB >= 1024 ? `${(stats.maxMB / 1024).toFixed(stats.maxMB % 1024 === 0 ? 0 : 1)} GB` : `${stats.maxMB} MB`}`
      : "无限制";
  }
  if (el.cacheAudioText) { el.cacheAudioText.textContent = formatBytes(audioB); el.cacheAudioText.title = `${stats.audioCount || 0} 个音频文件`; }
  if (el.cacheImageText) { el.cacheImageText.textContent = formatBytes(imgB); el.cacheImageText.title = `${stats.imageCount || 0} 张封面图片`; }
  if (el.cacheMetaText) { el.cacheMetaText.textContent = formatBytes(metaB); el.cacheMetaText.title = `${stats.metaCount || 0} 个数据缓存`; }
  if (el.cbAudio) el.cbAudio.style.width = `${total > 0 ? ((audioB / denom) * 100).toFixed(1) : 0}%`;
  if (el.cbImage) el.cbImage.style.width = `${total > 0 ? ((imgB / denom) * 100).toFixed(1) : 0}%`;
  if (el.cbMeta) el.cbMeta.style.width = `${total > 0 ? ((metaB / denom) * 100).toFixed(1) : 0}%`;
  if (el.cachePathBox && stats.cacheDir) {
    el.cachePathBox.textContent = stats.cacheDir;
    el.cachePathBox.title = stats.cacheDir;
  }
}

function applyClientConfigUI(cfg) {
  if (!cfg) return;
  state.clientConfig = { ...state.clientConfig, ...cfg };
  const pm = state.clientConfig.perfMode || "balanced";
  document.documentElement.setAttribute("data-perf", pm);
  syncPlayLens();
  if (el.perfModeHint) el.perfModeHint.textContent = PERF_HINTS[pm] || PERF_HINTS.balanced;
  el.perfModeSeg?.querySelectorAll("button").forEach((b) => b.classList.toggle("active", b.dataset.val === pm));
  el.cacheMaxSeg?.querySelectorAll("button").forEach((b) => b.classList.toggle("active", b.dataset.val === String(state.clientConfig.cacheMaxMB ?? 1024)));
  el.closeBehaviorSeg?.querySelectorAll("button").forEach((b) => b.classList.toggle("active", b.dataset.val === (state.clientConfig.closeBehavior || "tray")));
  window.uiFx?.syncSegThumb(el.perfModeSeg, false);
  window.uiFx?.syncSegThumb(el.cacheMaxSeg, false);
  window.uiFx?.syncSegThumb(el.closeBehaviorSeg, false);
  if (el.optCacheAudio) el.optCacheAudio.checked = state.clientConfig.cacheAudio !== false;
  if (el.optCacheImages) el.optCacheImages.checked = state.clientConfig.cacheImages !== false;
  if (el.optCacheLyrics) el.optCacheLyrics.checked = state.clientConfig.cacheLyrics !== false;
  if (el.optPreloadNext) el.optPreloadNext.checked = state.clientConfig.preloadNext !== false;
  applySound(false);
  if (el.optRememberPlayback) el.optRememberPlayback.checked = state.clientConfig.rememberPlayback !== false;
  if (el.cachePathBox && state.clientConfig.resolvedCacheDir) {
    el.cachePathBox.textContent = state.clientConfig.resolvedCacheDir;
    el.cachePathBox.title = state.clientConfig.resolvedCacheDir;
  }
  syncBgPausedClass();
  state.lastWheelKey = "";
  if (state.immersiveOpen) updateWheelPositions(true);
}

async function refreshClientConfig(withStats = true) {
  try {
    const res = await apiJson(withStats ? "/api/client/config" : "/api/client/config?stats=0");
    if (res?.ok) {
      applyClientConfigUI(res.config);
      renderCacheStats(res.stats);
    }
  } catch {}
}

async function updateClientConfig(patch, toastMsg = "") {
  try {
    const res = await apiJson("/api/client/config", { method: "POST", body: JSON.stringify(patch) });
    if (res?.ok) {
      applyClientConfigUI(res.config);
      renderCacheStats(res.stats);
      if (toastMsg) showToast(toastMsg);
    } else if (res?.error) {
      showToast(res.error, 2600);
    }
  } catch {
    showToast("保存设置失败");
  }
}

function bindSettings() {
  // Themes & Settings
  const cycleTheme = () => { settings.theme = THEMES[(THEMES.indexOf(settings.theme) + 1) % THEMES.length]; applySettings(); showToast(`主题：${THEME_LABELS[settings.theme]}`); };
  el.themeBtn.addEventListener("click", cycleTheme);
  el.immThemeBtn.addEventListener("click", cycleTheme);
  el.settingsBtn.addEventListener("click", () => toggleSettings());
  el.immSettingsBtn.addEventListener("click", () => toggleSettings());
  el.settingsCloseBtn.addEventListener("click", () => toggleSettings(false));
  el.themeCards.forEach((c) => c.addEventListener("click", () => { settings.theme = c.dataset.theme; applySettings(); }));
  const applyPreset = (name) => {
    if (!PRESETS[name]) return;
    state.activePreset = name;
    Object.assign(settings, PRESETS[name]);
    settings.lyricStyle = name;
    applySettings();
    showToast(`歌词样式：${{ apple: "苹果经典", neon: "霓虹微光", minimal: "极简护眼", ktv: "大字KTV", aurora: "极光流影", gold: "黑金流金", sunset: "落日余晖", cyber: "赛博霓虹", prism: "幻彩棱镜" }[name] || name}`, 1100);
  };
  el.presetBtns.forEach((b) => b.addEventListener("click", () => applyPreset(b.dataset.preset)));
  el.qlpPresetBtns.forEach((b) => b.addEventListener("click", () => applyPreset(b.dataset.qlpPreset)));
  el.qlpToggleBtns.forEach((b) => b.addEventListener("click", () => {
    const k = b.dataset.qlpToggle;
    settings[k] = !settings[k];
    state.activePreset = "";
    applySettings();
    if (k === "wordHighlight" && settings.wordHighlight && !trackHasWordTiming()) {
      showToast("当前歌词无词级时间戳，自动保持整行高亮");
    }
  }));
  el.quickLyricToggleBtn?.addEventListener("click", (e) => { e.stopPropagation(); toggleQuickPanel(); });
  el.quickLyricPanel?.addEventListener("click", (e) => e.stopPropagation());
  el.quickLyricPanel?.addEventListener("pointerdown", (e) => e.stopPropagation());
  el.qlpMoreBtn?.addEventListener("click", () => { toggleQuickPanel(false); toggleSettings(true); });
  document.addEventListener("click", (e) => {
    if (state.quickPanelOpen && !el.quickLyricDock?.contains(e.target)) toggleQuickPanel(false);
  });
  el.editCustomCssBtn.addEventListener("click", async () => { if (window.pywebview?.api?.open_custom_css) await window.pywebview.api.open_custom_css(); else await apiJson("/api/skin/open", { method: "POST" }); showToast("已打开 custom.css"); });
  el.reloadSkinBtn.addEventListener("click", reloadCustomSkin);
  el.resetSettingsBtn.addEventListener("click", () => {
    state.activePreset = "apple";
    const {outputEngine,nativeDevice,webDevice,smooth,normalize,fade,eq,audioLevel,playbackRate} = settings;
    Object.assign(settings, DEFAULT_SETTINGS,{outputEngine,nativeDevice,webDevice,smooth,normalize,fade,eq,audioLevel,playbackRate});
    if (typeof syncLyricScrollMode === "function") syncLyricScrollMode();
    applyHomeLayout(settings.homeLayout);
    applySettings();
    showToast("已恢复默认设置");
  });

  // Categorized settings tabs
  el.drawerTabs.forEach((tab) => tab.addEventListener("click", () => {
    const id = tab.dataset.settingsTab;
    el.drawerTabs.forEach((t) => {
      const on = t === tab;
      t.classList.toggle("active", on);
      t.setAttribute("aria-selected", String(on));
    });
    window.uiFx?.syncSegThumb(tab.parentElement, false);
    el.drawerPanes.forEach((p) => p.classList.toggle("active", p.dataset.settingsPane === id));
    const activePane = el.settingsDrawer.querySelector(`.drawer-pane[data-settings-pane="${id}"]`);
    requestAnimationFrame(() => window.uiFx?.syncAllSegThumbs(activePane, true));
    el.settingsDrawer.querySelector(".drawer-scroll").scrollTop = 0;
    if (id === "sound") void refreshOutputs();
    if (id === "client") refreshClientConfig();
  }));

  // Client & Local Cache Controls
  el.perfModeSeg?.querySelectorAll("button").forEach((b) => b.addEventListener("click", () => {
    updateClientConfig({ perfMode: b.dataset.val }, `性能模式：${b.textContent}`);
  }));
  el.cacheMaxSeg?.querySelectorAll("button").forEach((b) => b.addEventListener("click", () => {
    updateClientConfig({ cacheMaxMB: Number(b.dataset.val) }, `缓存上限已设为 ${b.textContent}`);
  }));
  el.closeBehaviorSeg?.querySelectorAll("button").forEach((b) => b.addEventListener("click", () => {
    updateClientConfig({ closeBehavior: b.dataset.val }, `关闭窗口时：${b.textContent}`);
  }));
  el.optCacheAudio?.addEventListener("change", () => updateClientConfig({ cacheAudio: el.optCacheAudio.checked }));
  el.optCacheImages?.addEventListener("change", () => updateClientConfig({ cacheImages: el.optCacheImages.checked }));
  el.optCacheLyrics?.addEventListener("change", () => updateClientConfig({ cacheLyrics: el.optCacheLyrics.checked }));
  el.optPreloadNext?.addEventListener("change", async () => { await updateClientConfig({ preloadNext: el.optPreloadNext.checked }); scheduleNext(); });
  el.optRememberPlayback?.addEventListener("change", async () => {
    await updateClientConfig({ rememberPlayback: el.optRememberPlayback.checked });
    if (state.clientConfig.rememberPlayback) savePlaybackSnapshot();
    else {
      localStorage.removeItem(PLAYBACK_KEY);
      await queueStorage("auto", null).catch(() => {});
    }
  });
  el.pickCacheDirBtn?.addEventListener("click", async () => {
    let chosen = "";
    if (window.pywebview?.api?.pick_cache_dir) {
      chosen = await window.pywebview.api.pick_cache_dir(state.clientConfig.resolvedCacheDir || "");
    } else {
      chosen = window.prompt("输入本地缓存目录路径：", state.clientConfig.resolvedCacheDir || "") || "";
    }
    if (chosen && chosen.trim()) {
      await updateClientConfig({ cacheDir: chosen.trim(), migrateCache: true }, "缓存目录已更新并迁移现有文件");
    }
  });
  el.resetCacheDirBtn?.addEventListener("click", () => updateClientConfig({ resetCacheDir: true, migrateCache: true }, "已恢复默认缓存目录"));
  const openFolder = async (kind) => {
    if (window.pywebview?.api?.open_folder) await window.pywebview.api.open_folder(kind);
    else await apiJson("/api/cache/open", { method: "POST", body: JSON.stringify({ kind }) });
  };
  el.openCacheDirBtn?.addEventListener("click", () => openFolder("cache"));
  el.openDataDirBtn?.addEventListener("click", () => openFolder("data"));
  el.openRootDirBtn?.addEventListener("click", () => openFolder("root"));
  const clearCacheCat = async (category, label) => {
    try {
      const res = await apiJson("/api/cache/clear", { method: "POST", body: JSON.stringify({ category }) });
      if (res?.ok) {
        renderCacheStats(res.stats);
        showToast(`已清理${label}（${res.removed || 0} 个文件）`);
      }
    } catch {
      showToast("清理缓存失败");
    }
  };
  el.clearAudioCacheBtn?.addEventListener("click", () => clearCacheCat("audio", "音频缓存"));
  el.clearImgCacheBtn?.addEventListener("click", () => clearCacheCat("images", "封面缓存"));
  el.clearAllCacheBtn?.addEventListener("click", () => clearCacheCat("all", "全部缓存"));
  el.forceExitBtn?.addEventListener("click", () => {
    savePlaybackSnapshot();
    if (window.pywebview?.api?.force_exit) window.pywebview.api.force_exit();
    else window.close();
  });

  const bindRange = (n, k, fl = true, scope = "visual") => n?.addEventListener("input", () => { settings[k] = fl ? parseFloat(n.value) : parseInt(n.value, 10); state.activePreset = ""; applySettings(true, scope, k); });
  const bindCheck = (n, k) => n?.addEventListener("change", () => {
    settings[k] = n.checked;
    state.activePreset = "";
    applySettings();
    if (k === "wordHighlight" && settings.wordHighlight && !trackHasWordTiming()) {
      showToast("当前歌词无词级时间戳，自动保持整行高亮");
    }
  });
  bindRange(el.qlpFontSize, "fontSize", false, "layout");
  bindRange(el.qlpLetterSpacing, "letterSpacing", true, "layout");
  bindRange(el.qlpLineSpacing, "lineSpacing", true, "layout");
  bindRange(el.qlpGlowIntensity, "glowIntensity", true, "visual");
  bindCheck(el.optShowViz, "showViz");
  bindRange(el.optFontSize, "fontSize", false, "layout");
  bindRange(el.optLetterSpacing, "letterSpacing", true, "layout");
  bindRange(el.optTransSize, "transSize", true, "layout");
  bindCheck(el.optShowTrans, "showTrans");
  bindCheck(el.optGlowEnabled, "glowEnabled");
  bindRange(el.optGlowIntensity, "glowIntensity", true, "visual");
  bindCheck(el.optBlurEnabled, "blurEnabled");
  bindRange(el.optBlurStrength, "blurStrength", true, "visual");
  bindCheck(el.optWordHighlight, "wordHighlight");
  bindCheck(el.optWordLift, "wordLift");
  bindRange(el.optArcCurve, "arcCurve", true, "visual");
  bindRange(el.optLineSpacing, "lineSpacing", true, "layout");
  bindCheck(el.optShowOrbit, "showOrbit");
  bindCheck(el.optShowHoverTime, "showHoverTime");
  bindCheck(el.optBgAnimated, "bgAnimated");
  bindRange(el.optBgBrightness, "bgBrightness", true, "visual");
  el.miniSegs.forEach((seg) => seg.querySelectorAll("button").forEach((b) => b.addEventListener("click", () => {
    if (seg.dataset.setting === "audioLevel") return changeQuality(b.dataset.val);
    settings[seg.dataset.setting] = b.dataset.val;
    if (seg.dataset.setting === "lyricLayout") {
      settings.motionMode = b.dataset.val === "arc" ? "circular" : "flat";
      settings.lyricAlign = b.dataset.val === "center" ? "center" : "left";
      state.activePreset = "";
    } else if (seg.dataset.setting === "lyricScrollMode") {
      if (typeof syncLyricScrollMode === "function") syncLyricScrollMode();
      showToast(`歌词滚动：${b.dataset.val === "smooth" ? "经典平滑" : "阶梯弹性"}`, 1100);
    } else if (seg.dataset.setting === "motionMode" || seg.dataset.setting === "lyricAlign" || seg.dataset.setting === "glowColorMode") {
      state.activePreset = "";
    }
    applySettings();
  })));

}
