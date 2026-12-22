/* Apple Music / Liquid Glass inspired NetEase Cloud Music immersive player
 * Now with:
 * - Dark / Light Ceramic / Ultra-clear Frosted Glass themes
 * - Up Next Queue (play, reorder, import local audio & .lrc lyrics!)
 * - Rotating Vinyl Disc mode with animated tonearm
 * - Live Web Audio spectrum visualizer
 * - Playback speed (0.75x - 1.5x), sleep timer countdown, quality badge cycle, fullscreen (F)
 * - 3D circular arc lyric wheel + silky word-by-word highlight + click-to-seek
 * - Full real-time Liquid Glass Settings Drawer persisted in localStorage
 */

const SETTINGS_STORAGE_KEY = "apple-netease-player-settings-v2";
const THEMES = ["dark", "light", "glass"];
const THEME_LABELS = { dark: "深色流光", light: "浅色陶瓷", glass: "极致毛玻璃" };
const QUALITIES = ["标准 320k", "无损 FLAC", "Hi-Res Lossless", "杜比全景声"];
const SPEEDS = [0.75, 1.0, 1.25, 1.5];

const DEFAULT_SETTINGS = {
  theme: "dark",
  coverStyle: "cover", // cover | vinyl
  playbackRate: "1",
  sleepMinutes: "0", // 0 | 15 | 30 | track
  showViz: true,
  fontSize: 31,
  letterSpacing: -0.015,
  transSize: 13.5,
  fontWeight: "750",
  lyricAlign: "left",
  showTrans: true,
  glowEnabled: true,
  glowIntensity: 1.0,
  glowColorMode: "white",
  blurEnabled: true,
  blurStrength: 1.0,
  wordHighlight: true,
  wordLift: true,
  motionMode: "circular",
  arcCurve: 0.78,
  lineSpacing: 1.0,
  springFeel: "normal",
  showOrbit: true,
  showHoverTime: true,
  bgAnimated: true,
  bgBrightness: 1.0,
};

const PRESETS = {
  apple: {
    fontSize: 31, letterSpacing: -0.015, transSize: 13.5, fontWeight: "750",
    lyricAlign: "left", showTrans: true, glowEnabled: true, glowIntensity: 1.0,
    glowColorMode: "white", blurEnabled: true, blurStrength: 1.0, wordHighlight: true,
    wordLift: true, motionMode: "circular", arcCurve: 0.78, lineSpacing: 1.0,
    springFeel: "normal", showOrbit: true, bgBrightness: 1.0,
  },
  neon: {
    fontSize: 33, letterSpacing: 0.04, fontWeight: "750", lyricAlign: "left",
    showTrans: true, glowEnabled: true, glowIntensity: 1.85, glowColorMode: "cover",
    blurEnabled: true, blurStrength: 1.25, wordHighlight: true, wordLift: true,
    motionMode: "circular", arcCurve: 1.05, lineSpacing: 1.0, showOrbit: true,
    bgBrightness: 0.92,
  },
  minimal: {
    fontSize: 28, letterSpacing: 0.01, fontWeight: "500", lyricAlign: "left",
    showTrans: true, glowEnabled: false, blurEnabled: true, blurStrength: 0.45,
    wordHighlight: false, wordLift: false, motionMode: "flat", showOrbit: false,
    bgBrightness: 0.85,
  },
  ktv: {
    fontSize: 40, letterSpacing: 0.06, fontWeight: "750", lyricAlign: "center",
    showTrans: false, glowEnabled: true, glowIntensity: 1.45, glowColorMode: "red",
    blurEnabled: true, blurStrength: 0.9, wordHighlight: true, wordLift: true,
    motionMode: "circular", arcCurve: 0.55, lineSpacing: 1.2, showOrbit: false,
  },
};

function loadSavedSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

const settings = loadSavedSettings();
const playlist = DEMO_TRACKS.map((t) => ({ ...t, isLocal: false }));

const state = {
  trackIndex: 0,
  qualityIdx: 2,
  isPlaying: true,
  currentTime: 10.7,
  lastFrameTime: performance.now(),
  activeLineIndex: 2,
  wheelPos: 2,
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
  lastSeekAt: 0,
  activeView: "lyrics",
  settingsOpen: false,
  toastTimer: null,
  sleepEndAt: null,
  // Live Windows SMTC Companion state
  smtcEnabled: true,
  smtcActive: false,
  smtcTrackKey: "",
  smtcCanSeek: false,
  smtcCoverVersion: -1,
  smtcLastPollMs: 0,
  smtcLyricsKey: "",
  shuffle: false,
  repeat: true,
  volume: 0.68,
  muted: false,
  synthEnabled: true,
  frozenBgTime: 0,
  currentPalette: playlist[0].palette.map(hexToRgb),
  targetPalette: playlist[0].palette.map(hexToRgb),
};

const audio = new PlayerAudioEngine();

const el = {
  playerWindow: document.getElementById("playerWindow"),
  bgCanvas: document.getElementById("bgCanvas"),
  coverCanvas: document.getElementById("coverCanvas"),
  vizCanvas: document.getElementById("vizCanvas"),
  artworkWrap: document.getElementById("artworkWrap"),
  artworkGlow: document.getElementById("artworkGlow"),
  qualityBadge: document.getElementById("qualityBadge"),
  vinylToggleBtn: document.getElementById("vinylToggleBtn"),
  trackCounter: document.getElementById("trackCounter"),
  trackAlbumTop: document.getElementById("trackAlbumTop"),
  trackSwitcherBtn: document.getElementById("trackSwitcherBtn"),
  smtcPill: document.getElementById("smtcPill"),
  smtcLabel: document.getElementById("smtcLabel"),
  sleepBadge: document.getElementById("sleepBadge"),
  songTitle: document.getElementById("songTitle"),
  songArtist: document.getElementById("songArtist"),
  heartBtn: document.getElementById("heartBtn"),
  progressTrack: document.getElementById("progressTrack"),
  progressFill: document.getElementById("progressFill"),
  timeCurrent: document.getElementById("timeCurrent"),
  timeRemain: document.getElementById("timeRemain"),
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
  synthToggleBtn: document.getElementById("synthToggleBtn"),
  synthLabel: document.getElementById("synthLabel"),
  quickSettingsBtn: document.getElementById("quickSettingsBtn"),
  themeBtn: document.getElementById("themeBtn"),
  fullscreenBtn: document.getElementById("fullscreenBtn"),
  settingsBtn: document.getElementById("settingsBtn"),
  settingsDrawer: document.getElementById("settingsDrawer"),
  settingsCloseBtn: document.getElementById("settingsCloseBtn"),
  resetSettingsBtn: document.getElementById("resetSettingsBtn"),
  themeCards: document.querySelectorAll(".theme-card"),
  presetBtns: document.querySelectorAll(".preset-btn"),
  segControl: document.querySelector(".segmented-control"),
  segBtns: document.querySelectorAll(".seg-btn"),
  lyricsView: document.getElementById("lyricsView"),
  queueView: document.getElementById("queueView"),
  commentsView: document.getElementById("commentsView"),
  lyricsStage: document.getElementById("lyricsStage"),
  lyricsWheel: document.getElementById("lyricsWheel"),
  orbitRing: document.getElementById("orbitRing"),
  orbitIndicator: document.getElementById("orbitIndicator"),
  syncBackBtn: document.getElementById("syncBackBtn"),
  queueCount: document.getElementById("queueCount"),
  queueList: document.getElementById("queueList"),
  importAudioBtn: document.getElementById("importAudioBtn"),
  importLrcBtn: document.getElementById("importLrcBtn"),
  audioFileInput: document.getElementById("audioFileInput"),
  lrcFileInput: document.getElementById("lrcFileInput"),
  seekToast: document.getElementById("seekToast"),
  hintText: document.getElementById("hintText"),
  commentCount: document.getElementById("commentCount"),
  commentsList: document.getElementById("commentsList"),
  commentForm: document.getElementById("commentForm"),
  commentInput: document.getElementById("commentInput"),
  trackDots: document.getElementById("trackDots"),
  // Settings inputs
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
};

const bgCtx = el.bgCanvas.getContext("2d");
const vizCtx = el.vizCanvas.getContext("2d");
let lyricNodes = [];
let wordNodesByLine = [];

