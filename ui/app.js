/* Apple Music / Liquid Glass Desktop Client — Clean, Fast, Bug-Free Edition
 * - Sidebar + three layouts for "现在就听"
 * - Fixed double top:50% + halfH lyric centering bug (dead-center on orbit dot)
 * - Fixed collapsed English spaces in LRC/YRC lyrics (word tokenizer + white-space: pre)
 * - Huge performance upgrade: 320x200 GPU-scaled bgCanvas @ ~15fps, direct CDN images,
 *   dirty-checked lyric layout updates, zero CSS blur/transition fighting
 */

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
  coverStyle: "cover",
  playbackRate: "1",
  showViz: true,
  fontSize: 30,
  letterSpacing: 0,
  transSize: 13.5,
  fontWeight: "650",
  lyricAlign: "left",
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
  apple: { lyricStyle: "apple", fontSize: 30, letterSpacing: 0, fontWeight: "650", lyricAlign: "left", showTrans: true, glowEnabled: true, glowIntensity: 0.8, glowColorMode: "auto", blurEnabled: true, blurStrength: 0.75, wordHighlight: true, wordLift: true, motionMode: "circular", arcCurve: 0.72, lineSpacing: 1.0, showOrbit: true },
  neon: { lyricStyle: "neon", fontSize: 32, letterSpacing: 0.03, fontWeight: "750", lyricAlign: "left", showTrans: true, glowEnabled: true, glowIntensity: 1.5, glowColorMode: "auto", blurEnabled: true, blurStrength: 1.0, wordHighlight: true, wordLift: true, motionMode: "circular", arcCurve: 0.95, lineSpacing: 1.0, showOrbit: true },
  minimal: { lyricStyle: "minimal", fontSize: 27, letterSpacing: 0.01, fontWeight: "500", lyricAlign: "left", showTrans: true, glowEnabled: false, glowIntensity: 0, glowColorMode: "auto", blurEnabled: true, blurStrength: 0.4, wordHighlight: false, wordLift: false, motionMode: "flat", showOrbit: false },
  ktv: { lyricStyle: "ktv", fontSize: 36, letterSpacing: 0.04, fontWeight: "750", lyricAlign: "center", showTrans: false, glowEnabled: true, glowIntensity: 1.3, glowColorMode: "auto", blurEnabled: true, blurStrength: 0.7, wordHighlight: true, wordLift: true, motionMode: "circular", arcCurve: 0.5, lineSpacing: 1.15, showOrbit: false },
  aurora: { lyricStyle: "aurora", fontSize: 32, letterSpacing: 0.015, fontWeight: "700", lyricAlign: "left", showTrans: true, glowEnabled: true, glowIntensity: 1.25, glowColorMode: "auto", blurEnabled: true, blurStrength: 0.85, wordHighlight: true, wordLift: true, motionMode: "circular", arcCurve: 0.85, lineSpacing: 1.05, showOrbit: true },
  gold: { lyricStyle: "gold", fontSize: 32, letterSpacing: 0.025, fontWeight: "700", lyricAlign: "left", showTrans: true, glowEnabled: true, glowIntensity: 1.15, glowColorMode: "auto", blurEnabled: true, blurStrength: 0.75, wordHighlight: true, wordLift: true, motionMode: "circular", arcCurve: 0.65, lineSpacing: 1.05, showOrbit: true },
  sunset: { lyricStyle: "sunset", fontSize: 32, letterSpacing: 0.02, fontWeight: "700", lyricAlign: "left", showTrans: true, glowEnabled: true, glowIntensity: 1.2, glowColorMode: "auto", blurEnabled: true, blurStrength: 0.8, wordHighlight: true, wordLift: true, motionMode: "circular", arcCurve: 0.78, lineSpacing: 1.05, showOrbit: true },
  cyber: { lyricStyle: "cyber", fontSize: 33, letterSpacing: 0.045, fontWeight: "750", lyricAlign: "left", showTrans: true, glowEnabled: true, glowIntensity: 1.4, glowColorMode: "auto", blurEnabled: true, blurStrength: 0.9, wordHighlight: true, wordLift: true, motionMode: "circular", arcCurve: 0.92, lineSpacing: 1.08, showOrbit: true },
  prism: { lyricStyle: "prism", fontSize: 32, letterSpacing: 0.02, fontWeight: "750", lyricAlign: "left", showTrans: true, glowEnabled: true, glowIntensity: 1.3, glowColorMode: "auto", blurEnabled: true, blurStrength: 0.8, wordHighlight: true, wordLift: true, motionMode: "circular", arcCurve: 0.82, lineSpacing: 1.05, showOrbit: true },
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
    const merged = raw ? { ...DEFAULT_SETTINGS, ...JSON.parse(raw) } : { ...DEFAULT_SETTINGS };
    if (!STYLE_THEMES[merged.lyricStyle]) merged.lyricStyle = "apple";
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
function normalizeLyricsFormat(lyrics) {
  if (!Array.isArray(lyrics)) return [];
  return lyrics.map((line) => {
    const rawWords = Array.isArray(line.words) ? line.words : [];
    const words = rawWords.map((w) => Array.isArray(w) ? { t: w[0], s: Number(w[1]), e: Number(w[2]) } : w);
    const text = line.text || words.map((w) => w.t).join("");
    return { ...line, text, words: words.length ? words : [{ t: text, s: line.start || 0, e: line.end || 4 }] };
  });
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
  downloadedLyrics: null,
  trackLoading: false,
  trackRequests: null,
  commentsDirty: true,
  pendingCoverImg: null,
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
  shuffle: false,
  repeat: true,
  volume: 0.72,
  muted: false,
  toastTimer: null,
  frozenBgTime: 0,
  currentPalette: [[32, 28, 26], [56, 44, 38], [46, 40, 48], [26, 24, 24]],
  targetPalette: [[32, 28, 26], [56, 44, 38], [46, 40, 48], [26, 24, 24]],
  currentLyricsSource: "示例歌词",
  currentHasYrc: false,
  currentComments: [],
  currentCommentsTotal: 0,
  trackPlayable: true,
  playRequestToken: 0,
};

