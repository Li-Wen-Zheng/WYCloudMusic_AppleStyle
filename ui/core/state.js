const SETTINGS_KEY = "apple-netease-desktop-settings-v2";
const PLAYBACK_KEY = "apple-netease-desktop-playback-v1";
const PERF_HINTS = {
  ultra: "极速省电：关闭全部模糊、阴影与漂移动效，CPU/GPU 占用压至最低。",
  balanced: "均衡流畅：纯 GPU 静态流光 + 低频进度调度，保留全部视觉质感。",
  cinema: "炫彩动效：开启歌词流光动画与满帧背景氛围，视觉效果最华丽。",
};
const THEMES = ["dark", "light", "glass"];
const THEME_LABELS = { dark: "深色流光", light: "浅色陶瓷", glass: "极致毛玻璃" };
const AUDIO_LEVEL_LABELS = { standard: "标准 128k", higher: "较高 192k", exhigh: "极高 320k", lossless: "无损 FLAC", hires: "Hi-Res" };
const AUDIO_LEVEL_ORDER = ["standard", "exhigh", "lossless", "hires"];
const SPEEDS = [0.75, 1.0, 1.25, 1.5];

const DEFAULT_SETTINGS = {
  theme: "dark",
  homeLayout: "mix",
  audioLevel: "exhigh",
  outputEngine: "web",
  nativeDevice: "",
  webDevice: "",
  smooth: true,
  normalize: false,
  fade: 0,
  eq: [0,0,0,0,0],
  coverStyle: "cover",
  playbackRate: "1",
  showViz: true,
  fontSize: 30,
  letterSpacing: 0,
  transSize: 13.5,
  fontWeight: "650",
  lyricAlign: "left",
  lyricLayout: "arc",
  lyricScrollMode: "spring",
  showTrans: true,
  glowEnabled: true,
  glowIntensity: 0.8,
  glowColorMode: "auto",
  lyricStyle: "apple",
  blurEnabled: true,
  blurStrength: 0.75,
  wordHighlight: true,
  wordLift: true,
  motionMode: "circular",
  arcCurve: 0.72,
  lineSpacing: 1.0,
  showOrbit: true,
  showHoverTime: true,
  bgAnimated: true,
  bgBrightness: 1.0,
};

const PRESETS = {
  apple: { lyricStyle: "apple", fontSize: 30, letterSpacing: 0, fontWeight: "650", lyricAlign: "left", lyricLayout: "arc", showTrans: true, glowEnabled: true, glowIntensity: 0.8, glowColorMode: "auto", blurEnabled: true, blurStrength: 0.75, wordHighlight: true, wordLift: true, motionMode: "circular", arcCurve: 0.72, lineSpacing: 1.0, showOrbit: true },
  neon: { lyricStyle: "neon", fontSize: 32, letterSpacing: 0.03, fontWeight: "750", lyricAlign: "left", lyricLayout: "arc", showTrans: true, glowEnabled: true, glowIntensity: 1.5, glowColorMode: "auto", blurEnabled: true, blurStrength: 1.0, wordHighlight: true, wordLift: true, motionMode: "circular", arcCurve: 0.95, lineSpacing: 1.0, showOrbit: true },
  minimal: { lyricStyle: "minimal", fontSize: 27, letterSpacing: 0.01, fontWeight: "500", lyricAlign: "left", lyricLayout: "left", showTrans: true, glowEnabled: false, glowIntensity: 0, glowColorMode: "auto", blurEnabled: true, blurStrength: 0.4, wordHighlight: false, wordLift: false, motionMode: "flat", showOrbit: false },
  ktv: { lyricStyle: "ktv", fontSize: 36, letterSpacing: 0.04, fontWeight: "750", lyricAlign: "center", lyricLayout: "center", showTrans: false, glowEnabled: true, glowIntensity: 1.3, glowColorMode: "auto", blurEnabled: true, blurStrength: 0.7, wordHighlight: true, wordLift: true, motionMode: "flat", arcCurve: 0.5, lineSpacing: 1.15, showOrbit: false },
  aurora: { lyricStyle: "aurora", fontSize: 32, letterSpacing: 0.015, fontWeight: "700", lyricAlign: "left", lyricLayout: "arc", showTrans: true, glowEnabled: true, glowIntensity: 1.25, glowColorMode: "auto", blurEnabled: true, blurStrength: 0.85, wordHighlight: true, wordLift: true, motionMode: "circular", arcCurve: 0.85, lineSpacing: 1.05, showOrbit: true },
  gold: { lyricStyle: "gold", fontSize: 32, letterSpacing: 0.025, fontWeight: "700", lyricAlign: "left", lyricLayout: "arc", showTrans: true, glowEnabled: true, glowIntensity: 1.15, glowColorMode: "auto", blurEnabled: true, blurStrength: 0.75, wordHighlight: true, wordLift: true, motionMode: "circular", arcCurve: 0.65, lineSpacing: 1.05, showOrbit: true },
  sunset: { lyricStyle: "sunset", fontSize: 32, letterSpacing: 0.02, fontWeight: "700", lyricAlign: "left", lyricLayout: "arc", showTrans: true, glowEnabled: true, glowIntensity: 1.2, glowColorMode: "auto", blurEnabled: true, blurStrength: 0.8, wordHighlight: true, wordLift: true, motionMode: "circular", arcCurve: 0.78, lineSpacing: 1.05, showOrbit: true },
  cyber: { lyricStyle: "cyber", fontSize: 33, letterSpacing: 0.045, fontWeight: "750", lyricAlign: "left", lyricLayout: "arc", showTrans: true, glowEnabled: true, glowIntensity: 1.4, glowColorMode: "auto", blurEnabled: true, blurStrength: 0.9, wordHighlight: true, wordLift: true, motionMode: "circular", arcCurve: 0.92, lineSpacing: 1.08, showOrbit: true },
  prism: { lyricStyle: "prism", fontSize: 32, letterSpacing: 0.02, fontWeight: "750", lyricAlign: "left", lyricLayout: "arc", showTrans: true, glowEnabled: true, glowIntensity: 1.3, glowColorMode: "auto", blurEnabled: true, blurStrength: 0.8, wordHighlight: true, wordLift: true, motionMode: "circular", arcCurve: 0.82, lineSpacing: 1.05, showOrbit: true },
};