// ---------- Helpers ----------
function hexToRgb(hex) {
  const clean = hex.replace("#", "");
  const num = parseInt(clean, 16);
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}
function lerp(a, b, t) { return a + (b - a) * t; }
function clamp(v, min, max) { return Math.max(min, Math.min(max, v)); }
function formatTime(sec) {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${r.toString().padStart(2, "0")}`;
}
// ---------- Windows SMTC Live Companion Bridge ----------
let smtcLiveTrack = null;

function extractPaletteFromImage(img) {
  try {
    const c = document.createElement("canvas");
    c.width = 24;
    c.height = 24;
    const ctx = c.getContext("2d");
    ctx.drawImage(img, 0, 0, 24, 24);
    const data = ctx.getImageData(0, 0, 24, 24).data;
    const buckets = [];
    for (let i = 0; i < data.length; i += 16) {
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const max = Math.max(r, g, b), min = Math.min(r, g, b);
      const sat = max === 0 ? 0 : (max - min) / max;
      const lum = (r + g + b) / 3;
      if (lum > 22 && lum < 235) {
        buckets.push({ r, g, b, score: sat * 1.4 + (1 - Math.abs(lum - 110) / 140) * 0.6 });
      }
    }
    buckets.sort((a, b) => b.score - a.score);
    const pick = (idx, fallback) => buckets[Math.min(idx, Math.max(0, buckets.length - 1))] || fallback;
    const p1 = pick(0, { r: 30, g: 78, b: 137 });
    const p2 = pick(Math.floor(buckets.length * 0.28), { r: 185, g: 112, b: 86 });
    const p3 = pick(Math.floor(buckets.length * 0.62), { r: 62, g: 48, b: 96 });
    const darkBase = [Math.max(10, Math.round(p1.r * 0.28)), Math.max(12, Math.round(p1.g * 0.28)), Math.max(20, Math.round(p1.b * 0.34))];
    return {
      palette: [darkBase, [p1.r, p1.g, p1.b], [p2.r, p2.g, p2.b], [p3.r, p3.g, p3.b]],
      glowColor: `rgba(${p1.r}, ${p1.g}, ${p1.b}, 0.65)`,
    };
  } catch {
    return null;
  }
}

function drawCoverFromUrl(url) {
  const img = new Image();
  img.crossOrigin = "anonymous";
  img.onload = () => {
    const ctx = el.coverCanvas.getContext("2d");
    const W = el.coverCanvas.width;
    const H = el.coverCanvas.height;
    const scale = Math.max(W / img.width, H / img.height);
    const dw = img.width * scale;
    const dh = img.height * scale;
    ctx.clearRect(0, 0, W, H);
    ctx.drawImage(img, (W - dw) / 2, (H - dh) / 2, dw, dh);

    const extracted = extractPaletteFromImage(img);
    if (extracted) {
      state.targetPalette = extracted.palette;
      el.artworkGlow.style.background = extracted.glowColor;
      document.documentElement.style.setProperty("--accent-glow", extracted.glowColor);
      if (smtcLiveTrack) smtcLiveTrack.glowColor = extracted.glowColor;
      applySettings(false);
    }
  };
  img.src = url;
}

function parsePlainLyrics(text, duration) {
  const raw = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!raw.length) return null;
  const step = Math.max(3, (duration || raw.length * 4) / raw.length);
  return raw.map((line, i) => ({
    start: i * step,
    end: (i + 1) * step,
    trans: "",
    words: [[line, i * step, (i + 1) * step]],
  }));
}

async function fetchLyricsForSmtc(title, artist, duration, trackKey) {
  if (state.smtcLyricsKey === trackKey) return;
  state.smtcLyricsKey = trackKey;
  try {
    const params = new URLSearchParams({
      title,
      artist: artist || "",
      duration: String(Math.round(duration || 0)),
    });
    const res = await fetch(`/api/lyrics?${params.toString()}`);
    if (!res.ok) return;
    const data = await res.json();
    if (state.smtcTrackKey !== trackKey || !smtcLiveTrack) return;

    if (data.syncedLyrics) {
      const parsed = parseLrc(data.syncedLyrics, duration || 240);
      if (parsed) {
        smtcLiveTrack.lyrics = parsed;
        buildLyricsDOM(smtcLiveTrack);
        showToast(`已自动匹配歌词 · ${data.source || "LRCLIB"}`);
        return;
      }
    }
    if (data.plainLyrics) {
      const parsed = parsePlainLyrics(data.plainLyrics, duration || 240);
      if (parsed) {
        smtcLiveTrack.lyrics = parsed;
        buildLyricsDOM(smtcLiveTrack);
        return;
      }
    }
    smtcLiveTrack.lyrics = [
      { start: 0, end: 999, trans: "可切到「队列」导入本地 .lrc 歌词文件", words: [["暂未匹配到联网歌词", 0, 3]] },
    ];
    buildLyricsDOM(smtcLiveTrack);
  } catch {
    // Silent fallback
  }
}

async function sendSmtcControl(action, position = null) {
  try {
    const body = position !== null ? { action, position } : { action };
    await fetch("/api/smtc/control", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {}
}

async function pollSmtc() {
  if (!state.smtcEnabled) return;
  try {
    const res = await fetch("/api/smtc/state", { cache: "no-store" });
    if (!res.ok) return;
    const data = await res.json();

    if (!data.connected || !data.title) {
      el.smtcPill.classList.remove("connected");
      el.smtcLabel.textContent = data.watcherRunning ? "SMTC 等待播放" : "SMTC 待机";
      if (state.smtcActive) {
        state.smtcActive = false;
        state.smtcTrackKey = "";
        smtcLiveTrack = null;
        loadTrack(state.trackIndex, false);
      }
      return;
    }

    // Active media session detected!
    el.smtcPill.classList.add("connected");
    el.smtcLabel.textContent = data.isNetease ? "已联动网易云" : "已联动系统媒体";
    state.smtcCanSeek = !!data.canSeek;

    const enteringSmtc = !state.smtcActive;
    const trackChanged = data.trackKey !== state.smtcTrackKey;

    if (enteringSmtc || trackChanged) {
      state.smtcActive = true;
      state.smtcTrackKey = data.trackKey;
      audio.stop(); // Silence built-in demo synth while real client plays

      const dur = data.duration && data.duration > 1 ? data.duration : 240;
      smtcLiveTrack = {
        id: "smtc-live",
        title: data.title,
        artist: data.artist || "未知歌手",
        album: data.album || (data.isNetease ? "网易云音乐" : "系统媒体"),
        duration: dur,
        liked: false,
        commentTotal: "—",
        coverTheme: "smtc",
        glowColor: "rgba(96, 175, 255, 0.55)",
        palette: ["#102a43", "#1d4e89", "#d9825b", "#3a2d5c"],
        lyrics: [
          { start: 0, end: 999, trans: "正在从开放歌词源匹配同步歌词…", words: [[`${data.title}`, 0, 2.5]] },
        ],
        comments: [
          {
            user: "SMTC 联动提示",
            time: "实时",
            likes: 0,
            liked: false,
            color: "linear-gradient(135deg,#22c55e,#0ea5e9)",
            text: "当前正通过 Windows 官方媒体接口同步网易云音乐。歌单与真实评论请直接在官方客户端查看；本窗口提供沉浸歌词与控制。",
          },
        ],
      };

      el.songTitle.textContent = smtcLiveTrack.title;
      el.songArtist.textContent = `${smtcLiveTrack.artist} · ${smtcLiveTrack.album}`;
      el.trackCounter.textContent = "LIVE";
      el.trackAlbumTop.textContent = data.isNetease ? "网易云实时同步" : "系统媒体同步";
      state.currentTime = Math.max(0, data.position || 0);
      state.wheelPos = 0;
      state.wheelVel = 0;
      state.userScrollOffset = 0;
      state.isUserScrolling = false;
      buildLyricsDOM(smtcLiveTrack);
      renderComments(smtcLiveTrack);
      updateProgressUI();

      if (data.hasCover) {
        state.smtcCoverVersion = data.coverVersion;
        drawCoverFromUrl(`/api/smtc/cover?v=${data.coverVersion}&t=${Date.now()}`);
      } else {
        drawCoverArt("rain-city");
      }

      fetchLyricsForSmtc(data.title, data.artist, dur, data.trackKey);
    } else if (data.hasCover && data.coverVersion !== state.smtcCoverVersion) {
      state.smtcCoverVersion = data.coverVersion;
      drawCoverFromUrl(`/api/smtc/cover?v=${data.coverVersion}&t=${Date.now()}`);
    }

    // Sync play/pause & drift-corrected timeline
    const shouldPlay = !!data.isPlaying;
    if (state.isPlaying !== shouldPlay) {
      state.isPlaying = shouldPlay;
      el.playerWindow.classList.toggle("is-playing", shouldPlay);
      audio.playing = shouldPlay;
    }

    if (smtcLiveTrack && data.duration && data.duration > 1) {
      smtcLiveTrack.duration = data.duration;
    }
    if (typeof data.position === "number" && data.position >= 0) {
      const drift = Math.abs(state.currentTime - data.position);
      if (drift > 1.8 || !shouldPlay) {
        state.currentTime = data.position;
        updateProgressUI();
      }
    }
  } catch {
    el.smtcPill.classList.remove("connected");
    el.smtcLabel.textContent = "SMTC 离线";
  }
}

function currentTrack() {
  if (state.smtcActive && smtcLiveTrack) return smtcLiveTrack;
  return playlist[state.trackIndex];
}

function showToast(text) {
  el.seekToast.textContent = text;
  el.seekToast.classList.add("visible");
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => el.seekToast.classList.remove("visible"), 1500);
}

// ---------- LRC Parser ----------
function parseLrc(text, fallbackDuration = 240) {
  const lines = [];
  const regex = /\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]/g;
  for (const rawLine of text.split(/\r?\n/)) {
    const times = [];
    let m;
    regex.lastIndex = 0;
    while ((m = regex.exec(rawLine)) !== null) {
      const min = parseInt(m[1], 10);
      const sec = parseInt(m[2], 10);
      const ms = m[3] ? parseInt(m[3].padEnd(3, "0"), 10) : 0;
      times.push(min * 60 + sec + ms / 1000);
    }
    const content = rawLine.replace(regex, "").trim();
    if (!times.length || !content) continue;
    times.forEach((t) => lines.push({ start: t, content }));
  }
  lines.sort((a, b) => a.start - b.start);
  if (!lines.length) return null;

  return lines.map((item, idx) => {
    const nextStart = idx < lines.length - 1 ? lines[idx + 1].start : Math.max(item.start + 4.5, fallbackDuration);
    const dur = Math.max(1.2, nextStart - item.start);
    const chars = Array.from(item.content);
    const step = dur / Math.max(1, chars.length);
    const words = chars.map((ch, ci) => [ch, item.start + ci * step, item.start + (ci + 1) * step]);
    return { start: item.start, end: nextStart, trans: "", words };
  });
}

// ---------- Settings ----------
function saveSettings() {
  try { localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings)); } catch {}
}

function computeGlowVars() {
  const track = currentTrack();
  const k = settings.glowIntensity;
  const isLight = settings.theme === "light";
  const alphaMain = clamp((isLight ? 0.36 : 0.56) * k, 0, 0.92).toFixed(2);
  const alphaSung = clamp((isLight ? 0.14 : 0.2) * k, 0, 0.5).toFixed(2);
  const blurMain = (14 * k).toFixed(1);
  const blurSung = (7 * k).toFixed(1);

  let rgb = isLight ? "20, 28, 48" : "255, 255, 255";
  if (settings.glowColorMode === "red") {
    rgb = "255, 59, 92";
  } else if (settings.glowColorMode === "cover") {
    const match = track.glowColor.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
    if (match) rgb = `${match[1]}, ${match[2]}, ${match[3]}`;
  }

  return {
    glowColor: `rgba(${rgb}, ${alphaMain})`,
    sungColor: `rgba(${rgb}, ${alphaSung})`,
    blurMain: `${blurMain}px`,
    blurSung: `${blurSung}px`,
  };
}

function applySettings(shouldSave = true) {
  const root = document.documentElement;
  root.setAttribute("data-theme", settings.theme);
  root.style.setProperty("--lyric-font-size", `${settings.fontSize}px`);
  root.style.setProperty("--lyric-letter-spacing", `${settings.letterSpacing}em`);
  root.style.setProperty("--lyric-font-weight", settings.fontWeight);
  root.style.setProperty("--lyric-trans-size", `${settings.transSize}px`);
  root.style.setProperty("--bg-brightness", settings.bgBrightness);

  const glow = computeGlowVars();
  root.style.setProperty("--lyric-glow-color", glow.glowColor);
  root.style.setProperty("--lyric-glow-blur", glow.blurMain);
  root.style.setProperty("--lyric-sung-glow-color", glow.sungColor);
  root.style.setProperty("--lyric-sung-glow-blur", glow.blurSung);

  const isCircular = settings.motionMode === "circular";
  const showOrbitNow = isCircular && settings.showOrbit && settings.lyricAlign !== "center";
  const isVinyl = settings.coverStyle === "vinyl";

  el.artworkWrap.classList.toggle("vinyl-mode", isVinyl);
  el.vinylToggleBtn.classList.toggle("active", isVinyl);
  el.vizCanvas.classList.toggle("hidden", !settings.showViz);

  el.lyricsStage.classList.toggle("flat-mode", !isCircular);
  el.lyricsStage.classList.toggle("align-center", settings.lyricAlign === "center");
  el.lyricsStage.classList.toggle("no-glow", !settings.glowEnabled);
  el.lyricsStage.classList.toggle("whole-line-mode", !settings.wordHighlight);
  el.lyricsStage.classList.toggle("hide-hover-time", !settings.showHoverTime);
  el.lyricsWheel.classList.toggle("hide-trans", !settings.showTrans);
  el.orbitRing.classList.toggle("hidden", !showOrbitNow);
  el.orbitIndicator.classList.toggle("hidden", !showOrbitNow);

  el.modeToggleBtn.classList.toggle("active", isCircular);
  el.modeLabel.textContent = isCircular ? "圆弧轮盘" : "平面平滑";
  el.transToggleBtn.classList.toggle("active", settings.showTrans);

  const rate = parseFloat(settings.playbackRate) || 1.0;
  audio.setPlaybackRate(rate);
  el.speedTag.textContent = `${rate}x · 空间音频`;

  // Sync theme cards
  el.themeCards.forEach((card) => {
    card.classList.toggle("active", card.dataset.theme === settings.theme);
  });

  // Sync Settings drawer inputs
  el.optShowViz.checked = settings.showViz;
  el.optFontSize.value = settings.fontSize;
  el.valFontSize.textContent = `${settings.fontSize}px`;
  el.optLetterSpacing.value = settings.letterSpacing;
  el.valLetterSpacing.textContent = `${settings.letterSpacing >= 0 ? "+" : ""}${settings.letterSpacing.toFixed(3)}em`;
  el.optTransSize.value = settings.transSize;
  el.valTransSize.textContent = `${settings.transSize}px`;
  el.optShowTrans.checked = settings.showTrans;
  el.optGlowEnabled.checked = settings.glowEnabled;
  el.optGlowIntensity.value = settings.glowIntensity;
  el.valGlowIntensity.textContent = `${Math.round(settings.glowIntensity * 100)}%`;
  el.optBlurEnabled.checked = settings.blurEnabled;
  el.optBlurStrength.value = settings.blurStrength;
  el.valBlurStrength.textContent = `${Math.round(settings.blurStrength * 100)}%`;
  el.optWordHighlight.checked = settings.wordHighlight;
  el.optWordLift.checked = settings.wordLift;
  el.optArcCurve.value = settings.arcCurve;
  el.valArcCurve.textContent = settings.arcCurve.toFixed(2);
  el.optLineSpacing.value = settings.lineSpacing;
  el.valLineSpacing.textContent = `${Math.round(settings.lineSpacing * 100)}%`;
  el.optShowOrbit.checked = settings.showOrbit;
  el.optShowHoverTime.checked = settings.showHoverTime;
  el.optBgAnimated.checked = settings.bgAnimated;
  el.optBgBrightness.value = settings.bgBrightness;
  el.valBgBrightness.textContent = `${Math.round(settings.bgBrightness * 100)}%`;

  el.rowGlowIntensity.classList.toggle("disabled", !settings.glowEnabled);
  el.rowGlowColor.classList.toggle("disabled", !settings.glowEnabled);
  el.rowBlurStrength.classList.toggle("disabled", !settings.blurEnabled);
  el.rowArcCurve.classList.toggle("disabled", !isCircular);

  document.querySelectorAll(".mini-seg").forEach((seg) => {
    const key = seg.dataset.setting;
    seg.querySelectorAll("button").forEach((btn) => {
      btn.classList.toggle("active", String(btn.dataset.val) === String(settings[key]));
    });
  });

  if (shouldSave) saveSettings();
}

function setSleepTimer(val) {
  settings.sleepMinutes = String(val);
  if (val === "0" || val === 0) {
    state.sleepEndAt = null;
    el.sleepBadge.classList.remove("visible");
  } else if (val === "track") {
    state.sleepEndAt = "track";
    el.sleepBadge.textContent = "定时 · 播完当前";
    el.sleepBadge.classList.add("visible");
    showToast("将在播完当前歌曲后暂停");
  } else {
    const mins = parseInt(val, 10);
    state.sleepEndAt = Date.now() + mins * 60 * 1000;
    el.sleepBadge.classList.add("visible");
    showToast(`已设置 ${mins} 分钟后暂停播放`);
  }
  applySettings();
}

function updateSleepBadge() {
  if (!state.sleepEndAt || state.sleepEndAt === "track") return;
  const remainMs = state.sleepEndAt - Date.now();
  if (remainMs <= 0) {
    state.sleepEndAt = null;
    settings.sleepMinutes = "0";
    el.sleepBadge.classList.remove("visible");
    togglePlay(false);
    applySettings();
    showToast("睡眠定时已到，已暂停播放");
    return;
  }
  const secs = Math.ceil(remainMs / 1000);
  el.sleepBadge.textContent = `定时 ${formatTime(secs)}`;
}

function toggleSettings(forceOpen) {
  state.settingsOpen = typeof forceOpen === "boolean" ? forceOpen : !state.settingsOpen;
  el.settingsDrawer.classList.toggle("open", state.settingsOpen);
  el.settingsDrawer.setAttribute("aria-hidden", state.settingsOpen ? "false" : "true");
  el.playerWindow.classList.toggle("settings-open", state.settingsOpen);
  el.settingsBtn.classList.toggle("active", state.settingsOpen);
  el.settingsBtn.setAttribute("aria-expanded", state.settingsOpen ? "true" : "false");
  el.quickSettingsBtn.classList.toggle("active", state.settingsOpen);
}

function toggleFullscreen() {
  el.playerWindow.classList.toggle("is-fullscreen");
  const isFull = el.playerWindow.classList.contains("is-fullscreen");
  showToast(isFull ? "已进入全屏沉浸（按 F 退出）" : "已退出全屏沉浸");
}

// ---------- Fluid Background ----------
function resizeBgCanvas() {
  const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
  const scale = 0.35;
  el.bgCanvas.width = Math.max(320, Math.floor(window.innerWidth * dpr * scale));
  el.bgCanvas.height = Math.max(200, Math.floor(window.innerHeight * dpr * scale));
}

function renderBackground(nowMs) {
  const w = el.bgCanvas.width;
  const h = el.bgCanvas.height;
  if (settings.bgAnimated) state.frozenBgTime = nowMs;
  const t = state.frozenBgTime * 0.00026;

  for (let i = 0; i < 4; i++) {
    for (let c = 0; c < 3; c++) {
      state.currentPalette[i][c] = lerp(state.currentPalette[i][c], state.targetPalette[i][c], 0.035);
    }
  }

  const [c0, c1] = state.currentPalette.map(([r, g, b]) => `rgb(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)})`);
  const [c1a, c2a, c3a] = state.currentPalette.slice(1).map(([r, g, b]) => `rgba(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}, 0.82)`);

  bgCtx.globalCompositeOperation = "source-over";
  bgCtx.fillStyle = c0;
  bgCtx.fillRect(0, 0, w, h);

  const blobs = [
    { x: w * (0.28 + Math.sin(t * 1.1) * 0.16), y: h * (0.25 + Math.cos(t * 0.9) * 0.15), r: Math.max(w, h) * 0.68, color: c1a },
    { x: w * (0.76 + Math.cos(t * 0.82 + 1.4) * 0.16), y: h * (0.64 + Math.sin(t * 1.05 + 0.7) * 0.18), r: Math.max(w, h) * 0.62, color: c2a },
    { x: w * (0.52 + Math.sin(t * 0.7 + 3.1) * 0.2), y: h * (0.82 + Math.cos(t * 0.85 + 2.2) * 0.14), r: Math.max(w, h) * 0.56, color: c3a },
    { x: w * (0.18 + Math.cos(t * 0.65 + 2.4) * 0.12), y: h * (0.75 + Math.sin(t * 0.92 + 1.9) * 0.14), r: Math.max(w, h) * 0.5, color: c1.replace("rgb", "rgba").replace(")", ", 0.55)") },
  ];

  bgCtx.globalCompositeOperation = "screen";
  for (const b of blobs) {
    const grad = bgCtx.createRadialGradient(b.x, b.y, 0, b.x, b.y, b.r);
    grad.addColorStop(0, b.color);
    grad.addColorStop(0.55, b.color.replace(/[\d.]+\)$/, "0.28)"));
    grad.addColorStop(1, "rgba(0,0,0,0)");
    bgCtx.fillStyle = grad;
    bgCtx.fillRect(0, 0, w, h);
  }
  bgCtx.globalCompositeOperation = "source-over";
}

// ---------- Live Audio Visualizer ----------
function renderVisualizer(nowMs) {
  if (!settings.showViz) return;
  const W = el.vizCanvas.width;
  const H = el.vizCanvas.height;
  const bars = 32;
  const levels = audio.getVisualizerLevels(bars, nowMs);
  vizCtx.clearRect(0, 0, W, H);

  const gap = 4;
  const barW = (W - gap * (bars - 1)) / bars;
  const color = getComputedStyle(document.documentElement).getPropertyValue("--viz-color").trim() || "rgba(255,255,255,0.7)";
  vizCtx.fillStyle = color;

  for (let i = 0; i < bars; i++) {
    const bh = Math.max(3, levels[i] * (H - 4));
    const x = i * (barW + gap);
    const y = (H - bh) / 2;
    vizCtx.beginPath();
    vizCtx.roundRect(x, y, barW, bh, 3);
    vizCtx.fill();
  }
}

// ---------- Procedural Album Cover Art ----------
function drawCoverArt(theme) {
  const ctx = el.coverCanvas.getContext("2d");
  const W = el.coverCanvas.width;
  const H = el.coverCanvas.height;
  ctx.clearRect(0, 0, W, H);

  if (theme === "rain-city") {
    const sky = ctx.createLinearGradient(0, 0, 0, H * 0.62);
    sky.addColorStop(0, "#102840"); sky.addColorStop(0.55, "#2b5c8a"); sky.addColorStop(1, "#e89a74");
    ctx.fillStyle = sky; ctx.fillRect(0, 0, W, H);

    const haze = ctx.createRadialGradient(W * 0.5, H * 0.56, 12, W * 0.5, H * 0.56, W * 0.48);
    haze.addColorStop(0, "rgba(255, 210, 170, 0.72)"); haze.addColorStop(1, "rgba(255, 160, 110, 0)");
    ctx.fillStyle = haze; ctx.fillRect(0, 0, W, H);

    const buildings = [
      [0, 0.22, 0.14, 0.4], [0.11, 0.16, 0.12, 0.46], [0.21, 0.28, 0.09, 0.34],
      [0.29, 0.34, 0.08, 0.28], [0.36, 0.42, 0.06, 0.2],
      [0.58, 0.40, 0.06, 0.22], [0.63, 0.32, 0.09, 0.3], [0.71, 0.24, 0.11, 0.38],
      [0.81, 0.14, 0.12, 0.48], [0.90, 0.26, 0.12, 0.36],
    ];
    buildings.forEach(([bx, by, bw, bh], i) => {
      ctx.fillStyle = i % 2 === 0 ? "#121d2d" : "#18263a";
      ctx.fillRect(bx * W, by * H, bw * W, bh * H);
      for (let r = 0; r < 10; r++) {
        for (let c = 0; c < 4; c++) {
          if ((r * 7 + c * 13 + i * 5) % 5 === 0) {
            ctx.fillStyle = (r + c) % 3 === 0 ? "rgba(255, 215, 145, 0.65)" : "rgba(170, 215, 255, 0.42)";
            ctx.fillRect(bx * W + 10 + c * 16, by * H + 18 + r * 22, 5, 8);
          }
        }
      }
    });

    const road = ctx.createLinearGradient(0, H * 0.58, 0, H);
    road.addColorStop(0, "#1c2738"); road.addColorStop(1, "#0a1019");
    ctx.fillStyle = road; ctx.fillRect(0, H * 0.58, W, H * 0.42);

    const reflections = [
      [0.18, 0.65, 24, 180, "rgba(255, 178, 92, 0.32)"], [0.32, 0.62, 18, 165, "rgba(120, 195, 255, 0.26)"],
      [0.48, 0.6, 52, 220, "rgba(255, 195, 145, 0.28)"], [0.66, 0.63, 20, 170, "rgba(255, 105, 120, 0.24)"],
      [0.82, 0.66, 26, 190, "rgba(255, 186, 108, 0.3)"],
    ];
    reflections.forEach(([rx, ry, rw, rh, col]) => {
      const g = ctx.createLinearGradient(rx * W, ry * H, rx * W, ry * H + rh);
      g.addColorStop(0, col); g.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = g; ctx.fillRect(rx * W - rw / 2, ry * H, rw, rh);
    });
    for (let i = 0; i < 16; i++) {
      ctx.beginPath();
      ctx.arc((i * 173 + 60) % W, H * (0.48 + ((i * 41) % 36) / 100), 6 + (i % 5) * 4, 0, Math.PI * 2);
      ctx.fillStyle = i % 3 === 0 ? "rgba(255, 196, 120, 0.35)" : "rgba(135, 205, 255, 0.28)";
      ctx.fill();
    }
  } else if (theme === "sunset-sea") {
    const sky = ctx.createLinearGradient(0, 0, 0, H * 0.62);
    sky.addColorStop(0, "#3b1c40"); sky.addColorStop(0.45, "#a63d52"); sky.addColorStop(0.82, "#f39554"); sky.addColorStop(1, "#ffd79a");
    ctx.fillStyle = sky; ctx.fillRect(0, 0, W, H);
    const sunGrad = ctx.createRadialGradient(W * 0.5, H * 0.52, 10, W * 0.5, H * 0.52, 130);
    sunGrad.addColorStop(0, "rgba(255, 248, 215, 0.96)"); sunGrad.addColorStop(0.45, "rgba(255, 196, 118, 0.85)"); sunGrad.addColorStop(1, "rgba(255, 140, 82, 0)");
    ctx.fillStyle = sunGrad; ctx.fillRect(0, 0, W, H);
    ctx.beginPath(); ctx.arc(W * 0.5, H * 0.53, 86, 0, Math.PI * 2); ctx.fillStyle = "#ffe9bd"; ctx.fill();
    const sea = ctx.createLinearGradient(0, H * 0.58, 0, H);
    sea.addColorStop(0, "#8f3b50"); sea.addColorStop(0.35, "#4f2544"); sea.addColorStop(1, "#1e122c");
    ctx.fillStyle = sea; ctx.fillRect(0, H * 0.58, W, H * 0.42);
    for (let i = 0; i < 28; i++) {
      const rw = 160 - i * 2.2 + Math.sin(i * 1.6) * 28;
      ctx.fillStyle = `rgba(255, 218, 150, ${0.52 - i * 0.015})`;
      ctx.fillRect(W * 0.5 - rw / 2, H * 0.59 + i * 9, rw, 3.2);
    }
  } else if (theme === "mist-forest") {
    const sky = ctx.createLinearGradient(0, 0, 0, H);
    sky.addColorStop(0, "#0b2428"); sky.addColorStop(0.42, "#2e6d68"); sky.addColorStop(0.68, "#a6d6cc"); sky.addColorStop(1, "#0d2624");
    ctx.fillStyle = sky; ctx.fillRect(0, 0, W, H);
    const beam = ctx.createLinearGradient(W * 0.2, 0, W * 0.65, H);
    beam.addColorStop(0, "rgba(220, 255, 240, 0.32)"); beam.addColorStop(1, "rgba(220, 255, 240, 0)");
    ctx.fillStyle = beam;
    ctx.beginPath(); ctx.moveTo(W * 0.16, 0); ctx.lineTo(W * 0.48, 0); ctx.lineTo(W * 0.85, H); ctx.lineTo(W * 0.42, H); ctx.closePath(); ctx.fill();
    [
      { y: 0.48, amp: 58, col: "rgba(31, 82, 78, 0.52)" },
      { y: 0.6, amp: 46, col: "rgba(22, 62, 58, 0.72)" },
      { y: 0.73, amp: 36, col: "rgba(12, 42, 40, 0.92)" },
    ].forEach((layer, idx) => {
      ctx.fillStyle = layer.col;
      ctx.beginPath(); ctx.moveTo(0, H);
      for (let x = 0; x <= W; x += 24) {
        ctx.lineTo(x, H * layer.y + Math.sin(x * 0.011 + idx * 1.8) * layer.amp);
      }
      ctx.lineTo(W, H); ctx.closePath(); ctx.fill();
    });
  } else {
    // Local imported track cover
    const g = ctx.createLinearGradient(0, 0, W, H);
    g.addColorStop(0, "#3a255e"); g.addColorStop(0.55, "#8b2d5a"); g.addColorStop(1, "#e87860");
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = "rgba(255,255,255,0.22)";
    ctx.lineWidth = 4;
    for (let r = 90; r <= 230; r += 45) {
      ctx.beginPath(); ctx.arc(W / 2, H / 2, r, 0, Math.PI * 2); ctx.stroke();
    }
    ctx.fillStyle = "rgba(255,255,255,0.9)";
    ctx.font = "600 42px -apple-system, PingFang SC, sans-serif";
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillText("LOCAL", W / 2, H / 2);
  }
}

// ---------- Seek to Lyric ----------
function seekToLyric(index, line, lineEl) {
  const now = performance.now();
  if (now - state.lastSeekAt < 120) return;
  state.lastSeekAt = now;

  state.currentTime = line.start + 0.04;
  state.activeLineIndex = index;
  state.userScrollOffset = 0;
  state.isUserScrolling = false;
  clearTimeout(state.userScrollTimer);
  el.syncBackBtn.classList.remove("visible");

  audio.lastChordIndex = -1;
  if (state.smtcActive) {
    if (state.smtcCanSeek) {
      sendSmtcControl("seek", state.currentTime);
    } else {
      showToast("已本地定位（官方客户端未开放外部拖拽）");
    }
  } else {
    if (audio.usingLocalFile) audio.seekLocal(state.currentTime);
    if (!state.isPlaying) togglePlay(true);
  }
  updateProgressUI();

  if (lineEl) {
    lineEl.classList.remove("seek-flash");
    void lineEl.offsetWidth;
    lineEl.classList.add("seek-flash");
  }
  const preview = line.words.map((w) => w[0]).join("");
  const shortText = preview.length > 12 ? `${preview.slice(0, 12)}…` : preview;
  showToast(`已跳转至 ${formatTime(line.start)} · ${shortText}`);
}

// ---------- Lyrics DOM & Circular Wheel ----------
function buildLyricsDOM(track) {
  el.lyricsWheel.innerHTML = "";
  lyricNodes = [];
  wordNodesByLine = [];

  track.lyrics.forEach((line, idx) => {
    const lineEl = document.createElement("div");
    lineEl.className = "lyric-line";
    lineEl.dataset.index = idx;
    lineEl.dataset.start = String(line.start);

    const textEl = document.createElement("div");
    textEl.className = "lyric-text";

    const wordEls = line.words.map(([txt, s, e]) => {
      const span = document.createElement("span");
      span.className = "lyric-word";
      span.textContent = txt;
      span.dataset.start = s;
      span.dataset.end = e;
      textEl.appendChild(span);
      return span;
    });

    const transEl = document.createElement("div");
    transEl.className = "lyric-trans";
    transEl.textContent = line.trans || "";

    const timeBadge = document.createElement("span");
    timeBadge.className = "lyric-time-badge";
    timeBadge.textContent = formatTime(line.start);

    lineEl.appendChild(textEl);
    if (line.trans) lineEl.appendChild(transEl);
    lineEl.appendChild(timeBadge);

    lineEl.addEventListener("click", (e) => {
      if (state.dragMoved) return;
      e.stopPropagation();
      seekToLyric(idx, line, lineEl);
    });

    el.lyricsWheel.appendChild(lineEl);
    lyricNodes.push(lineEl);
    wordNodesByLine.push(wordEls);
  });
}

function getActiveLineIndex(track, time) {
  const lyrics = track.lyrics;
  for (let i = lyrics.length - 1; i >= 0; i--) {
    if (time >= lyrics[i].start) return i;
  }
  return 0;
}

function getSpringParams() {
  if (settings.springFeel === "soft") return { stiffness: 30, damping: 10.2 };
  if (settings.springFeel === "snappy") return { stiffness: 96, damping: 17.5 };
  return { stiffness: 52, damping: 13.2 };
}

function updateLyricsWheelAndHighlights(dt) {
  const track = currentTrack();
  const activeIdx = getActiveLineIndex(track, state.currentTime);
  state.activeLineIndex = activeIdx;

  const targetPos = clamp(activeIdx + state.userScrollOffset, 0, Math.max(0, track.lyrics.length - 1));
  const { stiffness, damping } = state.isDraggingLyrics ? { stiffness: 260, damping: 28 } : getSpringParams();
  const force = (targetPos - state.wheelPos) * stiffness;
  state.wheelVel += force * dt;
  state.wheelVel *= Math.exp(-damping * dt);
  state.wheelPos += state.wheelVel * dt;

  el.orbitRing.style.transform = `translateY(-50%) rotate(${(-state.wheelPos * 12.5 * settings.lineSpacing).toFixed(2)}deg)`;

  const isCircular = settings.motionMode === "circular";
  const isCentered = settings.lyricAlign === "center";
  const R = 365 * settings.lineSpacing;
  const angleStep = 0.255;

  lyricNodes.forEach((node, i) => {
    const rel = i - state.wheelPos;
    const absRel = Math.abs(rel);

    if (isCircular) {
      const angle = clamp(rel * angleStep, -1.45, 1.45);
      const y = Math.sin(angle) * R;
      const curveFactor = isCentered ? settings.arcCurve * 0.16 : settings.arcCurve;
      const arcX = (Math.cos(angle) - 1) * R * curveFactor;
      const z = Math.max(0, 60 - absRel * 16) * Math.max(0.35, settings.arcCurve);
      const rotX = -angle * (180 / Math.PI) * 0.45;
      const rotZ = isCentered ? 0 : angle * 5.8 * clamp(settings.arcCurve, 0, 1.4);
      const scale = clamp(1.06 - absRel * 0.105, 0.64, 1.06);
      node.style.transform = `translate3d(${arcX.toFixed(1)}px, calc(-50% + ${y.toFixed(1)}px), ${z.toFixed(1)}px) rotateX(${rotX.toFixed(2)}deg) rotateZ(${rotZ.toFixed(2)}deg) scale(${scale.toFixed(3)})`;
    } else {
      const y = rel * 86 * settings.lineSpacing;
      const scale = clamp(1.05 - absRel * 0.085, 0.78, 1.05);
      node.style.transform = `translate3d(0px, calc(-50% + ${y.toFixed(1)}px), 0px) scale(${scale.toFixed(3)})`;
    }

    node.style.zIndex = String(Math.max(1, Math.round(100 - absRel * 10)));

    const isActive = i === activeIdx;
    const isPast = i < activeIdx;
    const opacity = isActive && !state.isUserScrolling ? 1 : clamp(1 - Math.pow(absRel / 3.9, 1.25), 0, 0.88);

    let blur = 0;
    if (settings.blurEnabled && settings.blurStrength > 0) {
      const baseBlur = state.isUserScrolling
        ? clamp(Math.max(0, absRel - 0.5) * 0.75, 0, 3.2)
        : isActive ? 0 : clamp(absRel * 1.15, 0.4, 4.2);
      blur = baseBlur * settings.blurStrength;
    }

    node.style.opacity = opacity.toFixed(3);
    node.style.filter = blur > 0.05 ? `blur(${blur.toFixed(2)}px)` : "none";
    node.style.pointerEvents = opacity > 0.08 ? "auto" : "none";
    node.classList.toggle("is-active", isActive);
    node.classList.toggle("is-past", isPast);

    const words = wordNodesByLine[i];
    if (isActive && settings.wordHighlight) {
      for (let w = 0; w < words.length; w++) {
        const wEl = words[w];
        const s = parseFloat(wEl.dataset.start);
        const e = parseFloat(wEl.dataset.end);
        const p = clamp((state.currentTime - s) / Math.max(0.05, e - s), 0, 1);

        if (p <= 0) {
          wEl.style.transform = "translateY(0px)";
          wEl.classList.remove("singing", "sung");
        } else if (p >= 1) {
          wEl.style.transform = settings.wordLift ? "translateY(-0.5px)" : "translateY(0px)";
          wEl.classList.remove("singing");
          wEl.classList.add("sung");
        } else {
          const head = p * 116;
          wEl.style.setProperty("--wp-solid", `${clamp(head - 16, 0, 100).toFixed(1)}%`);
          wEl.style.setProperty("--wp-fade", `${clamp(head, 0, 100).toFixed(1)}%`);
          wEl.style.transform = `translateY(${(settings.wordLift ? -Math.sin(p * Math.PI) * 2.2 : 0).toFixed(2)}px)`;
          wEl.classList.add("singing");
          wEl.classList.remove("sung");
        }
      }
    } else {
      for (let w = 0; w < words.length; w++) {
        const wEl = words[w];
        if (wEl.classList.contains("singing") || wEl.classList.contains("sung")) {
          wEl.classList.remove("singing", "sung");
          wEl.style.transform = "";
        }
      }
    }
  });
}

// ---------- Queue View ----------
function renderQueue() {
  el.queueCount.textContent = `${playlist.length} 首歌曲`;
  el.queueList.innerHTML = "";

  playlist.forEach((t, idx) => {
    const item = document.createElement("div");
    item.className = `queue-item ${idx === state.trackIndex ? "active" : ""}`;
    const thumbGrad = `linear-gradient(135deg, ${t.palette[1]}, ${t.palette[2]})`;
    item.innerHTML = `
      <div class="queue-thumb" style="background:${thumbGrad}">${idx === state.trackIndex ? "♪" : idx + 1}</div>
      <div class="queue-info">
        <div class="queue-title">${t.title}${t.isLocal ? " · 本地" : ""}</div>
        <div class="queue-sub">${t.artist} · ${t.album}</div>
      </div>
      <div class="queue-dur">${formatTime(t.duration)}</div>
      <div class="queue-actions">
        <button class="q-move-btn" data-dir="-1" title="上移">↑</button>
        <button class="q-move-btn" data-dir="1" title="下移">↓</button>
      </div>
    `;
    item.addEventListener("click", (e) => {
      const moveBtn = e.target.closest(".q-move-btn");
      if (moveBtn) {
        e.stopPropagation();
        const dir = parseInt(moveBtn.dataset.dir, 10);
        const target = idx + dir;
        if (target < 0 || target >= playlist.length) return;
        const [moved] = playlist.splice(idx, 1);
        playlist.splice(target, 0, moved);
        if (state.trackIndex === idx) state.trackIndex = target;
        else if (state.trackIndex === target) state.trackIndex = idx;
        renderQueue();
        renderTrackDots();
        el.trackCounter.textContent = `${String(state.trackIndex + 1).padStart(2, "0")} / ${String(playlist.length).padStart(2, "0")}`;
        return;
      }
      loadTrack(idx, true);
    });
    el.queueList.appendChild(item);
  });
}

// ---------- Comments ----------
function renderComments(track) {
  el.commentCount.textContent = `${track.commentTotal} 条评论`;
  el.commentsList.innerHTML = "";
  (track.comments || []).forEach((c) => {
    const card = document.createElement("article");
    card.className = "comment-card";
    card.innerHTML = `
      <div class="comment-top">
        <div class="comment-author">
          <div class="avatar" style="background:${c.color}">${c.user.slice(0, 1)}</div>
          <div>
            <div class="author-name">${c.user}</div>
            <div class="author-time">${c.time}</div>
          </div>
        </div>
        <button class="like-comment-btn ${c.liked ? "liked" : ""}" aria-label="点赞">
          <svg viewBox="0 0 24 24" width="13" height="13" fill="${c.liked ? "currentColor" : "none"}" stroke="currentColor" stroke-width="2">
            <path d="M14 9V5a3 3 0 0 0-3-3l-4 9v11h11.28a2 2 0 0 0 2-1.7l1.38-9a2 2 0 0 0-2-2.3zM7 22H4a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2h3"></path>
          </svg>
          <span>${c.likes}</span>
        </button>
      </div>
      <div class="comment-body">${c.text}</div>
      ${c.quote ? `<div class="comment-quote">“${c.quote}”</div>` : ""}
    `;
    card.querySelector(".like-comment-btn").addEventListener("click", () => {
      c.liked = !c.liked;
      c.likes += c.liked ? 1 : -1;
      renderComments(track);
    });
    el.commentsList.appendChild(card);
  });
}

// ---------- Track Loading & Switching ----------
function renderTrackDots() {
  el.trackDots.innerHTML = "";
  playlist.forEach((t, i) => {
    const dot = document.createElement("button");
    dot.className = `track-dot ${i === state.trackIndex ? "active" : ""}`;
    dot.title = `${t.title} · ${t.artist}`;
    dot.setAttribute("aria-label", `切换到 ${t.title}`);
    dot.addEventListener("click", () => loadTrack(i, true));
    el.trackDots.appendChild(dot);
  });
}

function loadTrack(index, resetTime = true) {
  state.trackIndex = (index + playlist.length) % playlist.length;
  const track = currentTrack();

  if (resetTime) {
    state.currentTime = 0.2;
    state.wheelPos = 0;
    state.wheelVel = 0;
    state.userScrollOffset = 0;
    state.isUserScrolling = false;
    el.syncBackBtn.classList.remove("visible");
  }

  if (track.isLocal && track.audioUrl) {
    audio.useLocalAudio(track.audioUrl, state.currentTime);
  } else {
    audio.useDemoSynth();
  }

  state.targetPalette = track.palette.map(hexToRgb);
  el.artworkGlow.style.background = track.glowColor;
  document.documentElement.style.setProperty("--accent-glow", track.glowColor);

  el.trackCounter.textContent = `${String(state.trackIndex + 1).padStart(2, "0")} / ${String(playlist.length).padStart(2, "0")}`;
  el.trackAlbumTop.textContent = track.album;
  el.songTitle.textContent = track.title;
  el.songArtist.textContent = `${track.artist} · ${track.album}`;
  el.heartBtn.classList.toggle("liked", !!track.liked);

  drawCoverArt(track.coverTheme);
  buildLyricsDOM(track);
  renderQueue();
  renderComments(track);
  renderTrackDots();
  updateProgressUI();
  applySettings(false);
}

function handleTrackEnded() {
  if (state.sleepEndAt === "track") {
    state.sleepEndAt = null;
    settings.sleepMinutes = "0";
    el.sleepBadge.classList.remove("visible");
    togglePlay(false);
    applySettings();
    showToast("本曲播放完毕，已暂停");
    return;
  }
  if (state.repeat) {
    loadTrack(state.trackIndex + 1, true);
  } else {
    state.currentTime = currentTrack().duration;
    togglePlay(false);
  }
}

function updateProgressUI() {
  const track = currentTrack();
  const pct = clamp((state.currentTime / Math.max(1, track.duration)) * 100, 0, 100);
  el.progressFill.style.width = `${pct.toFixed(2)}%`;
  el.timeCurrent.textContent = formatTime(state.currentTime);
  el.timeRemain.textContent = `-${formatTime(Math.max(0, track.duration - state.currentTime))}`;
}

function togglePlay(forceState) {
  if (state.smtcActive) {
    const next = typeof forceState === "boolean" ? forceState : !state.isPlaying;
    state.isPlaying = next;
    audio.playing = next;
    el.playerWindow.classList.toggle("is-playing", next);
    sendSmtcControl(next ? "play" : "pause");
    return;
  }
  state.isPlaying = typeof forceState === "boolean" ? forceState : !state.isPlaying;
  el.playerWindow.classList.toggle("is-playing", state.isPlaying);
  if (state.isPlaying) {
    state.lastFrameTime = performance.now();
    audio.start();
  } else {
    audio.stop();
  }
}

function switchView(view) {
  state.activeView = view;
  el.segControl.dataset.active = view;
  el.segBtns.forEach((btn) => {
    const active = btn.dataset.view === view;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-selected", active ? "true" : "false");
  });
  el.lyricsView.classList.toggle("active", view === "lyrics");
  el.queueView.classList.toggle("active", view === "queue");
  el.commentsView.classList.toggle("active", view === "comments");

  if (el.hintText) {
    el.hintText.textContent =
      view === "comments"
        ? "点击点赞互动 · 发送后自动引用当前歌词"
        : view === "queue"
        ? "点击切歌 · 可上下调整顺序或导入本地 mp3 / .lrc"
        : "滚轮拖动歌词 · 点击歌词跳转 · Space 播放 · F 全屏";
  }
}

function clearActivePreset() {
  el.presetBtns.forEach((b) => b.classList.remove("active"));
}

// ---------- Events ----------
function bindEvents() {
  window.addEventListener("resize", resizeBgCanvas);
  audio.onLocalEnded = handleTrackEnded;

  el.playBtn.addEventListener("click", () => togglePlay());
  el.prevBtn.addEventListener("click", () => {
    if (state.smtcActive) { sendSmtcControl("prev"); showToast("上一首"); return; }
    loadTrack(state.trackIndex - 1, true);
  });
  el.nextBtn.addEventListener("click", () => {
    if (state.smtcActive) { sendSmtcControl("next"); showToast("下一首"); return; }
    if (state.shuffle && playlist.length > 1) {
      let next = state.trackIndex;
      while (next === state.trackIndex) next = Math.floor(Math.random() * playlist.length);
      loadTrack(next, true);
    } else {
      loadTrack(state.trackIndex + 1, true);
    }
  });
  el.smtcPill.addEventListener("click", () => {
    state.smtcEnabled = !state.smtcEnabled;
    el.smtcPill.classList.toggle("disabled", !state.smtcEnabled);
    if (!state.smtcEnabled) {
      state.smtcActive = false;
      state.smtcTrackKey = "";
      smtcLiveTrack = null;
      el.smtcPill.classList.remove("connected");
      el.smtcLabel.textContent = "SMTC 已关";
      loadTrack(state.trackIndex, false);
      showToast("已切回内置演示模式");
    } else {
      el.smtcLabel.textContent = "SMTC 检测中…";
      pollSmtc();
      showToast("已开启 Windows SMTC 实时联动");
    }
  });
  el.trackSwitcherBtn.addEventListener("click", () => {
    if (state.smtcActive) { showToast("当前正在同步系统播放，点顶部 SMTC 可切回示例"); return; }
    loadTrack(state.trackIndex + 1, true);
  });

  // Theme quick cycle button (dark -> light -> glass)
  el.themeBtn.addEventListener("click", () => {
    const idx = (THEMES.indexOf(settings.theme) + 1) % THEMES.length;
    settings.theme = THEMES[idx];
    applySettings();
    showToast(`已切换至「${THEME_LABELS[settings.theme]}」`);
  });

  // Fullscreen & native desktop window controls
  el.fullscreenBtn.addEventListener("click", toggleFullscreen);

  const callWinApi = (fnName) => {
    const api = window.pywebview && window.pywebview.api;
    if (api && typeof api[fnName] === "function") return api[fnName]();
    return null;
  };
  const winCloseBtn = document.getElementById("winCloseBtn");
  const winMinBtn = document.getElementById("winMinBtn");
  const winMaxBtn = document.getElementById("winMaxBtn");
  const pinBtn = document.getElementById("pinBtn");
  if (winCloseBtn) winCloseBtn.addEventListener("click", () => {
    if (window.pywebview?.api) callWinApi("close");
    else showToast("请在桌面窗口模式下关闭");
  });
  if (winMinBtn) winMinBtn.addEventListener("click", () => callWinApi("minimize"));
  if (winMaxBtn) winMaxBtn.addEventListener("click", () => {
    if (window.pywebview?.api) callWinApi("toggle_maximize");
    else toggleFullscreen();
  });
  if (pinBtn) pinBtn.addEventListener("click", async () => {
    if (window.pywebview?.api) {
      const pinned = await callWinApi("toggle_ontop");
      pinBtn.classList.toggle("active", !!pinned);
      showToast(pinned ? "已置顶窗口" : "已取消窗口置顶");
    } else {
      showToast("窗口置顶仅在独立桌面窗口下生效");
    }
  });

  // Vinyl / Cover toggle (click artwork or vinyl icon)
  const toggleVinyl = (e) => {
    if (e && e.target.closest("#qualityBadge")) return;
    settings.coverStyle = settings.coverStyle === "vinyl" ? "cover" : "vinyl";
    applySettings();
    showToast(settings.coverStyle === "vinyl" ? "已切换为旋转黑胶" : "已切换为专辑封面");
  };
  el.artworkWrap.addEventListener("click", toggleVinyl);
  el.vinylToggleBtn.addEventListener("click", () => toggleVinyl());

  // Quality badge cycle
  el.qualityBadge.addEventListener("click", (e) => {
    e.stopPropagation();
    state.qualityIdx = (state.qualityIdx + 1) % QUALITIES.length;
    el.qualityBadge.textContent = QUALITIES[state.qualityIdx];
    showToast(`音质已切换：${QUALITIES[state.qualityIdx]}`);
  });

  // Speed tag cycle
  el.speedTag.addEventListener("click", () => {
    const cur = parseFloat(settings.playbackRate) || 1.0;
    const nextIdx = (SPEEDS.indexOf(cur) + 1) % SPEEDS.length;
    settings.playbackRate = String(SPEEDS[nextIdx]);
    applySettings();
    showToast(`播放倍速：${SPEEDS[nextIdx]}x`);
  });

  el.heartBtn.addEventListener("click", () => {
    const t = currentTrack();
    t.liked = !t.liked;
    el.heartBtn.classList.toggle("liked", t.liked);
    el.heartBtn.classList.remove("pop");
    void el.heartBtn.offsetWidth;
    el.heartBtn.classList.add("pop");
  });

  el.shuffleBtn.addEventListener("click", () => {
    state.shuffle = !state.shuffle;
    el.shuffleBtn.classList.toggle("active", state.shuffle);
  });

  el.repeatBtn.addEventListener("click", () => {
    state.repeat = !state.repeat;
    el.repeatBtn.classList.toggle("active", state.repeat);
  });

  el.segBtns.forEach((btn) => btn.addEventListener("click", () => switchView(btn.dataset.view)));

  el.modeToggleBtn.addEventListener("click", () => {
    settings.motionMode = settings.motionMode === "circular" ? "flat" : "circular";
    clearActivePreset();
    applySettings();
  });

  el.transToggleBtn.addEventListener("click", () => {
    settings.showTrans = !settings.showTrans;
    clearActivePreset();
    applySettings();
  });

  const toggleSynth = () => {
    state.synthEnabled = !state.synthEnabled;
    el.synthToggleBtn.classList.toggle("active", state.synthEnabled);
    el.synthLabel.textContent = state.synthEnabled ? "伴奏 开" : "伴奏 关";
    audio.setEnabled(state.synthEnabled);
    if (state.synthEnabled && state.isPlaying) audio.start();
  };
  el.synthToggleBtn.addEventListener("click", toggleSynth);
  document.getElementById("audioToggleBtn").addEventListener("click", toggleSynth);

  // Settings drawer open/close
  el.settingsBtn.addEventListener("click", () => toggleSettings());
  el.quickSettingsBtn.addEventListener("click", () => toggleSettings());
  el.settingsCloseBtn.addEventListener("click", () => toggleSettings(false));

  // Theme cards inside Settings
  el.themeCards.forEach((card) => {
    card.addEventListener("click", () => {
      settings.theme = card.dataset.theme;
      applySettings();
      showToast(`已切换至「${THEME_LABELS[settings.theme]}」`);
    });
  });

  // Presets
  el.presetBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      const preset = PRESETS[btn.dataset.preset];
      if (!preset) return;
      Object.assign(settings, preset);
      el.presetBtns.forEach((b) => b.classList.toggle("active", b === btn));
      applySettings();
      showToast(`已应用「${btn.textContent}」预设`);
    });
  });

  el.resetSettingsBtn.addEventListener("click", () => {
    Object.assign(settings, DEFAULT_SETTINGS);
    state.sleepEndAt = null;
    el.sleepBadge.classList.remove("visible");
    el.presetBtns.forEach((b) => b.classList.toggle("active", b.dataset.preset === "apple"));
    applySettings();
    showToast("已恢复默认设置");
  });

  const bindRange = (input, key, parse = parseFloat) => {
    input.addEventListener("input", () => {
      settings[key] = parse(input.value);
      clearActivePreset();
      applySettings();
    });
  };
  bindRange(el.optFontSize, "fontSize", parseInt);
  bindRange(el.optLetterSpacing, "letterSpacing");
  bindRange(el.optTransSize, "transSize");
  bindRange(el.optGlowIntensity, "glowIntensity");
  bindRange(el.optBlurStrength, "blurStrength");
  bindRange(el.optArcCurve, "arcCurve");
  bindRange(el.optLineSpacing, "lineSpacing");
  bindRange(el.optBgBrightness, "bgBrightness");

  const bindSwitch = (input, key) => {
    input.addEventListener("change", () => {
      settings[key] = input.checked;
      clearActivePreset();
      applySettings();
    });
  };
  bindSwitch(el.optShowViz, "showViz");
  bindSwitch(el.optShowTrans, "showTrans");
  bindSwitch(el.optGlowEnabled, "glowEnabled");
  bindSwitch(el.optBlurEnabled, "blurEnabled");
  bindSwitch(el.optWordHighlight, "wordHighlight");
  bindSwitch(el.optWordLift, "wordLift");
  bindSwitch(el.optShowOrbit, "showOrbit");
  bindSwitch(el.optShowHoverTime, "showHoverTime");
  bindSwitch(el.optBgAnimated, "bgAnimated");

  document.querySelectorAll(".mini-seg").forEach((seg) => {
    const key = seg.dataset.setting;
    seg.querySelectorAll("button").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (key === "sleepMinutes") {
          setSleepTimer(btn.dataset.val);
          return;
        }
        settings[key] = btn.dataset.val;
        if (["fontWeight", "lyricAlign", "glowColorMode", "motionMode", "springFeel"].includes(key)) {
          clearActivePreset();
        }
        applySettings();
      });
    });
  });

  // Local Audio & LRC import
  el.importAudioBtn.addEventListener("click", () => el.audioFileInput.click());
  el.importLrcBtn.addEventListener("click", () => el.lrcFileInput.click());

  el.audioFileInput.addEventListener("change", (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const url = URL.createObjectURL(file);
    const title = file.name.replace(/\.[^.]+$/, "");
    const tempAudio = new Audio(url);
    tempAudio.addEventListener("loadedmetadata", () => {
      const dur = isFinite(tempAudio.duration) ? tempAudio.duration : 180;
      playlist.push({
        id: `local-${Date.now()}`,
        title,
        artist: "本地音乐",
        album: "已导入",
        duration: dur,
        liked: false,
        commentTotal: "0",
        coverTheme: "local",
        isLocal: true,
        audioUrl: url,
        palette: ["#251a3c", "#6c2e5a", "#e47b63", "#2b385a"],
        glowColor: "rgba(228, 123, 99, 0.58)",
        chords: [],
        lyrics: [
          { start: 0, end: dur, trans: "点击上方「导入 .lrc 歌词」即可同步滚动", words: [["本地歌曲播放中，可导入 .lrc 歌词", 0, 3]] },
        ],
        comments: [],
      });
      loadTrack(playlist.length - 1, true);
      showToast(`已导入：${title}`);
    });
    e.target.value = "";
  });

  el.lrcFileInput.addEventListener("change", (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const parsed = parseLrc(String(reader.result || ""), currentTrack().duration);
      if (!parsed) {
        showToast("未识别到有效的 [mm:ss] 时间轴");
        return;
      }
      currentTrack().lyrics = parsed;
      buildLyricsDOM(currentTrack());
      switchView("lyrics");
      showToast(`已载入 ${parsed.length} 行歌词`);
    };
    reader.readAsText(file, "utf-8");
    e.target.value = "";
  });

  // Progress bar seek & drag
  let draggingProgress = false;
  const seekByClientX = (clientX) => {
    const rect = el.progressTrack.getBoundingClientRect();
    const ratio = clamp((clientX - rect.left) / rect.width, 0, 1);
    state.currentTime = ratio * currentTrack().duration;
    audio.lastChordIndex = -1;
    if (audio.usingLocalFile) audio.seekLocal(state.currentTime);
    updateProgressUI();
  };
  el.progressTrack.addEventListener("pointerdown", (e) => {
    draggingProgress = true;
    el.progressTrack.classList.add("dragging");
    seekByClientX(e.clientX);
    el.progressTrack.setPointerCapture(e.pointerId);
  });
  el.progressTrack.addEventListener("pointermove", (e) => { if (draggingProgress) seekByClientX(e.clientX); });
  el.progressTrack.addEventListener("pointerup", () => {
    draggingProgress = false;
    el.progressTrack.classList.remove("dragging");
  });

  // Volume seek & mute
  const setVolFromX = (clientX) => {
    const rect = el.volTrack.getBoundingClientRect();
    const ratio = clamp((clientX - rect.left) / rect.width, 0, 1);
    state.volume = ratio;
    state.muted = ratio === 0;
    el.volFill.style.width = `${(ratio * 100).toFixed(1)}%`;
    audio.setVolume(ratio);
  };
  let draggingVol = false;
  el.volTrack.addEventListener("pointerdown", (e) => {
    draggingVol = true; setVolFromX(e.clientX); el.volTrack.setPointerCapture(e.pointerId);
  });
  el.volTrack.addEventListener("pointermove", (e) => { if (draggingVol) setVolFromX(e.clientX); });
  el.volTrack.addEventListener("pointerup", () => (draggingVol = false));

  el.muteBtn.addEventListener("click", () => {
    state.muted = !state.muted;
    const v = state.muted ? 0 : state.volume || 0.6;
    el.volFill.style.width = `${(v * 100).toFixed(1)}%`;
    audio.setVolume(v);
  });

  // Lyric wheel scroll & click-to-seek
  const markUserScrolling = () => {
    state.isUserScrolling = true;
    el.syncBackBtn.classList.add("visible");
    clearTimeout(state.userScrollTimer);
    state.userScrollTimer = setTimeout(() => {
      state.userScrollOffset = 0;
      state.isUserScrolling = false;
      el.syncBackBtn.classList.remove("visible");
    }, 2800);
  };

  el.lyricsStage.addEventListener("wheel", (e) => {
    e.preventDefault();
    const maxIdx = Math.max(0, currentTrack().lyrics.length - 1);
    state.userScrollOffset = clamp(state.userScrollOffset + e.deltaY * 0.0085, -state.activeLineIndex, maxIdx - state.activeLineIndex);
    markUserScrolling();
  }, { passive: false });

  el.lyricsStage.addEventListener("pointerdown", (e) => {
    const hitLine = e.target.closest(".lyric-line");
    state.pointerDownX = e.clientX;
    state.pointerDownY = e.clientY;
    state.dragMoved = false;
    if (hitLine) { state.pointerDownLineIndex = parseInt(hitLine.dataset.index, 10); return; }
    state.pointerDownLineIndex = -1;
    state.isDraggingLyrics = true;
    state.dragStartY = e.clientY;
    state.dragStartOffset = state.userScrollOffset;
    el.lyricsStage.setPointerCapture(e.pointerId);
  });
  el.lyricsStage.addEventListener("pointermove", (e) => {
    if (!state.isDraggingLyrics) return;
    const dy = state.dragStartY - e.clientY;
    if (Math.abs(dy) > 6) state.dragMoved = true;
    const maxIdx = Math.max(0, currentTrack().lyrics.length - 1);
    state.userScrollOffset = clamp(state.dragStartOffset + dy / 72, -state.activeLineIndex, maxIdx - state.activeLineIndex);
    markUserScrolling();
  });
  el.lyricsStage.addEventListener("pointerup", (e) => {
    const moved = Math.hypot(e.clientX - state.pointerDownX, e.clientY - state.pointerDownY);
    if (state.pointerDownLineIndex >= 0 && moved < 10) {
      const idx = state.pointerDownLineIndex;
      const track = currentTrack();
      if (track.lyrics[idx]) seekToLyric(idx, track.lyrics[idx], lyricNodes[idx]);
    }
    state.pointerDownLineIndex = -1;
    state.isDraggingLyrics = false;
    setTimeout(() => (state.dragMoved = false), 40);
  });

  el.syncBackBtn.addEventListener("click", () => {
    clearTimeout(state.userScrollTimer);
    state.userScrollOffset = 0;
    state.isUserScrolling = false;
    el.syncBackBtn.classList.remove("visible");
  });

  // Add comment
  el.commentForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const val = el.commentInput.value.trim();
    if (!val) return;
    const track = currentTrack();
    const activeLine = track.lyrics[state.activeLineIndex];
    track.comments.unshift({
      user: "你", time: "刚刚", likes: 0, liked: false,
      color: "linear-gradient(135deg,#ff3b5c,#f97316)",
      text: val,
      quote: activeLine ? activeLine.words.map((w) => w[0]).join("") : "",
    });
    el.commentInput.value = "";
    renderComments(track);
    el.commentsList.scrollTo({ top: 0, behavior: "smooth" });
  });

  // Keyboard shortcuts
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (state.settingsOpen) toggleSettings(false);
      else if (el.playerWindow.classList.contains("is-fullscreen")) toggleFullscreen();
      return;
    }
    if (document.activeElement === el.commentInput) return;
    if (e.code === "Space") { e.preventDefault(); togglePlay(); }
    else if (e.key === "f" || e.key === "F") { toggleFullscreen(); }
    else if (e.code === "ArrowRight") {
      state.currentTime = clamp(state.currentTime + 5, 0, currentTrack().duration);
      audio.lastChordIndex = -1;
      if (audio.usingLocalFile) audio.seekLocal(state.currentTime);
      updateProgressUI();
    } else if (e.code === "ArrowLeft") {
      state.currentTime = clamp(state.currentTime - 5, 0, currentTrack().duration);
      audio.lastChordIndex = -1;
      if (audio.usingLocalFile) audio.seekLocal(state.currentTime);
      updateProgressUI();
    }
  });
}

// ---------- Main Loop ----------
function tick(nowMs) {
  const dt = clamp((nowMs - state.lastFrameTime) / 1000, 0.001, 0.05);
  state.lastFrameTime = nowMs;

  if (state.isPlaying) {
    const track = currentTrack();
    if (state.smtcActive) {
      state.currentTime = Math.min(track.duration, state.currentTime + dt);
      audio.playing = true;
    } else if (audio.usingLocalFile) {
      const localT = audio.getLocalTime();
      if (localT !== null) state.currentTime = localT;
    } else {
      state.currentTime += dt * (parseFloat(settings.playbackRate) || 1.0);
      if (state.currentTime >= track.duration) handleTrackEnded();
      audio.update(state.currentTime, track.chords);
    }
    updateProgressUI();
  }

  updateSleepBadge();
  renderBackground(nowMs);
  renderVisualizer(nowMs);
  updateLyricsWheelAndHighlights(dt);

  requestAnimationFrame(tick);
}

// ---------- Init ----------
function init() {
  resizeBgCanvas();
  el.repeatBtn.classList.add("active");
  el.volFill.style.width = `${state.volume * 100}%`;
  el.playerWindow.classList.toggle("is-playing", state.isPlaying);
  bindEvents();
  loadTrack(0, false);
  pollSmtc();
  setInterval(pollSmtc, 700);
  requestAnimationFrame(tick);
}

init();