const el = {
  appShell: document.getElementById("appShell"),
  coverCanvas: document.getElementById("coverCanvas"),
  vinylLabelCanvas: document.getElementById("vinylLabelCanvas"),
  vizCanvas: document.getElementById("vizCanvas"),
  // Sidebar
  winCloseBtn: document.getElementById("winCloseBtn"),
  winMinBtn: document.getElementById("winMinBtn"),
  winMaxBtn: document.getElementById("winMaxBtn"),
  sidebarSearchForm: document.getElementById("sidebarSearchForm"),
  sidebarSearchInput: document.getElementById("sidebarSearchInput"),
  navItems: document.querySelectorAll(".nav-item[data-app-view]"),
  roamNavBtn: document.getElementById("roamNavBtn"),
  likedNavBtn: document.getElementById("likedNavBtn"),
  sidebarPlaylists: document.getElementById("sidebarPlaylists"),
  accountBtn: document.getElementById("accountBtn"),
  accountAvatar: document.getElementById("accountAvatar"),
  accountName: document.getElementById("accountName"),
  themeBtn: document.getElementById("themeBtn"),
  pinBtn: document.getElementById("pinBtn"),
  settingsBtn: document.getElementById("settingsBtn"),
  // Views
  viewHome: document.getElementById("viewHome"),
  viewDaily: document.getElementById("viewDaily"),
  viewPlaylist: document.getElementById("viewPlaylist"),
  viewAllPlaylists: document.getElementById("viewAllPlaylists"),
  viewSearch: document.getElementById("viewSearch"),
  homeLayouts: document.querySelectorAll(".home-layouts button"),
  homeRoamBtn: document.getElementById("homeRoamBtn"),
  homeDailyBtn: document.getElementById("homeDailyBtn"),
  homePlaylistsGrid: document.getElementById("homePlaylistsGrid"),
  homeDailyTitle: document.getElementById("homeDailyTitle"),
  homeDailyList: document.getElementById("homeDailyList"),
  viewAllPlaylistsBtn: document.getElementById("viewAllPlaylistsBtn"),
  playAllDailyBtn: document.getElementById("playAllDailyBtn"),
  dailyViewTitle: document.getElementById("dailyViewTitle"),
  dailyPlayAllBtn: document.getElementById("dailyPlayAllBtn"),
  dailyTrackList: document.getElementById("dailyTrackList"),
  playlistDetailWrap: document.getElementById("playlistDetailWrap"),
  allPlaylistsGrid: document.getElementById("allPlaylistsGrid"),
  backHomeFromAllBtn: document.getElementById("backHomeFromAllBtn"),
  searchTitle: document.getElementById("searchTitle"),
  searchTabBtns: document.querySelectorAll(".search-tab-btn"),
  searchResultsWrap: document.getElementById("searchResultsWrap"),
  // Dock player
  dockOpenPlayerBtn: document.getElementById("dockOpenPlayerBtn"),
  miniCover: document.getElementById("miniCover"),
  miniTitle: document.getElementById("miniTitle"),
  miniArtist: document.getElementById("miniArtist"),
  miniShuffleBtn: document.getElementById("miniShuffleBtn"),
  miniPrevBtn: document.getElementById("miniPrevBtn"),
  miniPlayBtn: document.getElementById("miniPlayBtn"),
  miniIconPlay: document.getElementById("miniIconPlay"),
  miniIconPause: document.getElementById("miniIconPause"),
  miniNextBtn: document.getElementById("miniNextBtn"),
  miniRepeatBtn: document.getElementById("miniRepeatBtn"),
  miniCurTime: document.getElementById("miniCurTime"),
  miniDurTime: document.getElementById("miniDurTime"),
  miniProgressTrack: document.getElementById("miniProgressTrack"),
  miniProgressFill: document.getElementById("miniProgressFill"),
  dockProgressKnob: document.getElementById("dockProgressKnob"),
  miniHeartBtn: document.getElementById("miniHeartBtn"),
  miniLyricsBtn: document.getElementById("miniLyricsBtn"),
  miniCommentsBtn: document.getElementById("miniCommentsBtn"),
  miniQueueBtn: document.getElementById("miniQueueBtn"),
  dockMuteBtn: document.getElementById("dockMuteBtn"),
  dockVolTrack: document.getElementById("dockVolTrack"),
  dockVolFill: document.getElementById("dockVolFill"),
  // Immersive Overlay
  immersiveOverlay: document.getElementById("immersiveOverlay"),
  immCloseBtn: document.getElementById("immCloseBtn"),
  immMinBtn: document.getElementById("immMinBtn"),
  immMaxBtn: document.getElementById("immMaxBtn"),
  immBackBtn: document.getElementById("immBackBtn"),
  immThemeBtn: document.getElementById("immThemeBtn"),
  immSettingsBtn: document.getElementById("immSettingsBtn"),
  segControl: document.querySelector(".imm-seg"),
  subViewLyricsBtn: document.getElementById("subViewLyricsBtn"),
  subViewQueueBtn: document.getElementById("subViewQueueBtn"),
  subViewCommentsBtn: document.getElementById("subViewCommentsBtn"),
  artworkWrap: document.getElementById("artworkWrap"),
  artworkGlow: document.getElementById("artworkGlow"),
  qualityBadge: document.getElementById("qualityBadge"),
  vinylToggleBtn: document.getElementById("vinylToggleBtn"),
  songTitle: document.getElementById("songTitle"),
  songArtist: document.getElementById("songArtist"),
  heartBtn: document.getElementById("heartBtn"),
  progressTrack: document.getElementById("progressTrack"),
  progressFill: document.getElementById("progressFill"),
  progressKnob: document.getElementById("progressKnob"),
  timeCurrent: document.getElementById("timeCurrent"),
  timeRemain: document.getElementById("timeRemain"),
  lyricSourceChip: document.getElementById("lyricSourceChip"),
  speedTag: document.getElementById("speedTag"),
  playBtn: document.getElementById("playBtn"),
  prevBtn: document.getElementById("prevBtn"),
  nextBtn: document.getElementById("nextBtn"),
  shuffleBtn: document.getElementById("shuffleBtn"),
  repeatBtn: document.getElementById("repeatBtn"),
  volTrack: document.getElementById("volTrack"),
  volFill: document.getElementById("volFill"),
  muteBtn: document.getElementById("muteBtn"),
  modeToggleBtn: document.getElementById("modeToggleBtn"),
  modeLabel: document.getElementById("modeLabel"),
  transToggleBtn: document.getElementById("transToggleBtn"),
  lyricsView: document.getElementById("lyricsView"),
  queueView: document.getElementById("queueView"),
  commentsView: document.getElementById("commentsView"),
  lyricsStage: document.getElementById("lyricsStage"),
  lyricsWheel: document.getElementById("lyricsWheel"),
  orbitRing: document.getElementById("orbitRing"),
  orbitIndicator: document.getElementById("orbitIndicator"),
  syncBackBtn: document.getElementById("syncBackBtn"),
  quickLyricDock: document.getElementById("quickLyricDock"),
  quickLyricPanel: document.getElementById("quickLyricPanel"),
  quickLyricToggleBtn: document.getElementById("quickLyricToggleBtn"),
  qlpMoreBtn: document.getElementById("qlpMoreBtn"),
  qlpPresetBtns: document.querySelectorAll("[data-qlp-preset]"),
  qlpToggleBtns: document.querySelectorAll("[data-qlp-toggle]"),
  qlpFontSize: document.getElementById("qlpFontSize"),
  qlpValFontSize: document.getElementById("qlpValFontSize"),
  qlpLetterSpacing: document.getElementById("qlpLetterSpacing"),
  qlpValLetterSpacing: document.getElementById("qlpValLetterSpacing"),
  qlpLineSpacing: document.getElementById("qlpLineSpacing"),
  qlpValLineSpacing: document.getElementById("qlpValLineSpacing"),
  qlpGlowExtra: document.getElementById("qlpGlowExtra"),
  qlpGlowIntensity: document.getElementById("qlpGlowIntensity"),
  queueCount: document.getElementById("queueCount"),
  queueList: document.getElementById("queueList"),
  importAudioBtn: document.getElementById("importAudioBtn"),
  importLrcBtn: document.getElementById("importLrcBtn"),
  audioFileInput: document.getElementById("audioFileInput"),
  lrcFileInput: document.getElementById("lrcFileInput"),
  commentCount: document.getElementById("commentCount"),
  commentsList: document.getElementById("commentsList"),
  // Toast & Settings
  seekToast: document.getElementById("seekToast"),
  settingsDrawer: document.getElementById("settingsDrawer"),
  settingsCloseBtn: document.getElementById("settingsCloseBtn"),
  drawerTabs: document.querySelectorAll(".drawer-tab[data-settings-tab]"),
  drawerPanes: document.querySelectorAll(".drawer-pane[data-settings-pane]"),
  editCustomCssBtn: document.getElementById("editCustomCssBtn"),
  reloadSkinBtn: document.getElementById("reloadSkinBtn"),
  customSkinLink: document.getElementById("customSkinLink"),
  resetSettingsBtn: document.getElementById("resetSettingsBtn"),
  // Client & cache controls
  perfModeSeg: document.getElementById("perfModeSeg"),
  perfModeHint: document.getElementById("perfModeHint"),
  cacheTotalText: document.getElementById("cacheTotalText"),
  cacheLimitText: document.getElementById("cacheLimitText"),
  cbAudio: document.getElementById("cbAudio"),
  cbImage: document.getElementById("cbImage"),
  cbMeta: document.getElementById("cbMeta"),
  cacheAudioText: document.getElementById("cacheAudioText"),
  cacheImageText: document.getElementById("cacheImageText"),
  cacheMetaText: document.getElementById("cacheMetaText"),
  cachePathBox: document.getElementById("cachePathBox"),
  pickCacheDirBtn: document.getElementById("pickCacheDirBtn"),
  openCacheDirBtn: document.getElementById("openCacheDirBtn"),
  resetCacheDirBtn: document.getElementById("resetCacheDirBtn"),
  cacheMaxSeg: document.getElementById("cacheMaxSeg"),
  optCacheAudio: document.getElementById("optCacheAudio"),
  optCacheImages: document.getElementById("optCacheImages"),
  optCacheLyrics: document.getElementById("optCacheLyrics"),
  optPreloadNext: document.getElementById("optPreloadNext"),
  clearAudioCacheBtn: document.getElementById("clearAudioCacheBtn"),
  clearImgCacheBtn: document.getElementById("clearImgCacheBtn"),
  clearAllCacheBtn: document.getElementById("clearAllCacheBtn"),
  closeBehaviorSeg: document.getElementById("closeBehaviorSeg"),
  optRememberPlayback: document.getElementById("optRememberPlayback"),
  openDataDirBtn: document.getElementById("openDataDirBtn"),
  openRootDirBtn: document.getElementById("openRootDirBtn"),
  forceExitBtn: document.getElementById("forceExitBtn"),
  themeCards: document.querySelectorAll(".theme-card"),
  presetBtns: document.querySelectorAll(".preset-btn"),
  optShowViz: document.getElementById("optShowViz"),
  optFontSize: document.getElementById("optFontSize"),
  optLetterSpacing: document.getElementById("optLetterSpacing"),
  optTransSize: document.getElementById("optTransSize"),
  optShowTrans: document.getElementById("optShowTrans"),
  optGlowEnabled: document.getElementById("optGlowEnabled"),
  optGlowIntensity: document.getElementById("optGlowIntensity"),
  optBlurEnabled: document.getElementById("optBlurEnabled"),
  optBlurStrength: document.getElementById("optBlurStrength"),
  optWordHighlight: document.getElementById("optWordHighlight"),
  optWordLift: document.getElementById("optWordLift"),
  optArcCurve: document.getElementById("optArcCurve"),
  optLineSpacing: document.getElementById("optLineSpacing"),
  optShowOrbit: document.getElementById("optShowOrbit"),
  optShowHoverTime: document.getElementById("optShowHoverTime"),
  optBgAnimated: document.getElementById("optBgAnimated"),
  optBgBrightness: document.getElementById("optBgBrightness"),
  valFontSize: document.getElementById("valFontSize"),
  valLetterSpacing: document.getElementById("valLetterSpacing"),
  valTransSize: document.getElementById("valTransSize"),
  valGlowIntensity: document.getElementById("valGlowIntensity"),
  valBlurStrength: document.getElementById("valBlurStrength"),
  valArcCurve: document.getElementById("valArcCurve"),
  valLineSpacing: document.getElementById("valLineSpacing"),
  valBgBrightness: document.getElementById("valBgBrightness"),
  rowGlowIntensity: document.getElementById("rowGlowIntensity"),
  rowGlowColor: document.getElementById("rowGlowColor"),
  rowBlurStrength: document.getElementById("rowBlurStrength"),
  rowArcCurve: document.getElementById("rowArcCurve"),
  // Account Modal
  accountModal: document.getElementById("accountModal"),
  loginModalClose: document.getElementById("loginModalClose"),
  loginQrPane: document.getElementById("loginQrPane"),
  loginProfilePane: document.getElementById("loginProfilePane"),
  qrFrame: document.getElementById("qrFrame"),
  qrStatus: document.getElementById("qrStatus"),
  refreshQrBtn: document.getElementById("refreshQrBtn"),
  modalProfileAvatar: document.getElementById("modalProfileAvatar"),
  modalProfileName: document.getElementById("modalProfileName"),
  modalProfileSub: document.getElementById("modalProfileSub"),
  modalVipBadge: document.getElementById("modalVipBadge"),
  modalStatPlaylists: document.getElementById("modalStatPlaylists"),
  modalStatLiked: document.getElementById("modalStatLiked"),
  syncAccountBtn: document.getElementById("syncAccountBtn"),
  logoutBtn: document.getElementById("logoutBtn"),
  miniSegs: document.querySelectorAll(".mini-seg"),
};

const coverCtx = el.coverCanvas.getContext("2d", { alpha: false });
const vinylLabelCtx = el.vinylLabelCanvas ? el.vinylLabelCanvas.getContext("2d", { alpha: false }) : null;
const vizCtx = el.vizCanvas.getContext("2d");
const paletteCanvas = document.createElement("canvas");
paletteCanvas.width = 18;
paletteCanvas.height = 18;
const paletteCtx = paletteCanvas.getContext("2d", { willReadFrequently: true });
const thumbCanvas = document.createElement("canvas");
thumbCanvas.width = 128;
thumbCanvas.height = 128;
const thumbCtx = thumbCanvas.getContext("2d", { alpha: false });
const coverPaletteCache = new Map();
let lyricNodes = [];
let lyricRenderCache = []; // Per-line style cache avoids redundant Chromium style writes
let wordNodesByLine = [];
let wordStates = []; // Per-word state cache on active line ("u" | "s" | "g:<pct>")
let lyricCenters = []; // Real measured cumulative center Y per line (prevents ANY wrapped-line overlap!)
const boundSongsByContainer = new WeakMap();
let delegatedContainers = new WeakSet();
const CLIENT_CREDIT_RE = /^\s*(?:作词|作曲|编曲|制作人?|制作协力|执行制作|联合制作|配唱制作|监制|策划|企划|统筹|出品人?|发行|吉他|贝斯|鼓手?|打击乐|键盘|钢琴|合成器|弦乐|和声|配唱|伴唱|录音|混音|母带|版权|OP|SP|Lyrics?|Lyricist|Composed?|Composer|Music\s+Arrangement|Arranged?|Arranger|Produced?|Producer|Production|Guitar|Bass|Drums?|Piano|Keys|Strings?|Vocal|Recorded?|Recording|Mixed?|Mixing|Mastered?|Mastering)[^:：]{0,36}[:：]/i;