const STYLE_THEMES = {
  apple: {
    rgb: [255, 255, 255], lightRgb: [22, 30, 48],
    grad: "linear-gradient(135deg, rgba(255,255,255,0.96), rgba(215,225,244,0.88))",
    lightGrad: "linear-gradient(135deg, #1b2234, #3b4662)",
    rim: "linear-gradient(90deg, transparent 0%, rgba(255,255,255,0.72) 50%, transparent 100%)",
    tintMix: 0.04, isNeutral: true, knobOn: "#161922", btnFg: "#11151e", lightBtnFg: "#ffffff", italic: false,
  },
  neon: {
    rgb: [98, 216, 255], lightRgb: [2, 132, 199], useCover: true,
    grad: "linear-gradient(135deg, #62d8ff, #c084fc)",
    lightGrad: "linear-gradient(135deg, #0284c7, #7c3aed)",
    rim: "linear-gradient(90deg, transparent 0%, rgba(98,216,255,0.9) 35%, rgba(192,132,252,0.9) 65%, transparent 100%)",
    tintMix: 0.18, knobOn: "#0d1320", btnFg: "#0b111d", lightBtnFg: "#ffffff", italic: false,
  },
  minimal: {
    rgb: [204, 210, 224], lightRgb: [46, 54, 72],
    grad: "linear-gradient(135deg, #d5dae4, #9ca5b8)",
    lightGrad: "linear-gradient(135deg, #333b4d, #566178)",
    rim: "linear-gradient(90deg, transparent 0%, rgba(255,255,255,0.32) 50%, transparent 100%)",
    tintMix: 0.02, isNeutral: true, noGlow: true, knobOn: "#151922", btnFg: "#12151e", lightBtnFg: "#ffffff", italic: false,
  },
  ktv: {
    rgb: [255, 68, 96], lightRgb: [225, 29, 72],
    grad: "linear-gradient(135deg, #ff3b5c, #ff8f6b)",
    lightGrad: "linear-gradient(135deg, #be123c, #ea580c)",
    rim: "linear-gradient(90deg, transparent 0%, #ff3b5c 35%, #ff9c70 68%, transparent 100%)",
    tintMix: 0.22, knobOn: "#ffffff", btnFg: "#ffffff", lightBtnFg: "#ffffff", italic: false,
  },
  aurora: {
    rgb: [62, 242, 255], lightRgb: [2, 132, 199],
    grad: "linear-gradient(135deg, #3ef2ff 0%, #63ffba 48%, #b58cff 100%)",
    lightGrad: "linear-gradient(135deg, #0284c7 0%, #059669 50%, #7c3aed 100%)",
    rim: "linear-gradient(90deg, #3ef2ff 0%, #63ffba 36%, #b58cff 70%, #3ef2ff 100%)",
    tintMix: 0.22, knobOn: "#0a1622", btnFg: "#081421", lightBtnFg: "#ffffff", italic: false,
  },
  gold: {
    rgb: [245, 196, 81], lightRgb: [180, 83, 9],
    grad: "linear-gradient(135deg, #fff5c4 0%, #f5c451 52%, #c98624 100%)",
    lightGrad: "linear-gradient(135deg, #d97706 0%, #b45309 55%, #92400e 100%)",
    rim: "linear-gradient(90deg, transparent 0%, #fff2b2 30%, #f5c451 52%, #c98624 72%, transparent 100%)",
    tintMix: 0.18, knobOn: "#1f1506", btnFg: "#1b1204", lightBtnFg: "#ffffff", italic: false,
  },
  sunset: {
    rgb: [255, 126, 92], lightRgb: [234, 88, 12],
    grad: "linear-gradient(135deg, #ffd166 0%, #ff7a59 50%, #ff4f8b 100%)",
    lightGrad: "linear-gradient(135deg, #ea580c 0%, #e11d48 52%, #c026d3 100%)",
    rim: "linear-gradient(90deg, transparent 0%, #ffd166 24%, #ff7a59 52%, #ff4f8b 78%, transparent 100%)",
    tintMix: 0.22, knobOn: "#ffffff", btnFg: "#210e0a", lightBtnFg: "#ffffff", italic: false,
  },
  cyber: {
    rgb: [0, 240, 255], lightRgb: [8, 145, 178],
    grad: "linear-gradient(135deg, #00f0ff 0%, #68b8ff 44%, #ff2a85 100%)",
    lightGrad: "linear-gradient(135deg, #0891b2 0%, #2563eb 48%, #db2777 100%)",
    rim: "linear-gradient(90deg, #00f0ff 0%, #68b8ff 45%, #ff2a85 100%)",
    tintMix: 0.22, knobOn: "#0a0e18", btnFg: "#08101c", lightBtnFg: "#ffffff", italic: true,
  },
  prism: {
    rgb: [212, 118, 255], lightRgb: [147, 51, 234],
    grad: "linear-gradient(135deg, #ff6ec7 0%, #ffd166 34%, #5efce8 68%, #7c8cff 100%)",
    lightGrad: "linear-gradient(135deg, #db2777 0%, #d97706 34%, #059669 68%, #4f46e5 100%)",
    rim: "linear-gradient(90deg, #ff6ec7 0%, #ffd166 25%, #5efce8 50%, #7c8cff 75%, #ff6ec7 100%)",
    tintMix: 0.18, knobOn: "#12101f", btnFg: "#140e24", lightBtnFg: "#ffffff", italic: false,
  },
};

function loadSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    const merged = parsed ? { ...DEFAULT_SETTINGS, ...parsed } : { ...DEFAULT_SETTINGS };
    if (!STYLE_THEMES[merged.lyricStyle]) merged.lyricStyle = "apple";
    if (!parsed || !["arc", "left", "center"].includes(parsed.lyricLayout)) {
      if (merged.lyricAlign === "center") merged.lyricLayout = "center";
      else if (merged.motionMode === "flat") merged.lyricLayout = "left";
      else merged.lyricLayout = "arc";
    }
    if (!["spring", "smooth"].includes(merged.lyricScrollMode)) {
      merged.lyricScrollMode = DEFAULT_SETTINGS.lyricScrollMode;
    }
    merged.motionMode = merged.lyricLayout === "arc" ? "circular" : "flat";
    merged.lyricAlign = merged.lyricLayout === "center" ? "center" : "left";
    return merged;
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

const settings = loadSettings();
const audio = new PlayerAudioEngine();
function hexToRgb(hex) {
  const h = String(hex || "").replace("#", "");
  if (h.length !== 6) return [40, 36, 44];
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}
const queue = DEMO_TRACKS.map((t) => ({ ...t, lyrics: normalizeLyricsFormat(t.lyrics), source: "demo", isLocal: false }));