// ---------- Helpers ----------
function lerp(a, b, t) { return a + (b - a) * t; }
function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
function escHtml(s) {
  return String(s || "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
function formatTime(sec) {
  if (!isFinite(sec) || sec < 0) sec = 0;
  const s = Math.floor(sec);
  return `${Math.floor(s / 60)}:${(s % 60).toString().padStart(2, "0")}`;
}
// Direct HTTPS CDN for fast zero-proxy thumbnails; proxy only when extracting canvas palette
function directImg(url) {
  if (!url) return "";
  return url.startsWith("http://") ? "https://" + url.slice(7) : url;
}
function proxyImg(url) {
  if (!url) return "";
  if (url.startsWith("data:") || url.startsWith("/")) return url;
  return `/api/proxy/image?url=${encodeURIComponent(directImg(url))}`;
}
function currentTrack() { return queue[state.trackIndex] || queue[0]; }
function showToast(msg, ms = 1600) {
  el.seekToast.textContent = msg;
  el.seekToast.classList.add("visible");
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => el.seekToast.classList.remove("visible"), ms);
}
function saveSettings() {
  clearTimeout(state.saveSettingsTimer);
  state.saveSettingsTimer = setTimeout(() => {
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch {}
  }, 180);
}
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
function formatBytes(bytes) {
  const b = Number(bytes || 0);
  if (b < 1024) return `${b} B`;
  if (b < 1048576) return `${(b / 1024).toFixed(b < 10240 ? 1 : 0)} KB`;
  if (b < 1073741824) return `${(b / 1048576).toFixed(1)} MB`;
  return `${(b / 1073741824).toFixed(2)} GB`;
}
function savePlaybackSnapshot() {
  if (!state.clientConfig.rememberPlayback) return;
  clearTimeout(state.savePlaybackTimer);
  state.savePlaybackTimer = setTimeout(() => {
    try {
      const t = currentTrack();
      if (!t || t.isLocal) return;
      const snap = {
        track: {
          id: t.id, title: t.title, artist: t.artist, album: t.album,
          coverUrl: t.coverUrl, coverThumb: t.coverThumb, duration: t.duration,
          fee: t.fee, isVip: t.isVip, liked: t.liked, source: t.source,
        },
        time: Math.floor(state.currentTime || 0),
        volume: state.volume,
        muted: state.muted,
        shuffle: state.shuffle,
        repeat: state.repeat,
      };
      localStorage.setItem(PLAYBACK_KEY, JSON.stringify(snap));
    } catch {}
  }, 350);
}
function syncTrayInfo() {
  const t = currentTrack();
  const label = t ? `${t.title} - ${t.artist}` : "Apple 网易云";
  window.pywebview?.api?.update_tray_state?.(label, !!state.isPlaying);
}
async function apiJson(url, opts = {}) {
  const resp = await fetch(url, { headers: { "Content-Type": "application/json" }, ...opts });
  return resp.json();
}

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
  renderPendingLibraryView();
}

function openImmersive(subView = "lyrics") {
  clearTimeout(state.immSettleTimer);
  state.immersiveOpen = true;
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
  if (sub === "comments" && state.commentsDirty) renderComments();
  if (sub !== "lyrics" && state.quickPanelOpen) toggleQuickPanel(false);
  if (sub === "lyrics") {
    if (state.lyricsDirty) buildLyricsDom();
    else {
      state.lyricMetricsDirty = true;
      state.activeLineIndex = findActiveLineIndex(state.currentTime);
      if (!state.isUserScrolling && Math.abs(state.wheelPos - state.activeLineIndex) > 5.5) {
        state.wheelPos = state.activeLineIndex;
        state.wheelVel = 0;
      }
      updateLyricsLayout(true);
    }
    wakeLoop();
  }
}

// ---------- Cover Art & Palette Extraction ----------
function drawProceduralCover(track) {
  const canvas = el.coverCanvas;
  const W = canvas.width, H = canvas.height;
  const pal = track.palette || ["#2c2422", "#5a423a", "#c87a5e", "#201e20"];
  const bg = coverCtx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, pal[0]);
  bg.addColorStop(0.55, pal[1]);
  bg.addColorStop(1, pal[3] || pal[2]);
  coverCtx.fillStyle = bg;
  coverCtx.fillRect(0, 0, W, H);
  coverCtx.save();
  coverCtx.textAlign = "center";
  coverCtx.textBaseline = "middle";
  coverCtx.fillStyle = "rgba(255,255,255,0.92)";
  coverCtx.font = "700 44px -apple-system, 'PingFang SC', 'Microsoft YaHei', sans-serif";
  coverCtx.fillText(track.title.slice(0, 10), W * 0.5, H * 0.37);
  coverCtx.fillStyle = "rgba(255,255,255,0.72)";
  coverCtx.font = "500 22px -apple-system, 'PingFang SC', sans-serif";
  coverCtx.fillText(track.artist.slice(0, 18), W * 0.5, H * 0.65);
  coverCtx.restore();
  syncVinylLabelCanvas();
  // Fast 128x128 offscreen thumbnail encoding (25x cheaper than encoding 640x640!)
  if (thumbCtx) {
    thumbCtx.drawImage(canvas, 0, 0, 128, 128);
    el.miniCover.src = thumbCanvas.toDataURL("image/jpeg", 0.62);
  } else {
    el.miniCover.src = canvas.toDataURL("image/jpeg", 0.62);
  }
  if (Array.isArray(track.palette) && track.palette.length >= 4) {
    state.targetPalette = track.palette.map(hexToRgb);
    if (track.glowColor) {
      el.artworkGlow.style.background = "";
      document.documentElement.style.setProperty("--accent-glow", track.glowColor);
    }
    updateLyricGlowVars();
  }
  state.paletteConverged = false;
  state.cachedBgTintKey = "";
  wakeLoop();
}

function extractPalette(img) {
  try {
    paletteCtx.drawImage(img, 0, 0, 18, 18);
    const data = paletteCtx.getImageData(0, 0, 18, 18).data;
    const list = [];
    for (let i = 0; i < data.length; i += 16) {
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const max = Math.max(r, g, b), min = Math.min(r, g, b);
      const sat = max ? (max - min) / max : 0;
      const lum = (r + g + b) / 3;
      if (lum > 24 && lum < 230) list.push({ r, g, b, score: sat * 1.4 + 0.5 });
    }
    list.sort((a, b) => b.score - a.score);
    const p1 = list[0] || { r: 68, g: 52, b: 48 };
    const p2 = list[Math.floor(list.length * 0.35)] || { r: 132, g: 82, b: 68 };
    const p3 = list[Math.floor(list.length * 0.7)] || { r: 44, g: 40, b: 56 };
    const base = [Math.max(18, Math.round(p1.r * 0.24)), Math.max(16, Math.round(p1.g * 0.22)), Math.max(18, Math.round(p1.b * 0.24))];
    return { palette: [base, [p1.r, p1.g, p1.b], [p2.r, p2.g, p2.b], [p3.r, p3.g, p3.b]], glow: `rgba(${p1.r},${p1.g},${p1.b},0.55)` };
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

function updateLyricGlowVars() {
  const root = document.documentElement.style;
  const track = currentTrack();
  const styleId = STYLE_THEMES[settings.lyricStyle] ? settings.lyricStyle : "apple";
  const st = STYLE_THEMES[styleId];
  const isLight = settings.theme === "light";
  const isGlass = settings.theme === "glass";

  document.documentElement.setAttribute("data-lyric-style", styleId);

  const coverRgb = parseRgbStr(track?.glowColor) || state.targetPalette[1] || [98, 216, 255];
  const baseRgb = state.targetPalette[0] || [32, 28, 30];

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

  // Lyric glow vars
  const alphaMain = clamp((isLight ? 0.34 : 0.54) * k, 0, 0.92).toFixed(2);
  const alphaSung = clamp((isLight ? 0.14 : 0.22) * k, 0, 0.52).toFixed(2);
  root.setProperty("--lyric-glow-color", k > 0.01 ? `rgba(${rgb}, ${alphaMain})` : "transparent");
  root.setProperty("--lyric-glow-blur", k > 0.01 ? `${(13 * k).toFixed(1)}px` : "0px");
  root.setProperty("--lyric-sung-glow-color", k > 0.01 ? `rgba(${rgb}, ${alphaSung})` : "transparent");
  root.setProperty("--lyric-sung-glow-blur", k > 0.01 ? `${(7 * k).toFixed(1)}px` : "0px");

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
  state.paletteConverged = false;
  state.cachedBgTintKey = "";
  el.artworkGlow.style.background = "";
  document.documentElement.style.setProperty("--accent-glow", ex.glow);
  track.glowColor = ex.glow;
  updateLyricGlowVars();
  wakeLoop();
}

function loadCoverArtwork(track) {
  if (state.pendingCoverImg) {
    state.pendingCoverImg.onload = null;
    state.pendingCoverImg.onerror = null;
    state.pendingCoverImg = null;
  }
  if (!track.coverUrl) {
    drawProceduralCover(track);
    return;
  }
  // Single disk-cached cover request shared across dock, coverCanvas, vinyl & MediaSession!
  const cachedCoverUrl = proxyImg(track.coverUrl);
  el.miniCover.src = cachedCoverUrl;
  const img = new Image();
  img.crossOrigin = "anonymous";
  state.pendingCoverImg = img;
  img.onload = () => {
    if (state.pendingCoverImg === img) state.pendingCoverImg = null;
    if (track !== currentTrack()) return; // Race guard on rapid skipping
    const W = el.coverCanvas.width, H = el.coverCanvas.height;
    const s = Math.max(W / img.width, H / img.height);
    const dw = img.width * s, dh = img.height * s;
    coverCtx.drawImage(img, (W - dw) / 2, (H - dh) / 2, dw, dh);
    syncVinylLabelCanvas();
    let ex = coverPaletteCache.get(track.coverUrl);
    if (!ex) {
      ex = extractPalette(img);
      if (ex) {
        if (coverPaletteCache.size >= 50) coverPaletteCache.delete(coverPaletteCache.keys().next().value);
        coverPaletteCache.set(track.coverUrl, ex);
      }
    }
    if (ex) applyCoverPalette(track, ex);
  };
  img.onerror = () => {
    if (state.pendingCoverImg === img) state.pendingCoverImg = null;
    if (track === currentTrack()) drawProceduralCover(track);
  };
  img.src = cachedCoverUrl;
}

// ---------- Account & QR Login ----------
function renderAccountUI() {
  if (state.account.loggedIn && state.account.profile) {
    const p = state.account.profile;
    el.accountName.textContent = p.nickname;
    el.accountAvatar.innerHTML = p.avatarUrl ? `<img src="${proxyImg(p.avatarUrl)}" loading="lazy" decoding="async" alt="" />` : escHtml(p.nickname[0]);
    el.modalProfileAvatar.src = proxyImg(p.avatarUrl);
    el.modalProfileName.textContent = p.nickname;
    if (el.modalVipBadge) {
      el.modalVipBadge.textContent = p.vipType ? "黑胶 VIP" : "网易云账号";
      el.modalVipBadge.classList.toggle("normal", !p.vipType);
    }
    el.modalProfileSub.textContent = p.signature || (p.vipType ? "已识别会员权益 · 按账号权限播放" : "已同步个人歌单、每日推荐与红心");
    const plCount = state.userPlaylists.length || state.accountStats.playlistCount || 0;
    const likedCount = state.accountStats.likedCount || 0;
    if (el.modalStatPlaylists) el.modalStatPlaylists.textContent = plCount ? String(plCount) : "—";
    if (el.modalStatLiked) el.modalStatLiked.textContent = likedCount ? likedCount.toLocaleString() : "—";
    el.loginQrPane.style.display = "none";
    el.loginProfilePane.style.display = "block";
  } else {
    el.accountName.textContent = "登录";
    el.accountAvatar.textContent = "云";
    el.loginQrPane.style.display = "block";
    el.loginProfilePane.style.display = "none";
  }
}

async function fetchAccount(refresh = false) {
  try {
    const data = await apiJson(`/api/account?refresh=${refresh ? "1" : "0"}`);
    state.account = { loggedIn: !!data.loggedIn, profile: data.profile || null };
    if (data.stats) state.accountStats = { ...state.accountStats, ...data.stats };
    renderAccountUI();
  } catch {}
}

function stopQrPolling() {
  if (state.qrPollTimer) { clearInterval(state.qrPollTimer); state.qrPollTimer = null; }
}

async function startQrLogin() {
  stopQrPolling();
  el.qrFrame.innerHTML = `<span class="qr-spinner" aria-hidden="true"></span>`;
  el.qrStatus.textContent = "正在生成二维码…";
  try {
    const res = await apiJson("/api/login/qr/create", { method: "POST" });
    state.qrKey = res.key;
    el.qrFrame.innerHTML = `<img src="${res.qrImg}" alt="网易云登录二维码" />`;
    el.qrStatus.textContent = "等待扫码…";
    state.qrPollTimer = setInterval(pollQrStatus, 1800);
  } catch {
    el.qrFrame.innerHTML = `<span style="color:#666;font-size:12px;">获取失败</span>`;
    el.qrStatus.textContent = "生成失败，请点击刷新";
  }
}

async function pollQrStatus() {
  if (!state.qrKey || !el.accountModal.classList.contains("open")) return stopQrPolling();
  try {
    const res = await apiJson(`/api/login/qr/check?key=${encodeURIComponent(state.qrKey)}`);
    const code = Number(res.code);
    if (code === 800) { el.qrStatus.textContent = "二维码已过期，请刷新"; stopQrPolling(); }
    else if (code === 801) el.qrStatus.textContent = "请用手机网易云扫码…";
    else if (code === 802) el.qrStatus.textContent = "已扫码，请在手机确认";
    else if (code === 803) {
      stopQrPolling();
      state.account = { loggedIn: true, profile: res.profile || null };
      renderAccountUI();
      closeAccountModal();
      showToast("已登录网易云音乐");
      await Promise.all([fetchAccount(false), loadHome(), loadSidebarPlaylists()]);
    }
  } catch {}
}

function openAccountModal() {
  renderAccountUI();
  el.accountModal.classList.add("open");
  el.accountModal.setAttribute("aria-hidden", "false");
  if (!state.account.loggedIn) startQrLogin();
}
function closeAccountModal() {
  stopQrPolling();
  el.accountModal.classList.remove("open");
  el.accountModal.setAttribute("aria-hidden", "true");
}

// ---------- Home / Sidebar / Playlists / Search (Event Delegation — 1 listener per list) ----------
function renderPlaylistCards(container, playlists) {
  if (!playlists.length) {
    container.innerHTML = `<div class="empty-state">暂无歌单</div>`;
    return;
  }
  container.innerHTML = playlists
    .map(
      (pl) => `
      <div class="pl-card" data-pl-id="${pl.id}" title="${escHtml(pl.name)}">
        <div class="pl-cover-wrap">
          <img src="${proxyImg(pl.coverUrl)}" loading="lazy" decoding="async" alt="" />
          <span class="pl-play-badge"><svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M8 5.5v13l10.5-6.5L8 5.5z"/></svg></span>
        </div>
        <div class="pl-name">${escHtml(pl.name)}</div>
        <div class="pl-meta">${escHtml(pl.creator || `${pl.trackCount || 0} 首精选`)}</div>
      </div>`
    )
    .join("");
  if (!delegatedContainers.has(container)) {
    delegatedContainers.add(container);
    container.addEventListener("click", (e) => {
      const badge = e.target.closest(".pl-play-badge");
      const card = e.target.closest(".pl-card");
      if (!card) return;
      const pid = Number(card.dataset.plId);
      if (badge) {
        e.stopPropagation();
        playPlaylistDirect(pid);
        return;
      }
      openPlaylist(pid);
    });
  }
}

async function playPlaylistDirect(plId) {
  try {
    showToast("正在载入歌单…", 1000);
    const data = await apiJson(`/api/playlist/detail?id=${plId}&limit=160`);
    if (data?.songs?.length) replaceQueueAndPlay(data.songs, 0, false);
  } catch {
    showToast("载入歌单失败");
  }
}

function trackTables() {
  return [el.homeDailyList, el.dailyTrackList, el.playlistDetailWrap.querySelector(".track-table"),
    el.searchResultsWrap.querySelector(".track-table")];
}

function syncActiveTrackRows() {
  const activeId = currentTrack()?.id || null;
  for (const table of trackTables()) {
    const binding = boundSongsByContainer.get(table);
    if (!binding || binding.activeId === activeId) continue;
    for (const row of binding.rows.get(binding.activeId) || []) row.classList.remove("is-current");
    for (const row of binding.rows.get(activeId) || []) row.classList.add("is-current");
    binding.activeId = activeId;
  }
}

function syncLikeButtons(songId, liked) {
  if (state.dailyListDirty) {
    for (const song of state.homeDailySongs) {
      if (song.id === songId) song.liked = liked;
    }
  }
  for (const table of trackTables()) {
    const binding = boundSongsByContainer.get(table);
    for (const row of binding?.rows.get(songId) || []) {
      binding.songs[row.dataset.idx].liked = liked;
      row.querySelector(".tr-like-btn").classList.toggle("liked", !!liked);
    }
  }
}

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
    const art = t.coverUrl ? [{ src: proxyImg(t.coverUrl), sizes: "512x512", type: "image/jpeg" }] : [];
    navigator.mediaSession.metadata = new MediaMetadata({ title: t.title, artist: t.artist, album: t.album || "", artwork: art });
    navigator.mediaSession.playbackState = state.isPlaying ? "playing" : "paused";
  } catch {}
}

function renderTrackRows(container, songs) {
  if (!songs.length) {
    boundSongsByContainer.delete(container);
    container.innerHTML = `<div class="empty-state">暂无歌曲</div>`;
    return;
  }
  const activeId = currentTrack()?.id || null;
  container.innerHTML = songs
    .map(
      (s, i) => `
      <div class="track-row ${s.id && s.id === activeId ? "is-current" : ""}" data-idx="${i}">
        <span class="tr-idx">${String(i + 1).padStart(2, "0")}</span>
        <img class="tr-cover" src="${proxyImg(s.coverThumb || s.coverUrl)}" loading="lazy" decoding="async" alt="" />
        <div class="tr-main">
          <div class="tr-title">${escHtml(s.title)}${s.isVip ? `<span class="vip-chip">VIP</span>` : ""}</div>
          <div class="tr-artist">${escHtml(s.artist)}</div>
        </div>
        <div class="tr-album">${escHtml(s.album || "")}</div>
        <div class="tr-dur">${formatTime(s.duration)}</div>
        <button class="tr-like-btn ${s.liked ? "liked" : ""}" data-like-id="${s.id}" title="喜欢">
          <svg viewBox="0 0 24 24" width="14" height="14"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>
        </button>
      </div>`
    )
    .join("");
  const rows = new Map();
  const children = container.children;
  songs.forEach(({ id }, i) => {
    if (!id) return;
    if (!rows.has(id)) rows.set(id, []);
    rows.get(id).push(children[i]);
  });
  boundSongsByContainer.set(container, { songs, rows, activeId });
  if (!delegatedContainers.has(container)) {
    delegatedContainers.add(container);
    container.addEventListener("click", async (e) => {
      const likeBtn = e.target.closest(".tr-like-btn");
      if (likeBtn) {
        e.stopPropagation();
        const sid = Number(likeBtn.dataset.likeId);
        const next = !likeBtn.classList.contains("liked");
        if (await toggleLikeSong(sid, next)) likeBtn.classList.toggle("liked", next);
        return;
      }
      const row = e.target.closest(".track-row");
      if (!row) return;
      const list = boundSongsByContainer.get(container)?.songs;
      if (!list) return;
      const idx = Number(row.dataset.idx);
      const clicked = list[idx];
      // Smart UX: clicking the currently active track toggles play/pause instead of restarting!
      if (clicked?.id && clicked.id === currentTrack()?.id) {
        setPlaying(!state.isPlaying);
        return;
      }
      replaceQueueAndPlay(list, idx, false);
    });
  }
}

function applyHomeLayout(layout) {
  const selected = Array.from(el.homeLayouts).find(btn => btn.dataset.layout === layout) || el.homeLayouts[0];
  settings.homeLayout = selected.dataset.layout;
  el.viewHome.dataset.layout = settings.homeLayout;
  el.homeLayouts.forEach(btn => btn.setAttribute("aria-pressed", String(btn === selected)));
}

function renderPendingLibraryView() {
  if (state.appView === "daily" && state.dailyListDirty) {
    renderTrackRows(el.dailyTrackList, state.homeDailySongs);
    state.dailyListDirty = false;
  } else if (state.appView === "allPlaylists" && state.allPlaylistsDirty) {
    renderPlaylistCards(el.allPlaylistsGrid, state.homePlaylists);
    state.allPlaylistsDirty = false;
  }
}

async function loadHome() {
  try {
    const data = await apiJson("/api/home");
    state.homePlaylists = data.playlists || [];
    state.homeDailySongs = data.dailySongs || [];
    el.homeDailyTitle.textContent = data.dailyTitle || "热门单曲";
    el.dailyViewTitle.textContent = data.dailyTitle || "每日推荐";
    renderPlaylistCards(el.homePlaylistsGrid, state.homePlaylists.slice(0, 10));
    renderTrackRows(el.homeDailyList, state.homeDailySongs.slice(0, 12));
    state.dailyListDirty = true;
    state.allPlaylistsDirty = true;
    boundSongsByContainer.delete(el.dailyTrackList);
    renderPendingLibraryView();
    if (!state.account.loggedIn) renderSidebarPlaylistItems(state.homePlaylists.slice(0, 10));
  } catch {
    el.homePlaylistsGrid.innerHTML = `<div class="empty-state">加载失败，请检查网络</div>`;
    el.homeDailyList.innerHTML = `<div class="empty-state">暂时无法加载歌曲</div>`;
  }
}

function renderSidebarPlaylistItems(list) {
  if (!list.length) {
    el.sidebarPlaylists.innerHTML = `<div class="sidebar-hint">登录后显示你的歌单</div>`;
    return;
  }
  el.sidebarPlaylists.innerHTML = list
    .map(
      (pl) => `
      <button class="side-pl-btn ${pl.id === state.activePlaylistId ? "active" : ""}" data-pl-id="${pl.id}" title="${escHtml(pl.name)}">
        <img src="${proxyImg(pl.coverUrl)}" loading="lazy" decoding="async" alt="" />
        <span>${escHtml(pl.name)}</span>
      </button>`
    )
    .join("");
  if (!delegatedContainers.has(el.sidebarPlaylists)) {
    delegatedContainers.add(el.sidebarPlaylists);
    el.sidebarPlaylists.addEventListener("click", (e) => {
      const btn = e.target.closest(".side-pl-btn");
      if (btn) openPlaylist(Number(btn.dataset.plId));
    });
  }
}

async function loadSidebarPlaylists() {
  if (!state.account.loggedIn) {
    renderSidebarPlaylistItems(state.homePlaylists.slice(0, 10));
    return;
  }
  try {
    const data = await apiJson("/api/user/playlists");
    state.userPlaylists = data.playlists || [];
    if (data.stats) state.accountStats = { ...state.accountStats, ...data.stats };
    renderSidebarPlaylistItems(state.userPlaylists);
    if (el.accountModal.classList.contains("open")) renderAccountUI();
  } catch {}
}