const state = {
  appView: "home", // home | daily | playlist | allPlaylists | search
  immersiveOpen: false,
  playerSubView: "lyrics",
  settingsOpen: false,
  quickPanelOpen: false,
  activePreset: settings.lyricStyle || "apple",
  account: { loggedIn: false, profile: null },
  accountStats: { likedCount: 0, playlistCount: 0 },
  qrKey: "",
  qrPollTimer: null,
  homePlaylists: [],
  homeDailySongs: [],
  dailyListDirty: false,
  allPlaylistsDirty: false,
  userPlaylists: [],
  activePlaylistId: null,
  searchQuery: "",
  searchType: 1,
  trackIndex: 0,
  isPlaying: false,
  currentTime: 0,
  duration: queue[0].duration || 180,
  lastFrameTime: performance.now(),
  lastBgDrawMs: 0,
  lastVizDrawMs: 0,
  lastProgDrawMs: 0,
  lastWordsDrawMs: 0,
  lastLyricRenderKey: "",
  lastWheelKey: "",
  lastActiveWordsLine: -1,
  lastActiveWordsTime: -1,
  nextWordTime: 0,
  lastProgressRatio: -1,
  lastMiniProgressRatio: -1,
  lastSecCur: -1,
  lastSecDur: -1,
  lastSeekAt: 0,
  vizWasIdle: false,
  vizHidden: null,
  paletteConverged: false,
  cachedBgTintKey: "",
  cachedBgTint: ["32,28,26", "56,44,38", "46,40,48", "26,24,24"],
  lyricMetricsDirty: true,
  queueDirty: true,
  renderedQueueIndex: -1,
  lyricsDirty: true,
  tracksRevision: 0,
  downloadedLyrics: null,
  trackLoading: false,
  trackRequests: null,
  commentsDirty: true,
  commentsRequested: false,
  coverImage: null,
  coverCanvasDirty: false,
  vinylCanvasDirty: false,
  coverThumbUrl: "",
  coverHiResUrl: "",
  coverHiResLoaded: false,
  coverAvgLum: 90,
  bgActiveSlot: 0,
  bgCurrentUrl: "",
  coverReleaseTimer: 0,
  pendingCoverImg: null,
  pendingHiResImg: null,
  audioRetriedNocache: false,
  trackCached: false,
  appHidden: false,
  loopRunning: false,
  rafId: 0,
  calmTimer: 0,
  prefetchTimer: 0,
  savePlaybackTimer: 0,
  immSettleTimer: 0,
  settingsLayoutTimer: 0,
  settingsMeasureRaf: 0,
  saveSettingsTimer: 0,
  resizeRafId: 0,
  clientConfig: {
    cacheDir: "",
    resolvedCacheDir: "",
    cacheMaxMB: 1024,
    cacheAudio: true,
    cacheImages: true,
    cacheLyrics: true,
    preloadNext: true,
    closeBehavior: "tray",
    rememberPlayback: true,
    perfMode: "balanced",
  },
  visRangeStart: 0,
  visRangeEnd: -1,
  cachedVizColor: "rgba(255, 255, 255, 0.74)",
  cachedTrackWidth: 320,
  cachedDockTrackWidth: 320,
  playlistReqToken: 0,
  searchReqToken: 0,
  activeLineIndex: 0,
  wheelPos: 0,
  wheelVel: 0,
  userScrollOffset: 0,
  isUserScrolling: false,
  userScrollTimer: null,
  isDraggingLyrics: false,
  dragMoved: false,
  dragStartY: 0,
  dragStartOffset: 0,
  pointerDownLineIndex: -1,
  pointerDownX: 0,
  pointerDownY: 0,
  mode: "loop",
  volume: 0.72,
  muted: false,
  toastTimer: null,
  frozenBgTime: 0,
  currentPalette: [[32, 28, 26], [56, 44, 38], [46, 40, 48], [26, 24, 24]],
  targetPalette: [[32, 28, 26], [56, 44, 38], [46, 40, 48], [26, 24, 24]],
  currentLyricsSource: "示例逐词",
  currentHasYrc: true,
  currentComments: [],
  currentCommentsTotal: 0,
  trackPlayable: true,
  playRequestToken: 0,
};