async function openPlaylist(plId) {
  const token = ++state.playlistReqToken;
  state.activePlaylistId = plId;
  switchAppView("playlist");
  el.sidebarPlaylists.querySelectorAll(".side-pl-btn").forEach((b) => {
    b.classList.toggle("active", Number(b.dataset.plId) === plId);
  });
  el.playlistDetailWrap.innerHTML = `<div class="empty-state">正在加载歌单…</div>`;
  try {
    const data = await apiJson(`/api/playlist/detail?id=${plId}&limit=160`);
    if (token !== state.playlistReqToken) return;
    const pl = data.playlist || {};
    const songs = data.songs || [];
    el.playlistDetailWrap.innerHTML = `
      <div class="pl-detail-header">
        <img class="pl-detail-cover" src="${proxyImg(pl.coverUrl)}" decoding="async" alt="" />
        <div class="pl-detail-meta">
          <h2>${escHtml(pl.name || "歌单")}</h2>
          <p>${escHtml(pl.description || `${pl.creator || "网易云"} · ${songs.length} 首歌曲`)}</p>
          <button class="section-action-btn primary" id="plPlayAllBtn">播放全部 (${songs.length})</button>
        </div>
      </div>
      <div class="track-table" id="plDetailTracks"></div>
    `;
    document.getElementById("plPlayAllBtn")?.addEventListener("click", () => {
      if (songs.length) replaceQueueAndPlay(songs, 0, true);
    });
    renderTrackRows(document.getElementById("plDetailTracks"), songs);
  } catch {
    if (token === state.playlistReqToken) el.playlistDetailWrap.innerHTML = `<div class="empty-state">加载歌单失败</div>`;
  }
}

async function runSearch(keyword) {
  const kw = (keyword || "").trim();
  if (!kw) return;
  const token = ++state.searchReqToken;
  state.searchQuery = kw;
  switchAppView("search");
  el.searchTitle.textContent = `搜索 “${kw}”`;
  el.searchResultsWrap.innerHTML = `<div class="empty-state">搜索中…</div>`;
  try {
    const data = await apiJson(`/api/search?q=${encodeURIComponent(kw)}&type=${state.searchType}&limit=30`);
    if (token !== state.searchReqToken) return;
    const wrap = document.createElement("div");
    wrap.className = state.searchType === 1000 ? "playlist-grid" : "track-table";
    el.searchResultsWrap.innerHTML = "";
    el.searchResultsWrap.appendChild(wrap);
    if (state.searchType === 1000) renderPlaylistCards(wrap, data.playlists || []);
    else renderTrackRows(wrap, data.songs || []);
  } catch {
    if (token === state.searchReqToken) el.searchResultsWrap.innerHTML = `<div class="empty-state">搜索失败</div>`;
  }
}

// ---------- Playback ----------
function revokeOldLocalUrls() {
  for (let i = 0; i < queue.length; i++) {
    const t = queue[i];
    if (t?.isLocal && typeof t.localUrl === "string" && t.localUrl.startsWith("blob:")) {
      try { URL.revokeObjectURL(t.localUrl); } catch {}
    }
  }
}
function replaceQueueAndPlay(songs, startIdx = 0, showImmersive = false) {
  if (!songs?.length) return;
  revokeOldLocalUrls();
  queue.length = 0;
  songs.forEach((s) => queue.push({ ...s }));
  state.queueDirty = true;
  playTrackAt(startIdx, true);
  if (showImmersive) openImmersive("lyrics");
}

async function toggleLikeSong(songId, nextLike) {
  if (!songId) return false;
  if (!state.account.loggedIn) { showToast("请先扫码登录"); openAccountModal(); return false; }
  try {
    const res = await apiJson("/api/song/like", { method: "POST", body: JSON.stringify({ id: songId, like: nextLike }) });
    if (res.ok) {
      queue.forEach((t) => { if (t.id === songId) t.liked = nextLike; });
      if (state.accountStats.likedCount || nextLike) {
        state.accountStats.likedCount = Math.max(0, (state.accountStats.likedCount || 0) + (nextLike ? 1 : -1));
      }
      syncLikeButtons(songId, nextLike);
      if (currentTrack()?.id === songId) syncHeartUI(nextLike, true);
      showToast(nextLike ? "已加入我喜欢的音乐" : "已取消喜欢");
      return true;
    }
    showToast(res.error || "操作失败");
  } catch {}
  return false;
}

function syncHeartUI(liked, animate = false) {
  el.heartBtn.classList.toggle("liked", !!liked);
  el.miniHeartBtn.classList.toggle("liked", !!liked);
  if (animate && liked) {
    el.heartBtn.classList.remove("pop");
    void el.heartBtn.offsetWidth;
    el.heartBtn.classList.add("pop");
  }
}

async function loadTrackLyrics(track, signal) {
  const pending = track.lyrics;
  const data = await apiJson(`/api/song/lyrics?id=${track.id}`, { signal }).catch(() => null);
  // A manually imported LRC takes precedence over an outstanding request.
  if (signal.aborted || track.lyrics !== pending) return;
  if (data?.lines?.length) {
    track.lyrics = data.lines;
    state.currentLyricsSource = data.source || "LRC 同步";
    state.currentHasYrc = !!data.hasWordTiming;
  } else {
    const text = data?.source || "纯音乐 · 尽情享受旋律";
    track.lyrics = [{ start: 0, end: track.duration || 180, text, trans: "", words: [{ t: text, s: 0, e: 4 }] }];
    state.currentLyricsSource = "纯音乐";
    state.currentHasYrc = false;
  }
  state.downloadedLyrics = track.lyrics;
  updateLyricChip();
  buildLyricsDom();
}

async function loadTrackComments(track, signal) {
  const data = await apiJson(`/api/song/comments?id=${track.id}&limit=25`, { signal }).catch(() => null);
  if (signal.aborted) return;
  state.currentCommentsTotal = data?.total || 0;
  state.currentComments = [...(data?.hotComments || []), ...(data?.comments || [])];
  state.commentsDirty = true;
  if (state.immersiveOpen && state.playerSubView === "comments") renderComments();
}

async function playTrackAt(index, autoplay = true, startOffsetSec = 0) {
  if (!queue.length) return;
  state.trackRequests?.abort();
  // The backend caches network lyrics. Keep imported LRC and demo lyrics
  // on their tracks, but don't retain a second copy of every streamed song.
  const previous = currentTrack();
  if (state.downloadedLyrics && previous?.lyrics === state.downloadedLyrics) previous.lyrics = [];
  state.downloadedLyrics = null;
  state.trackRequests = null;
  state.trackLoading = false;
  state.trackIndex = ((index % queue.length) + queue.length) % queue.length;
  const track = currentTrack();
  const token = ++state.playRequestToken;

  state.currentTime = startOffsetSec > 0 ? startOffsetSec : 0;
  state.lastFrameTime = performance.now();
  state.duration = track.duration || 180;
  state.activeLineIndex = 0;
  state.wheelPos = 0;
  state.wheelVel = 0;
  state.userScrollOffset = 0;
  state.isUserScrolling = false;
  clearTimeout(state.userScrollTimer);
  clearTimeout(state.prefetchTimer);
  el.syncBackBtn.classList.remove("visible");
  state.lastLyricRenderKey = "";
  state.currentComments = [];
  state.currentCommentsTotal = 0;
  state.commentsDirty = true;
  state.audioRetriedNocache = false;
  state.trackPlayable = true;
  state.trackPlayError = "";
  state.trackCached = false;
  if (state.immersiveOpen && state.playerSubView === "comments") renderComments();
  if (state.immersiveOpen && state.playerSubView === "queue") renderQueue();
  updateProgressUI(state.duration, true);
  el.qualityBadge.textContent = AUDIO_LEVEL_LABELS[settings.audioLevel] || "标准";
  el.qualityBadge.classList.remove("is-cached");

  el.songTitle.textContent = track.title;
  el.songArtist.textContent = `${track.artist}${track.album ? " · " + track.album : ""}`;
  el.miniTitle.textContent = track.title;
  el.miniArtist.textContent = track.artist;
  syncHeartUI(track.liked);
  syncActiveTrackRows();
  loadCoverArtwork(track);
  savePlaybackSnapshot();

  if (track.isLocal && track.localUrl) {
    state.currentLyricsSource = track.lyrics?.length ? "本地 LRC" : "本地音频";
    state.currentHasYrc = false;
    updateLyricChip();
    buildLyricsDom();
    audio.useLocalAudio(track.localUrl, startOffsetSec);
    setPlaying(autoplay);
    return;
  }
  if (track.source === "demo") {
    state.currentLyricsSource = "示例逐词";
    state.currentHasYrc = true;
    updateLyricChip();
    buildLyricsDom();
    audio.useDemoSynth();
    setPlaying(autoplay);
    return;
  }

  // Keep pause/seek responsive while resolving the URL. Never advance the
  // new track's clock from the previous media element or the demo synth.
  audio.stop();
  audio.clearLocalAudio();
  state.trackLoading = true;
  state.trackRequests = new AbortController();
  const { signal } = state.trackRequests;
  const level = encodeURIComponent(settings.audioLevel);
  const urlRequest = apiJson(`/api/song/url?id=${track.id}&level=${level}`, { signal }).catch(() => null);
  setPlaying(autoplay);
  el.lyricSourceChip.textContent = "加载中…";
  el.lyricSourceChip.classList.remove("yrc");
  track.lyrics = [];
  buildLyricsDom();

  void loadTrackLyrics(track, signal);
  void loadTrackComments(track, signal);
  const urlRes = await urlRequest;
  if (token !== state.playRequestToken) return;
  state.trackLoading = false;

  if (urlRes?.ok && (urlRes.cached || urlRes.url)) {
    state.trackPlayable = true;
    state.trackPlayError = "";
    state.trackCached = !!urlRes.cached;
    const qs = urlRes.cached
      ? `id=${track.id}&level=${level}`
      : `id=${track.id}&level=${level}&url=${encodeURIComponent(urlRes.url)}`;
    audio.useLocalAudio(`/api/proxy/audio?${qs}`, state.currentTime);
    if (urlRes.isTrial) showToast("当前为试听片段（受官方会员/版权限制）", 2400);
    const baseQ = urlRes.level === "hires" ? "Hi-Res" : urlRes.br >= 700000 ? "无损 FLAC" : urlRes.br >= 256000 ? "极高 320k" : "标准 128k";
    el.qualityBadge.textContent = urlRes.cached ? `已缓存 · ${baseQ}` : baseQ;
    el.qualityBadge.classList.toggle("is-cached", !!urlRes.cached);
    setPlaying(state.isPlaying);
    // Quietly prefetch next track's lyrics, URL & cover 4s later
    if (state.clientConfig.preloadNext && queue.length > 1) {
      const nextIdx = (state.trackIndex + 1) % queue.length;
      const nxt = queue[nextIdx];
      if (nxt?.source === "netease" && nxt.id) {
        state.prefetchTimer = setTimeout(() => {
          apiJson("/api/song/prefetch", {
            method: "POST",
            body: JSON.stringify({ id: nxt.id, level: settings.audioLevel, coverUrl: nxt.coverUrl || "" }),
          }).catch(() => {});
        }, 4000);
      }
    }
  } else {
    state.trackPlayable = false;
    state.trackPlayError = urlRes?.error || "暂无播放权限";
    state.trackCached = false;
    audio.clearLocalAudio();
    setPlaying(false);
    showToast(state.trackPlayError, 2600);
  }
  updateProgressUI(state.duration, true);
}

function updateLyricChip() {
  el.lyricSourceChip.textContent = state.currentLyricsSource;
  el.lyricSourceChip.classList.toggle("yrc", state.currentHasYrc);
}

function setPlaying(val) {
  if (val && !state.trackPlayable && currentTrack()?.source !== "demo" && !currentTrack()?.isLocal) {
    showToast(state.trackPlayError || "当前歌曲暂无播放权限，请切换其他歌曲");
    val = false;
  }
  state.isPlaying = val;
  el.immersiveOverlay.classList.toggle("is-playing", val);
  document.documentElement.classList.toggle("is-app-playing", !!val);
  el.miniIconPlay.style.display = val ? "none" : "block";
  el.miniIconPause.style.display = val ? "block" : "none";
  state.vizWasIdle = false;
  if (!val) { audio.stop(); savePlaybackSnapshot(); }
  else if (!state.trackLoading) { audio.setVolume(state.muted ? 0 : state.volume); audio.start(); }
  updateMediaSession();
  syncTrayInfo();
  wakeLoop();
}

function nextTrack() {
  if (!queue.length) return;
  if (state.shuffle && queue.length > 1) {
    let n = state.trackIndex;
    while (n === state.trackIndex) n = Math.floor(Math.random() * queue.length);
    playTrackAt(n, true);
  } else playTrackAt(state.trackIndex + 1, true);
}
function prevTrack() {
  if (state.currentTime > 3) seekTo(0, false);
  else playTrackAt(state.trackIndex - 1, true);
}

function seekTo(sec, toast = true, flash = toast) {
  const dur = audio.usingLocalFile && isFinite(audio.audioEl.duration) ? audio.audioEl.duration : (currentTrack().duration || 180);
  const target = clamp(sec, 0, Math.max(1, dur - 0.1));
  state.currentTime = target;
  state.lastFrameTime = performance.now();
  if (audio.usingLocalFile) audio.seekLocal(target);
  state.userScrollOffset = 0;
  state.isUserScrolling = false;
  el.syncBackBtn.classList.remove("visible");
  const idx = findActiveLineIndex(target);
  state.activeLineIndex = idx;
  // Let the wheel glide smoothly when close; only jump near target on very long seeks (>5 lines)
  if (Math.abs(idx - state.wheelPos) > 5.5) {
    state.wheelPos = idx + (state.wheelPos < idx ? -2.2 : 2.2);
    state.wheelVel = 0;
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
    if (el.dockProgressKnob) el.dockProgressKnob.style.setProperty("--knob-x", `${(ratio * state.cachedDockTrackWidth - 5).toFixed(1)}px`);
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

// ---------- Fixed Circular Arc Lyrics Wheel (O(1)/O(log n) lookup + Split Dirty-Checked Updates) ----------
function findActiveLineIndex(t) {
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

function buildLyricsDom() {
  const lines = currentTrack()?.lyrics || [];
  state.lyricsDirty = !state.immersiveOpen || state.playerSubView !== "lyrics";
  if (el.lyricsWheel.firstChild) el.lyricsWheel.replaceChildren();
  lyricNodes = [];
  lyricRenderCache = [];
  wordNodesByLine = [];
  wordStates = [];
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

  // Single DocumentFragment insertion (1 DOM mutation instead of 100+!)
  const frag = document.createDocumentFragment();
  lines.forEach((line, idx) => {
    const isCredit = !!(line.isCredit || CLIENT_CREDIT_RE.test(line.text || ""));
    const node = document.createElement("div");
    node.className = isCredit ? "lyric-line is-culled is-credit" : "lyric-line is-culled";
    node.dataset.index = String(idx);

    const textDiv = document.createElement("div");
    textDiv.className = "lyric-text";
    const wNodes = [];
    const words = line.words?.length ? line.words : [{ t: line.text, s: line.start, e: line.end }];
    for (let wi = 0; wi < words.length; wi++) {
      const sp = document.createElement("span");
      sp.className = "lyric-word";
      sp.textContent = words[wi].t;
      textDiv.appendChild(sp);
      wNodes.push(sp);
    }
    node.appendChild(textDiv);

    if (line.trans) {
      const tr = document.createElement("div");
      tr.className = "lyric-trans";
      tr.textContent = line.trans;
      node.appendChild(tr);
    }

    const badge = document.createElement("span");
    badge.className = "lyric-time-badge";
    badge.textContent = formatTime(line.start);
    node.appendChild(badge);

    frag.appendChild(node);
    lyricNodes.push(node);
    lyricRenderCache.push({ culled: true, tx: "", op: "", fl: "", z: "", act: null, pst: null });
    wordNodesByLine.push(wNodes);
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
      seekTo(ln.start, true, true);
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
  if (!force && state.lastActiveWordsLine === activeIdx && state.currentTime >= state.lastActiveWordsTime) {
    if (state.currentTime < state.nextWordTime || nowMs - state.lastWordsDrawMs < 33 ||
        state.currentTime - state.lastActiveWordsTime < 0.012) return;
  }
  state.lastWordsDrawMs = nowMs;
  state.lastActiveWordsTime = state.currentTime;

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
        pNode.style.removeProperty("--wp-solid");
        pNode.style.removeProperty("--wp-fade");
        // Keep lifted words floating up when moving forward; reset only on rewind or lift-off
        if (keepLifted && wasLit) pNode.style.transform = "translateY(-2.6px)";
        else pNode.style.transform = "";
      }
    }
    state.lastActiveWordsLine = activeIdx;
    wordStates = new Array(wordNodesByLine[activeIdx]?.length || 0).fill("");
  }

  const wNodes = wordNodesByLine[activeIdx];
  if (!wNodes?.length) return;
  const line = lines[activeIdx];
  const words = line.words?.length ? line.words : [{ t: line.text, s: line.start, e: line.end }];
  const t = state.currentTime;
  const doHighlight = settings.wordHighlight;
  const doLift = settings.wordLift;
  state.nextWordTime = Infinity;

  for (let wi = 0; wi < wNodes.length; wi++) {
    const sp = wNodes[wi];
    const w = words[wi];
    if (!doHighlight) {
      if (wordStates[wi] !== "w") {
        wordStates[wi] = "w";
        sp.classList.add("sung");
        sp.classList.remove("singing");
        sp.style.transform = "";
      }
      continue;
    }
    if (t >= w.e) {
      const tag = doLift ? "g1" : "g0";
      if (wordStates[wi] !== tag) {
        wordStates[wi] = tag;
        sp.classList.add("sung");
        sp.classList.remove("singing");
        sp.style.removeProperty("--wp-solid");
        sp.style.removeProperty("--wp-fade");
        // Stay floated up permanently once sung — never drop back down!
        sp.style.transform = doLift ? "translateY(-2.6px)" : "";
      }
    } else if (t >= w.s) {
      state.nextWordTime = t;
      const p = clamp((t - w.s) / Math.max(0.05, w.e - w.s), 0, 1);
      const q = Math.round(p * 116);
      const tag = `s${q}|${doLift ? 1 : 0}`;
      if (wordStates[wi] !== tag) {
        wordStates[wi] = tag;
        if (!sp.classList.contains("singing")) {
          sp.classList.add("singing");
          sp.classList.remove("sung");
        }
        sp.style.setProperty("--wp-solid", `${Math.max(0, q - 16)}%`);
        sp.style.setProperty("--wp-fade", `${Math.min(116, q)}%`);
        // Monotonic ease-out float-up (0 -> -2.6px) quantized to 0.1px steps with zero bounce-down!
        sp.style.transform = doLift ? `translateY(${(-Math.round(26 * (1 - Math.pow(1 - p, 2.4))) * 0.1).toFixed(1)}px)` : "";
      }
    } else {
      state.nextWordTime = Math.min(state.nextWordTime, w.s);
      if (wordStates[wi] === "u") continue;
      wordStates[wi] = "u";
      sp.classList.remove("sung", "singing");
      sp.style.removeProperty("--wp-solid");
      sp.style.removeProperty("--wp-fade");
      sp.style.transform = "";
    }
  }
}

function updateLyricsLayout(force = false) {
  updateWheelPositions(force);
  updateActiveLineWords(force);
}

// ---------- Queue & Comments ----------
function renderQueue() {
  if (!state.queueDirty) {
    const prev = state.renderedQueueIndex;
    if (prev === state.trackIndex) return;
    const rows = el.queueList.children;
    const oldRow = rows[prev], newRow = rows[state.trackIndex];
    if (oldRow && newRow) {
      oldRow.classList.remove("active");
      oldRow.querySelector(".qi-num").textContent = String(prev + 1).padStart(2, "0");
      newRow.classList.add("active");
      newRow.querySelector(".qi-num").innerHTML = '<span class="qi-eq"><i></i><i></i><i></i></span>';
      state.renderedQueueIndex = state.trackIndex;
      return;
    }
  }
  state.renderedQueueIndex = state.trackIndex;
  state.queueDirty = false;
  el.queueCount.textContent = `${queue.length} 首歌曲`;
  el.queueList.innerHTML = queue
    .map((t, i) => `<div class="queue-item ${i === state.trackIndex ? "active" : ""}" data-q-idx="${i}"><div class="qi-left"><span class="qi-num">${i === state.trackIndex ? `<span class="qi-eq"><i></i><i></i><i></i></span>` : String(i + 1).padStart(2, "0")}</span><div class="qi-meta"><div class="qi-title">${escHtml(t.title)}</div><div class="qi-artist">${escHtml(t.artist)}</div></div></div><span class="qi-dur">${formatTime(t.duration)}</span></div>`)
    .join("");
  if (!delegatedContainers.has(el.queueList)) {
    delegatedContainers.add(el.queueList);
    el.queueList.addEventListener("click", (e) => {
      const it = e.target.closest(".queue-item");
      if (!it) return;
      const idx = Number(it.dataset.qIdx);
      if (idx === state.trackIndex) setPlaying(!state.isPlaying);
      else playTrackAt(idx, true);
    });
  }
}

function renderComments() {
  state.commentsDirty = false;
  const list = state.currentComments || [];
  el.commentCount.textContent = state.currentCommentsTotal ? `${state.currentCommentsTotal.toLocaleString()} 条评论` : "暂无评论";
  if (!list.length) { el.commentsList.innerHTML = `<div class="empty-state">播放网易云歌曲后显示热评。</div>`; return; }
  el.commentsList.innerHTML = list
    .map((c) => `<div class="comment-card"><div class="comment-avatar">${c.avatar ? `<img src="${proxyImg(c.avatar)}" loading="lazy" decoding="async" alt="" />` : escHtml(c.user[0])}</div><div class="comment-body"><div class="comment-head"><span class="comment-user">${escHtml(c.user)}</span><span class="comment-time">${escHtml(c.time)} · ${c.likes} 赞</span></div><p class="comment-text">${escHtml(c.text)}</p></div></div>`)
    .join("");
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

// ---------- Pure-GPU CSS Ambient Fluid Palette Updater (0 canvas draws, 0Hz once converged!) ----------
function renderBackground(nowMs, force = false) {
  if (!force && state.paletteConverged) return;
  if (!force && nowMs - state.lastBgDrawMs < 40) return;
  state.lastBgDrawMs = nowMs;

  let maxDiff = 0;
  for (let i = 0; i < 4; i++) {
    const cur = state.currentPalette[i];
    const tgt = state.targetPalette[i];
    for (let c = 0; c < 3; c++) {
      const diff = tgt[c] - cur[c];
      const ad = diff < 0 ? -diff : diff;
      if (ad > maxDiff) maxDiff = ad;
      cur[c] = ad < 0.35 ? tgt[c] : cur[c] + diff * 0.14;
    }
  }
  state.paletteConverged = maxDiff < 0.35;

  const theme = settings.theme;
  const bri = theme === "light" ? 1.38 : (theme === "glass" ? settings.bgBrightness * 1.15 : settings.bgBrightness);
  const tintKey = `${theme}|${bri.toFixed(2)}|${state.paletteConverged ? 1 : 0}`;
  if (state.paletteConverged && state.cachedBgTintKey === tintKey && !force) return;

  const sat = theme === "light" ? 0.95 : (theme === "glass" ? 1.55 : 1.25);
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
  const root = document.documentElement.style;
  root.setProperty("--bg-c0", `rgb(${c0})`);
  root.setProperty("--bg-c1", `rgba(${c1}, 0.82)`);
  root.setProperty("--bg-c2", `rgba(${c2}, 0.8)`);
  root.setProperty("--bg-c3", `rgba(${c3}, 0.78)`);
  root.setProperty("--bg-c1-soft", `rgba(${c1}, 0.28)`);
  root.setProperty("--bg-c2-soft", `rgba(${c2}, 0.26)`);
  root.setProperty("--bg-c3-soft", `rgba(${c3}, 0.24)`);
  if (state.paletteConverged) {
    state.cachedBgTintKey = tintKey;
    state.cachedBgTint = [c0, c1, c2, c3];
  }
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

// ---------- Settings (Split Fast Paths: zero layout reflow when dragging glow/blur/arc sliders!) ----------
function applySettings(persist = true, scope = "all") {
  if (persist) saveSettings();
  const root = document.documentElement.style;

  if (scope === "visual") {
    root.setProperty("--bg-brightness", String(settings.bgBrightness));
    state.cachedBgTintKey = "";
    updateLyricGlowVars();
    el.valGlowIntensity.textContent = `${Math.round(settings.glowIntensity * 100)}%`;
    el.valBlurStrength.textContent = `${Math.round(settings.blurStrength * 100)}%`;
    el.valArcCurve.textContent = Number(settings.arcCurve).toFixed(2);
    el.valBgBrightness.textContent = `${Math.round(settings.bgBrightness * 100)}%`;
    if (el.qlpGlowIntensity) el.qlpGlowIntensity.value = settings.glowIntensity;
    if (el.optGlowIntensity) el.optGlowIntensity.value = settings.glowIntensity;
    if (el.optBlurStrength) el.optBlurStrength.value = settings.blurStrength;
    if (el.optArcCurve) el.optArcCurve.value = settings.arcCurve;
    if (el.optBgBrightness) el.optBgBrightness.value = settings.bgBrightness;
    syncAllRangeFills();
    el.qlpPresetBtns.forEach((b) => b.classList.toggle("active", b.dataset.qlpPreset === settings.lyricStyle));
    el.presetBtns.forEach((b) => b.classList.toggle("active", b.dataset.preset === settings.lyricStyle));
    state.lastWheelKey = "";
    renderBackground(performance.now(), true);
    updateWheelPositions(true);
    wakeLoop();
    return;
  }

  if (scope === "layout") {
    root.setProperty("--lyric-font-size", `${settings.fontSize}px`);
    root.setProperty("--lyric-letter-spacing", `${settings.letterSpacing}em`);
    root.setProperty("--lyric-trans-size", `${settings.transSize}px`);
    el.optFontSize.value = settings.fontSize; el.valFontSize.textContent = `${settings.fontSize}px`;
    el.optLetterSpacing.value = settings.letterSpacing; el.valLetterSpacing.textContent = `${settings.letterSpacing}em`;
    el.optTransSize.value = settings.transSize; el.valTransSize.textContent = `${settings.transSize}px`;
    el.optLineSpacing.value = settings.lineSpacing; el.valLineSpacing.textContent = `${Math.round(settings.lineSpacing * 100)}%`;
    if (el.qlpFontSize) { el.qlpFontSize.value = settings.fontSize; el.qlpValFontSize.textContent = `${settings.fontSize}px`; }
    if (el.qlpLetterSpacing) { el.qlpLetterSpacing.value = settings.letterSpacing; el.qlpValLetterSpacing.textContent = `${settings.letterSpacing}em`; }
    if (el.qlpLineSpacing) { el.qlpLineSpacing.value = settings.lineSpacing; el.qlpValLineSpacing.textContent = `${Math.round(settings.lineSpacing * 100)}%`; }
    syncAllRangeFills();
    el.qlpPresetBtns.forEach((b) => b.classList.toggle("active", b.dataset.qlpPreset === settings.lyricStyle));
    el.presetBtns.forEach((b) => b.classList.toggle("active", b.dataset.preset === settings.lyricStyle));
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
  root.setProperty("--lyric-font-size", `${settings.fontSize}px`);
  root.setProperty("--lyric-letter-spacing", `${settings.letterSpacing}em`);
  root.setProperty("--lyric-font-weight", settings.fontWeight);
  root.setProperty("--lyric-trans-size", `${settings.transSize}px`);
  root.setProperty("--bg-brightness", String(settings.bgBrightness));
  state.cachedBgTintKey = "";
  updateLyricGlowVars();

  el.lyricsStage.classList.toggle("align-center", settings.lyricAlign === "center");
  el.lyricsStage.classList.toggle("hide-trans", !settings.showTrans);
  el.lyricsStage.classList.toggle("flat-mode", settings.motionMode === "flat");
  el.lyricsStage.classList.toggle("no-glow", !settings.glowEnabled);
  el.lyricsStage.classList.toggle("whole-line-mode", !settings.wordHighlight);
  el.lyricsStage.classList.toggle("hide-hover-time", !settings.showHoverTime);
  const showOrbit = settings.motionMode === "circular" && settings.showOrbit && settings.lyricAlign !== "center";
  el.orbitRing.classList.toggle("hidden", !showOrbit);
  el.orbitIndicator.classList.toggle("hidden", !showOrbit);
  el.modeLabel.textContent = settings.motionMode === "circular" ? "圆弧轮盘" : "平面平滑";
  el.modeToggleBtn.classList.toggle("active", settings.motionMode === "circular");
  el.transToggleBtn.classList.toggle("active", settings.showTrans);
  el.artworkWrap.classList.toggle("vinyl-mode", settings.coverStyle === "vinyl");
  el.vinylToggleBtn.classList.toggle("active", settings.coverStyle === "vinyl");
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
  el.rowArcCurve.classList.toggle("disabled", settings.motionMode === "flat");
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
  el.qlpToggleBtns.forEach((b) => b.classList.toggle("active", !!settings[b.dataset.qlpToggle]));
  el.qlpPresetBtns.forEach((b) => b.classList.toggle("active", b.dataset.qlpPreset === settings.lyricStyle));
  el.presetBtns.forEach((b) => b.classList.toggle("active", b.dataset.preset === settings.lyricStyle));
  syncAllRangeFills();

  if (!settings.wordLift || !settings.wordHighlight) {
    for (let li = 0; li < wordNodesByLine.length; li++) {
      const wn = wordNodesByLine[li];
      for (let wi = 0; wi < wn.length; wi++) {
        if (wn[wi].style.transform) wn[wi].style.transform = "";
      }
    }
  }

  el.miniSegs.forEach((seg) => {
    const key = seg.dataset.setting;
    seg.querySelectorAll("button").forEach((b) => b.classList.toggle("active", b.dataset.val === String(settings[key])));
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

// Wheel motion stays on every display frame. Once settled, use the earliest
// visible change (including the same 80 ms line lead as findActiveLineIndex).
function lyricFrameDelay(now, lines) {
  let delay = state.lastProgDrawMs + 100 - now;
  if (!state.vizHidden) {
    delay = Math.min(delay, state.lastVizDrawMs + (document.hasFocus() ? 40 : 120) - now);
  }
  const next = lines?.[state.activeLineIndex + 1];
  const msPerSec = 1000 / (Number(settings.playbackRate) || 1);
  if (next) delay = Math.min(delay, (next.start - 0.08 - state.currentTime) * msPerSec);
  if (settings.wordHighlight && lines?.length) {
    const word = (state.nextWordTime - state.currentTime) * msPerSec;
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
      if (state.currentTime >= dur) { if (state.repeat) nextTrack(); else setPlaying(false); }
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
}

function toggleSettings(force) {
  state.settingsOpen = typeof force === "boolean" ? force : !state.settingsOpen;
  if (state.settingsOpen && state.quickPanelOpen) toggleQuickPanel(false);
  el.settingsDrawer.classList.toggle("open", state.settingsOpen);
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
  if (state.settingsOpen) refreshClientConfig();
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
  if (el.optCacheAudio) el.optCacheAudio.checked = state.clientConfig.cacheAudio !== false;
  if (el.optCacheImages) el.optCacheImages.checked = state.clientConfig.cacheImages !== false;
  if (el.optCacheLyrics) el.optCacheLyrics.checked = state.clientConfig.cacheLyrics !== false;
  if (el.optPreloadNext) el.optPreloadNext.checked = state.clientConfig.preloadNext !== false;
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

function parseLrcClient(text) {
  const out = [];
  const re = /\[(\d{1,3}):(\d{2})(?:\.(\d{1,3}))?\]/g;
  text.split(/\r?\n/).forEach((raw) => {
    const line = raw.trim();
    const tags = [...line.matchAll(re)];
    if (!tags.length) return;
    const content = line.replace(re, "").trim();
    if (!content) return;
    tags.forEach((m) => out.push({ start: Number(m[1]) * 60 + Number(m[2]) + (m[3] ? Number(m[3]) / 10 ** m[3].length : 0), text: content }));
  });
  out.sort((a, b) => a.start - b.start);
  return out.map((item, i) => {
    const end = out[i + 1] ? out[i + 1].start : item.start + 4.5;
    const parts = item.text.match(/[A-Za-z0-9'’-]+\s*|\S\s*/g) || [item.text];
    const step = Math.max(0.08, (end - item.start) / Math.max(1, parts.length));
    return { start: item.start, end, text: item.text, trans: "", words: parts.map((tok, j) => ({ t: tok, s: item.start + j * step, e: item.start + (j + 1) * step })) };
  });
}

// ---------- Events ----------
function bindEvents() {
  // Sidebar navigation
  el.navItems.forEach((b) => b.addEventListener("click", () => switchAppView(b.dataset.appView)));
  el.roamNavBtn.addEventListener("click", () => {
    if (state.homeDailySongs.length) {
      const shuffled = [...state.homeDailySongs].sort(() => Math.random() - 0.5);
      replaceQueueAndPlay(shuffled, 0, true);
      showToast("已开启私人漫游");
    } else openImmersive("lyrics");
  });
  el.likedNavBtn.addEventListener("click", async () => {
    if (!state.account.loggedIn) { showToast("登录后同步我喜欢的音乐"); return openAccountModal(); }
    if (!state.userPlaylists.length) await loadSidebarPlaylists();
    const likedPl = state.userPlaylists.find((p) => p.specialType === 5) || state.userPlaylists[0];
    if (likedPl) openPlaylist(likedPl.id);
  });

  el.sidebarSearchForm.addEventListener("submit", (e) => { e.preventDefault(); runSearch(el.sidebarSearchInput.value); });
  el.searchTabBtns.forEach((b) => b.addEventListener("click", () => {
    state.searchType = Number(b.dataset.searchType);
    el.searchTabBtns.forEach((x) => x.classList.toggle("active", x === b));
    if (state.searchQuery) runSearch(state.searchQuery);
  }));

  // Keep the same lists, queue and playback position when changing layouts.
  el.homeLayouts.forEach(btn => btn.addEventListener("click", () => {
    applyHomeLayout(btn.dataset.layout);
    saveSettings();
  }));
  el.homeRoamBtn.addEventListener("click", () => el.roamNavBtn.click());
  el.homeDailyBtn.addEventListener("click", () => switchAppView("daily"));
  el.viewAllPlaylistsBtn.addEventListener("click", () => switchAppView("allPlaylists"));
  el.backHomeFromAllBtn.addEventListener("click", () => switchAppView("home"));
  el.playAllDailyBtn.addEventListener("click", () => { if (state.homeDailySongs.length) replaceQueueAndPlay(state.homeDailySongs, 0, false); });
  el.dailyPlayAllBtn.addEventListener("click", () => { if (state.homeDailySongs.length) replaceQueueAndPlay(state.homeDailySongs, 0, true); });

  // Account
  el.accountBtn.addEventListener("click", openAccountModal);
  el.loginModalClose.addEventListener("click", closeAccountModal);
  el.accountModal.addEventListener("click", (e) => { if (e.target === el.accountModal) closeAccountModal(); });
  el.refreshQrBtn.addEventListener("click", startQrLogin);
  el.syncAccountBtn.addEventListener("click", async () => {
    if (el.syncAccountBtn.disabled) return;
    el.syncAccountBtn.disabled = true;
    const orig = el.syncAccountBtn.textContent;
    el.syncAccountBtn.textContent = "正在同步…";
    try {
      await fetchAccount(true);
      await Promise.all([loadHome(), loadSidebarPlaylists()]);
      showToast("已刷新歌单与红心");
    } finally {
      el.syncAccountBtn.disabled = false;
      el.syncAccountBtn.textContent = orig;
    }
  });
  el.logoutBtn.addEventListener("click", async () => {
    await apiJson("/api/logout", { method: "POST" });
    state.account = { loggedIn: false, profile: null };
    state.userPlaylists = [];
    renderAccountUI();
    closeAccountModal();
    await loadHome();
    showToast("已退出登录");
  });

  // Dock player
  el.dockOpenPlayerBtn.addEventListener("click", () => openImmersive("lyrics"));
  el.miniLyricsBtn.addEventListener("click", () => openImmersive("lyrics"));
  el.miniCommentsBtn.addEventListener("click", () => openImmersive("comments"));
  el.miniQueueBtn.addEventListener("click", () => openImmersive("queue"));
  el.miniPlayBtn.addEventListener("click", () => setPlaying(!state.isPlaying));
  el.miniPrevBtn.addEventListener("click", prevTrack);
  el.miniNextBtn.addEventListener("click", nextTrack);
  el.miniShuffleBtn.addEventListener("click", () => { state.shuffle = !state.shuffle; el.miniShuffleBtn.classList.toggle("active", state.shuffle); el.shuffleBtn.classList.toggle("active", state.shuffle); });
  el.miniRepeatBtn.addEventListener("click", () => { state.repeat = !state.repeat; el.miniRepeatBtn.classList.toggle("active", state.repeat); el.repeatBtn.classList.toggle("active", state.repeat); });
  el.miniHeartBtn.addEventListener("click", () => { const t = currentTrack(); if (t?.id) toggleLikeSong(t.id, !t.liked); });

  // Immersive Overlay
  el.immBackBtn.addEventListener("click", closeImmersive);
  el.subViewLyricsBtn.addEventListener("click", () => switchPlayerSubView("lyrics"));
  el.subViewQueueBtn.addEventListener("click", () => switchPlayerSubView("queue"));
  el.subViewCommentsBtn.addEventListener("click", () => switchPlayerSubView("comments"));
  el.playBtn.addEventListener("click", () => setPlaying(!state.isPlaying));
  el.prevBtn.addEventListener("click", prevTrack);
  el.nextBtn.addEventListener("click", nextTrack);
  el.shuffleBtn.addEventListener("click", () => { state.shuffle = !state.shuffle; el.shuffleBtn.classList.toggle("active", state.shuffle); el.miniShuffleBtn.classList.toggle("active", state.shuffle); });
  el.repeatBtn.addEventListener("click", () => { state.repeat = !state.repeat; el.repeatBtn.classList.toggle("active", state.repeat); el.miniRepeatBtn.classList.toggle("active", state.repeat); });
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
    audio.setVolume(state.muted ? 0 : state.volume);
    syncMuteUI();
  };
  el.muteBtn.addEventListener("click", toggleMute);
  el.dockMuteBtn.addEventListener("click", toggleMute);

  // Utility chips
  el.modeToggleBtn.addEventListener("click", () => { settings.motionMode = settings.motionMode === "circular" ? "flat" : "circular"; applySettings(); });
  el.transToggleBtn.addEventListener("click", () => { settings.showTrans = !settings.showTrans; applySettings(); });
  el.vinylToggleBtn.addEventListener("click", () => { settings.coverStyle = settings.coverStyle === "vinyl" ? "cover" : "vinyl"; applySettings(); });
  el.artworkWrap.addEventListener("click", (e) => { if (!e.target.closest("#qualityBadge")) { settings.coverStyle = settings.coverStyle === "vinyl" ? "cover" : "vinyl"; applySettings(); } });
  el.qualityBadge.addEventListener("click", () => {
    const i = AUDIO_LEVEL_ORDER.indexOf(settings.audioLevel);
    settings.audioLevel = AUDIO_LEVEL_ORDER[(i + 1) % AUDIO_LEVEL_ORDER.length];
    applySettings();
    showToast(`音质：${AUDIO_LEVEL_LABELS[settings.audioLevel]}（下首/重播生效）`);
  });
  el.speedTag.addEventListener("click", () => { const i = SPEEDS.indexOf(Number(settings.playbackRate) || 1); settings.playbackRate = String(SPEEDS[(i + 1) % SPEEDS.length]); applySettings(); });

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
    const maxLen = Math.max(1, currentTrack().lyrics?.length || 1);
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
    const maxLen = Math.max(1, currentTrack().lyrics?.length || 1);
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

  // Local import
  el.importAudioBtn.addEventListener("click", () => el.audioFileInput.click());
  el.audioFileInput.addEventListener("change", (e) => {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (!f) return;
    queue.push({ id: 0, title: f.name.replace(/\.[^.]+$/, ""), artist: "本地导入", album: "本地文件", duration: 180, isLocal: true, localUrl: URL.createObjectURL(f), source: "local", lyrics: [] });
    state.queueDirty = true;
    playTrackAt(queue.length - 1, true);
  });
  el.importLrcBtn.addEventListener("click", () => el.lrcFileInput.click());
  el.lrcFileInput.addEventListener("change", async (e) => {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (!f) return;
    const token = state.playRequestToken;
    const parsed = parseLrcClient(await f.text());
    if (token !== state.playRequestToken) return;
    if (parsed.length) { currentTrack().lyrics = parsed; state.currentLyricsSource = "导入 LRC"; state.currentHasYrc = false; updateLyricChip(); buildLyricsDom(); showToast(`已加载 ${parsed.length} 行歌词`); }
  });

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
    Object.assign(settings, DEFAULT_SETTINGS);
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
    el.drawerPanes.forEach((p) => p.classList.toggle("active", p.dataset.settingsPane === id));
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
  el.optPreloadNext?.addEventListener("change", () => updateClientConfig({ preloadNext: el.optPreloadNext.checked }));
  el.optRememberPlayback?.addEventListener("change", () => updateClientConfig({ rememberPlayback: el.optRememberPlayback.checked }));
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

  const bindRange = (n, k, fl = true, scope = "visual") => n?.addEventListener("input", () => { settings[k] = fl ? parseFloat(n.value) : parseInt(n.value, 10); state.activePreset = ""; applySettings(true, scope); });
  const bindCheck = (n, k) => n?.addEventListener("change", () => { settings[k] = n.checked; state.activePreset = ""; applySettings(); });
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
    settings[seg.dataset.setting] = b.dataset.val;
    if (seg.dataset.setting === "motionMode" || seg.dataset.setting === "lyricAlign" || seg.dataset.setting === "glowColorMode") state.activePreset = "";
    applySettings();
  })));

  // Native Win32 zero-lag window dragging (replaces pywebview's slow JS mousemove IPC!)
  const isInteractiveDragHit = (target) => !!target?.closest?.("button, input, textarea, a, .win-controls, .segmented-control, .imm-back-btn, .icon-chrome-btn, .sidebar-search");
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
    try {
      const t = currentTrack();
      if (state.clientConfig.rememberPlayback && t && !t.isLocal) {
        localStorage.setItem(PLAYBACK_KEY, JSON.stringify({
          track: { id: t.id, title: t.title, artist: t.artist, album: t.album, coverUrl: t.coverUrl, coverThumb: t.coverThumb, duration: t.duration, fee: t.fee, isVip: t.isVip, liked: t.liked, source: t.source },
          time: Math.floor(state.currentTime || 0),
          volume: state.volume, muted: state.muted, shuffle: state.shuffle, repeat: state.repeat,
        }));
      }
    } catch {}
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
    if (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA") return;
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
  audio.onLocalEnded = () => { if (state.repeat) nextTrack(); else setPlaying(false); };
  audio.onLocalError = async () => {
    const t = currentTrack();
    const token = state.playRequestToken;
    if (t?.id && !state.audioRetriedNocache && t.source === "netease") {
      state.audioRetriedNocache = true;
      const curPos = state.currentTime;
      try {
        const res = await apiJson(`/api/song/url?id=${t.id}&level=${encodeURIComponent(settings.audioLevel)}&nocache=1`, { signal: state.trackRequests?.signal });
        if (token !== state.playRequestToken) return;
        if (t === currentTrack() && res?.ok && res.url) {
          audio.useLocalAudio(`/api/proxy/audio?id=${t.id}&level=${encodeURIComponent(settings.audioLevel)}&url=${encodeURIComponent(res.url)}`, curPos);
          if (state.isPlaying) audio.start();
          return;
        }
      } catch {}
    }
    if (token === state.playRequestToken) {
      setPlaying(false);
      showToast("音频加载失败或链接已过期", 2400);
    }
  };
}

async function init() {
  document.documentElement.setAttribute("data-perf", "balanced");
  el.immersiveOverlay.classList.add("in-lyrics");
  const tx = barTranslate(state.volume);
  el.volFill.style.transform = tx;
  el.dockVolFill.style.transform = tx;
  el.repeatBtn.classList.add("active");
  el.miniRepeatBtn.classList.add("active");
  syncMuteUI();
  applyHomeLayout(settings.homeLayout);
  applySettings(false);
  bindEvents();
  refreshTrackMetrics();
  drawProceduralCover(currentTrack());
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
  // Restore last played track & position cleanly (paused, ready to press Space!)
  if (state.clientConfig.rememberPlayback && !state.playRequestToken && !state.isPlaying && !state.currentTime) {
    try {
      const raw = localStorage.getItem(PLAYBACK_KEY);
      if (raw) {
        const snap = JSON.parse(raw);
        if (typeof snap.volume === "number") {
          state.volume = clamp(snap.volume, 0, 1);
          state.muted = !!snap.muted;
          const vtx = barTranslate(state.muted ? 0 : state.volume);
          el.volFill.style.transform = vtx;
          el.dockVolFill.style.transform = vtx;
          audio.setVolume(state.muted ? 0 : state.volume);
          syncMuteUI();
        }
        if (typeof snap.shuffle === "boolean") {
          state.shuffle = snap.shuffle;
          el.shuffleBtn.classList.toggle("active", state.shuffle);
          el.miniShuffleBtn.classList.toggle("active", state.shuffle);
        }
        if (typeof snap.repeat === "boolean") {
          state.repeat = snap.repeat;
          el.repeatBtn.classList.toggle("active", state.repeat);
          el.miniRepeatBtn.classList.toggle("active", state.repeat);
        }
        if (snap.track?.id && snap.track.source === "netease") {
          queue.unshift({ ...snap.track, lyrics: [] });
          state.queueDirty = true;
          playTrackAt(0, false, Number(snap.time || 0));
        }
      }
    } catch {}
  }
}

init();
