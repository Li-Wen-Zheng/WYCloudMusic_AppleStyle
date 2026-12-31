// Offline Chromium integration test. No account, network, audio output or npm packages.
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";

const browser = [
  process.env.CHROME_PATH,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
].find(p => p && existsSync(p));
if (!browser) throw new Error("Set CHROME_PATH to a Chromium executable");

async function exercise(benchmarkOnly) {
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  await window.ready;
  const demo = currentTrack();
  const tracks = Array.from({ length: 160 }, (_, i) => ({
    id: i + 1, title: "歌曲 " + i, artist: "歌手", duration: 240, source: "netease",
  }));
  const lines = Array.from({ length: 80 }, (_, i) => ({
    start: i * 3, end: i * 3 + 3, text: "音".repeat(10), trans: "翻译 " + i,
    words: Array.from({ length: 10 }, (_, j) => ({ s: i * 3 + j / 4, e: i * 3 + (j + 1) / 4, t: "音" })),
  }));
  const originalApi = apiJson;
  apiJson = async () => ({
    dailySongs: tracks.slice(0, 20),
    playlists: tracks.slice(0, 12).map(t => ({ id: t.id, name: t.title })),
  });
  await loadHome();
  apiJson = originalApi;
  const hiddenCards = el.dailyTrackList.querySelectorAll(".track-row").length +
    el.allPlaylistsGrid.querySelectorAll(".pl-card").length;
  if (!benchmarkOnly) {
    check(!hiddenCards, "hidden library tabs eagerly mounted");
    syncLikeButtons(17, true);
    switchAppView("daily");
    check(el.dailyTrackList.children.length === 20 && el.dailyTrackList.children[16].querySelector(".liked"), "lazy likes");
    switchAppView("allPlaylists");
    check(el.allPlaylistsGrid.children.length === 12, "lazy playlists");
    switchAppView("home");
  }
  queue.splice(0, queue.length, ...tracks);
  state.queueDirty = true;
  state.clientConfig.preloadNext = false;
  renderTrackRows(el.dailyTrackList, tracks);
  renderQueue();
  const measure = (count, fn) => {
    const samples = [];
    for (let k = 0; k < 5; k++) {
      const start = performance.now();
      for (let i = 0; i < count; i++) fn(i);
      samples.push((performance.now() - start) * 1000 / count);
    }
    return samples.sort((a, b) => a - b)[2].toFixed(2);
  };
  const queueUs = measure(40, i => { state.trackIndex = i; renderQueue(); });
  const rowsUs = measure(400, i => { state.trackIndex = i % 160; syncActiveTrackRows(); });
  currentTrack().lyrics = lines;
  buildLyricsDom();
  const hiddenNodes = el.lyricsWheel.querySelectorAll(".lyric-word").length;
  const metrics = { queueUs, rowsUs, hiddenNodes, hiddenCards };
  openImmersive("lyrics");
  // Simulate two seconds on a 120 Hz display with a real, stationary
  // lyric line. Count actual tick calls and word changes, not CPU time.
  const simulate = (showViz, wordHighlight) => {
    stopAllLoops();
    const saved = { requestAnimationFrame, cancelAnimationFrame, setTimeout, clearTimeout };
    const oldSettings = { showViz: settings.showViz, wordHighlight: settings.wordHighlight };
    const originalTime = audio.getLocalTime;
    let now = 1000, frame, timer, ticks = 0, draws = 0, vizDraws = 0;
    try {
      Object.defineProperty(document, "hasFocus", { configurable: true, value: () => true });
      Object.defineProperty(performance, "now", { configurable: true, value: () => now });
      window.requestAnimationFrame = fn => { frame = fn; return 1; };
      window.cancelAnimationFrame = () => { frame = null; };
      window.setTimeout = (fn, ms) => { timer = { fn, at: now + ms }; return 2; };
      window.clearTimeout = () => { timer = null; };
      Object.assign(settings, { showViz, wordHighlight });
      Object.assign(state, { currentTime: 0, activeLineIndex: 0, wheelVel: 0, wheelPos: 0,
        lastProgDrawMs: 0, lastVizDrawMs: 0, isPlaying: true, paletteConverged: true });
      audio.usingLocalFile = true;
      audio.getLocalTime = () => (now - 1000) / 1000;
      updateActiveLineWords(true);
      wakeLoop();
      for (let step = 1; step <= 240; step++) {
        const next = 1000 + step * 1000 / 120;
        if (timer && timer.at < next) {
          now = timer.at;
          const { fn } = timer;
          timer = null;
          fn();
        }
        now = next;
        if (!frame) continue;
        const cb = frame;
        frame = null;
        const wordsBefore = state.lastWordsDrawMs, vizBefore = state.lastVizDrawMs;
        cb(now);
        ticks++;
        if (wordsBefore !== state.lastWordsDrawMs) draws++;
        if (vizBefore !== state.lastVizDrawMs) vizDraws++;
      }
      return { ticks, draws, vizDraws };
    } finally {
      stopAllLoops();
      Object.assign(window, saved);
      delete performance.now;
      delete document.hasFocus;
      Object.assign(settings, oldSettings);
      audio.usingLocalFile = false;
      audio.getLocalTime = originalTime;
      state.isPlaying = false;
      state.lastProgDrawMs = state.lastVizDrawMs = state.currentTime = 0;
    }
  };
  metrics.karaoke = simulate(true, true);
  metrics.wholeLine = simulate(false, false);
  if (benchmarkOnly) return metrics;
  check(metrics.karaoke.ticks < 200 && metrics.karaoke.draws >= 58 && metrics.karaoke.vizDraws >= 47, "active update timing " + JSON.stringify(metrics));
  check(metrics.wholeLine.ticks > 15 && metrics.wholeLine.ticks < 50, "idle frame count " + JSON.stringify(metrics));
  check(!hiddenNodes, "hidden lyrics were mounted");
  check(el.homeLayouts.length === 3 && el.presetBtns.length === 9, "layout/preset count");
  for (const button of el.homeLayouts) {
    button.click();
    check(el.viewHome.dataset.layout === button.dataset.layout, "layout");
  }
  check(lyricNodes.length === 80 && lyricNodes[0].querySelectorAll(".lyric-word").length === 10 && el.lyricsWheel.querySelectorAll(".lyric-word").length <= 50, "lyrics mount");
  for (const button of el.presetBtns) {
    button.click();
    check(settings.lyricStyle === button.dataset.preset, "style " + button.dataset.preset);
  }
  for (const i of [79, 1, 50, 0]) {
    seekTo(i * 3, false);
    check(state.activeLineIndex === i && !lyricNodes[i].classList.contains("is-culled"), "seek " + i);
    check(lyricNodes[i].querySelectorAll(".lyric-word").length === 10 && el.lyricsWheel.querySelectorAll(".lyric-word").length <= 50, "lazy lyric words " + i);
    check(el.lyricsWheel.querySelectorAll(".lyric-line:not(.is-culled)").length <= 23, "stale rows");
  }
  // Test 3-way lyric layout cycle (arc -> left -> center -> arc) and segmented controls
  {
    const setLayoutBtn = document.querySelector('.mini-seg[data-setting="lyricLayout"] button[data-val="arc"]');
    setLayoutBtn.click();
    check(settings.lyricLayout === "arc" && !el.lyricsStage.classList.contains("flat-mode") && el.modeLabel.textContent === "圆弧轮盘", "arc layout");
    el.modeToggleBtn.click();
    check(settings.lyricLayout === "left" && el.lyricsStage.classList.contains("layout-left") && el.lyricsStage.classList.contains("flat-mode") && !el.lyricsStage.classList.contains("align-center") && el.orbitRing.classList.contains("hidden") && el.modeLabel.textContent === "左对齐", "left layout");
    el.modeToggleBtn.click();
    check(settings.lyricLayout === "center" && el.lyricsStage.classList.contains("align-center") && !el.lyricsStage.classList.contains("layout-left") && el.orbitRing.classList.contains("hidden") && el.modeLabel.textContent === "居中对齐", "center layout");
    el.modeToggleBtn.click();
    check(settings.lyricLayout === "arc" && el.modeLabel.textContent === "圆弧轮盘", "cycle back to arc");
  }
  // Test optimized staggered elastic spring scroll + switchable classic smooth scroll mode
  {
    stopAllLoops();
    const springBtn = document.querySelector('.mini-seg[data-setting="lyricScrollMode"] button[data-val="spring"]');
    const smoothBtn = document.querySelector('.mini-seg[data-setting="lyricScrollMode"] button[data-val="smooth"]');
    check(springBtn && smoothBtn, "lyricScrollMode controls missing");
    springBtn.click();
    check(settings.lyricScrollMode === "spring" && getLyricScrollMode() === "spring", "spring scroll mode active");
    state.activeLineIndex = 0;
    state.wheelPos = 0;
    state.wheelVel = 0;
    state.userScrollOffset = 0;
    state.isUserScrolling = false;
    state.isDraggingLyrics = false;
    resetLyricSprings(0);
    measureLyricCenters();
    let t = 5000;
    state.activeLineIndex = 1;
    let snap128 = null, snap224 = null, maxActivePos = 0, maxCompressPx = 0;
    for (let step = 0; step < 95; step++) {
      const moving = stepLyricSprings(1, t, 0.016);
      // Verify physical pixel spacing (zero overlap invariant even during gentle elastic cushion)
      for (let li = 0; li <= 6; li++) {
        const restGap = lyricCenters[li + 1] - lyricCenters[li];
        const curGap = restGap - (getCenterAtPos(lineSprings[li + 1].pos) - getCenterAtPos(lineSprings[li].pos));
        maxCompressPx = Math.max(maxCompressPx, restGap - curGap);
        check(curGap >= restGap - 6, "spring cascade overlap at step " + step + " line " + li + " gap " + curGap);
      }
      maxActivePos = Math.max(maxActivePos, lineSprings[1].pos);
      if (step === 8) snap128 = [lineSprings[0].pos, lineSprings[1].pos, lineSprings[2].pos, lineSprings[1].focus];
      if (step === 14) snap224 = [lineSprings[1].pos, lineSprings[2].pos, lineSprings[3].pos, lineSprings[4].pos];
      t += 16;
      if (step > 50 && !moving) break;
    }
    check(snap128 && snap128[0] > snap128[1] && snap128[1] > snap128[2] && snap128[2] > 0.04, "continuous wave without freeze gap " + JSON.stringify(snap128));
    check(snap128[3] > 0.5 && snap128[3] < 0.99, "smooth focus transition " + snap128[3]);
    check(snap224 && snap224[0] > snap224[1] && snap224[1] > snap224[2] && snap224[2] > snap224[3], "trailing lines cascade in order " + JSON.stringify(snap224));
    check(maxActivePos > 1.008 && maxActivePos < 1.06, "gentle elastic cushion expected " + maxActivePos);
    check(maxCompressPx < 4, "inter-line compression too large " + maxCompressPx);
    check(!stepLyricSprings(1, t + 16, 0.016) && Math.abs(lineSprings[5].pos - 1) < 0.002 && lineSprings[1].focus === 1 && lineSprings[0].focus === 0, "spring cascade did not settle cleanly");

    // Switch to classic unified smooth scroll mode and verify all lines move in unison
    smoothBtn.click();
    check(settings.lyricScrollMode === "smooth" && getLyricScrollMode() === "smooth", "smooth scroll mode active");
    const syncedBtns = document.querySelectorAll('.mini-seg[data-setting="lyricScrollMode"] button[data-val="smooth"].active');
    check(syncedBtns.length === 2, "both quick panel and drawer smooth buttons should be active");
    state.activeLineIndex = 0;
    state.wheelPos = 0;
    state.wheelVel = 0;
    resetLyricSprings(0);
    state.activeLineIndex = 1;
    let smoothMidPos = 0;
    for (let step = 0; step < 90; step++) {
      const moving = stepLyricSprings(1, t, 0.016);
      if (step === 10) {
        smoothMidPos = state.wheelPos;
        updateWheelPositions(true);
        const y1 = parseFloat(lyricNodes[1].style.transform.match(/translate3d\([^,]+,\s*([-\d.]+)px/)?.[1] || "NaN");
        const y2 = parseFloat(lyricNodes[2].style.transform.match(/translate3d\([^,]+,\s*([-\d.]+)px/)?.[1] || "NaN");
        check(Math.abs((y2 - y1) - (lyricCenters[2] - lyricCenters[1])) < 0.15, "classic smooth mode should keep uniform spacing " + JSON.stringify({ y1, y2 }));
      }
      t += 16;
      if (step > 40 && !moving) break;
    }
    check(smoothMidPos > 0.2 && smoothMidPos < 0.7, "classic smooth wheel glide curve " + smoothMidPos);
    check(!stepLyricSprings(1, t + 16, 0.016) && Math.abs(state.wheelPos - 1) < 0.002, "classic smooth scroll did not settle");

    // Switch back to spring mode cleanly
    springBtn.click();
    check(settings.lyricScrollMode === "spring", "switch back to spring mode");
    state.activeLineIndex = 0;
    state.wheelPos = 0;
    state.wheelVel = 0;
    resetLyricSprings(0);
  }
  switchPlayerSubView("queue");
  const first = el.queueList.firstElementChild;
  const requests = [];
  // Let stale calls finish even after abort, to check the late-arrival guards.
  apiJson = (url, opts) => new Promise(resolve => requests.push({ url, opts, resolve }));
  const media = [];
  audio.useLocalAudio = (url, seek) => { media.push({ url, seek }); audio.usingLocalFile = true; };
  audio.start = () => { audio.playing = true; };
  const play = playTrackAt(0);
  check(requests.length === 2, "comments eagerly fetched off-tab");
  requests[0].resolve({ ok: true, cached: true });
  await Promise.resolve();
  await Promise.resolve();
  check(media.length === 1 && audio.playing && state.trackCached, "audio waiting for metadata");
  await play;
  const retry = audio.onLocalError();
  const next = playTrackAt(1);
  check(requests[1].opts.signal.aborted, "stale fetch not aborted");
  check(el.queueList.firstElementChild === first && el.queueList.children[1].classList.contains("active"), "queue rebuilt");
  check(el.queueList.querySelectorAll(".qi-eq").length === 1, "queue equalizer");
  requests[2].resolve({ ok: false });
  await retry;
  check(state.isPlaying, "old retry paused current song");
  setPlaying(false);
  seekTo(45, false);
  requests[3].resolve({ ok: true, url: "https://music.163.com/test" });
  await next;
  check(media[1].seek === 45 && !state.isPlaying && !audio.playing, "pause/seek during load");
  requests[4].resolve({ lines, source: "YRC 逐字", hasWordTiming: true });
  requests[1].resolve({ lines: [] });
  await Promise.resolve();
  await Promise.resolve();
  switchPlayerSubView("comments");
  check(requests.length === 6 && requests[5].url.includes("/api/song/comments"), "lazy comments fetch");
  requests[5].resolve({ total: 1, comments: [{ user: "甲", text: "新歌" }] });
  await Promise.resolve();
  await Promise.resolve();
  check(state.currentCommentsTotal === 1 && el.commentsList.textContent.includes("新歌"), "lazy comments render");
  switchPlayerSubView("lyrics");
  check(state.currentHasYrc && state.activeLineIndex === 15 && lyricNodes.length === 80, "stale lyrics");
  const denied = playTrackAt(2);
  check(!tracks[1].lyrics.length, "previous network lyrics retained");
  const imported = parseLrcClient("[00:00.00][00:02.00]本地 LRC");
  currentTrack().lyrics = imported;
  state.currentHasYrc = false;
  buildLyricsDom();
  check(el.lyricsStage.classList.contains("whole-line-mode") && el.lyricsWheel.querySelectorAll(".lyric-word").length === 0, "LRC should disable word highlight");
  requests[6].resolve({ ok: false });
  requests[7].resolve({ lines });
  await denied;
  check(!state.trackPlayable && !audio.usingLocalFile && !state.isPlaying, "denied track");
  check(currentTrack().lyrics === imported && lyricNodes.length === 2, "LRC overwritten");
  // Also verify cached/legacy LRC with synthetic words array but isWordTimed=false disables word highlight
  {
    const legacyLrc = [{ start: 0, end: 4, text: "普通逐行歌词", trans: "", isWordTimed: false, words: [{ t: "普通", s: 0, e: 2 }, { t: "歌词", s: 2, e: 4 }] }];
    currentTrack().lyrics = legacyLrc;
    state.currentHasYrc = false;
    settings.wordHighlight = true;
    buildLyricsDom();
    check(el.lyricsStage.classList.contains("whole-line-mode") && el.lyricsWheel.querySelectorAll(".lyric-word").length === 0, "legacy LRC with fake words should disable word highlight");
    currentTrack().lyrics = imported;
    buildLyricsDom();
  }
  renderTrackRows(el.homeDailyList, [tracks[2], tracks[2]]);
  syncLikeButtons(3, true);
  check(el.homeDailyList.querySelectorAll(".liked").length === 2 && tracks[2].liked, "duplicate likes");
  queue.push({ ...tracks[0], id: 0, isLocal: true, localUrl: "blob:test", lyrics: imported }, demo);
  state.queueDirty = true;
  await playTrackAt(160, false);
  check(!el.homeDailyList.querySelector(".is-current") && media.at(-1).url === "blob:test", "local audio");
  await playTrackAt(161, false);
  check(!audio.usingLocalFile && lyricNodes.length === demo.lyrics.length, "demo");
  switchPlayerSubView("queue");
  check(el.queueList.children.length === 162 && el.queueList.lastElementChild.classList.contains("active"), "queue append");
  switchPlayerSubView("comments");
  const baseIdx = requests.length;
  const slow = playTrackAt(4);
  const fast = playTrackAt(5);
  requests[baseIdx + 3].resolve({ ok: true, cached: true });
  requests[baseIdx + 4].resolve({ lines });
  requests[baseIdx + 5].resolve({ total: 6, comments: [{ user: "乙", text: "快歌" }] });
  await fast;
  requests[baseIdx].resolve({ ok: false });
  requests[baseIdx + 1].resolve({ lines: [] });
  requests[baseIdx + 2].resolve({ total: 5, comments: [{ user: "旧", text: "旧歌" }] });
  await slow;
  check(state.isPlaying && state.trackPlayable && media.at(-1).url.includes("id=6&"), "late URL");
  check(state.currentCommentsTotal === 6 && currentTrack().lyrics === lines, "late metadata");
  closeImmersive();
  openImmersive("lyrics");
  check(lyricNodes.length === 80, "reopen lyrics");
  const animation = sel => getComputedStyle(document.querySelector(sel)).animationPlayState;
  el.artworkWrap.classList.add("vinyl-mode");
  check(animation("#vinylRotor") === "running", "visible vinyl paused");
  switchPlayerSubView("queue");
  check(animation(".qi-eq i") === "running", "visible queue paused");
  closeImmersive();
  check(animation("#vinylRotor") === "paused" && animation(".qi-eq i") === "paused", "hidden animations");
  check(animation(".qr-spinner") === "paused", "hidden spinner");

  // Simulate real media events, including while the animation loop is stopped.
  stopAllLoops();
  const logs = [];
  window.pywebview = { api: {
    report_listening: async event => { logs.push(event); return { ok: true }; },
    account_level: async () => ({ ok: true, level: 4, plays: 321, nextPlays: 500, days: 72, nextDays: 60 }),
  } };
  const player = audio.audioEl;
  let clock = 0;
  Object.defineProperty(performance, "now", { configurable: true, value: () => clock });
  for (const [key, value] of Object.entries({ paused: false, ended: false, seeking: false, currentTime: 50, playbackRate: 1 })) {
    Object.defineProperty(player, key, { configurable: true, writable: true, value });
  }
  const fire = type => player.dispatchEvent(new Event(type));
  const advance = seconds => {
    clock += seconds * 1000;
    player.currentTime += seconds * player.playbackRate;
    fire("timeupdate");
  };
  fire("playing");
  advance(12);
  await finishListening();
  check(!logs.length, "logged-out playback reported");
  state.account = { loggedIn: true, profile: { userId: 22, nickname: "测试" } };
  await refreshCloudLevel();
  check(el.cloudLevel.textContent.includes("321/500") && el.cloudLevel.textContent.includes("72/60"), "cloud stats");
  player.paused = true;
  fire("timeupdate");
  clock += 70000;
  check(!listening, "paused restore started listening");
  player.paused = false;
  fire("playing");
  advance(8);
  player.paused = true;
  fire("pause");
  clock += 100000;
  player.currentTime = 156;
  fire("seeking");
  fire("seeked");
  player.paused = false;
  fire("playing");
  advance(2);
  player.seeking = true;
  player.currentTime = 199;
  fire("seeking");
  player.seeking = false;
  fire("seeked");
  player.playbackRate = 2;
  fire("ratechange");
  advance(5);
  fire("waiting");
  clock += 40000;
  fire("playing");
  advance(15);
  await playTrackAt(160, true);
  await pendingReport;
  check(logs.length === 2 && logs[0].action === "startplay" && logs[1].action === "play", "start/end pair");
  check(logs[1].id === 6 && logs[1].userId === 22 && logs[1].end === "interrupt" && logs[1].time === 30,
    "skip/seek/pause/rate " + JSON.stringify(logs));
  fire("playing");
  advance(42);
  await playTrackAt(161, true);
  fire("playing");
  advance(20);
  await finishListening();
  check(logs.length === 2, "local audio or demo reported");
  apiJson = async () => ({ ok: true, cached: true });
  await playTrackAt(6, true);
  changeMode("order", false);
  fire("playing");
  advance(33);
  fire("ended");
  await finishListening();
  check(logs.length === 4 && logs[3].end === "ui" && logs[3].id === 7 && logs[3].time === 33, "natural end");
  await playTrackAt(7, true);
  fire("playing");
  advance(1);
  await pendingReport;
  state.account.profile.userId = 23;
  await finishListening();
  check(logs.length === 5 && logs[4].userId === 22, "cross-account report");
  fire("playing");
  advance(10);
  await window.__finishListening();
  check(logs.length === 7 && logs[6].time === 10 && logs[6].userId === 23, "exit flush");
  window.pywebview.api.report_listening = async () => { throw new Error("offline"); };
  fire("playing");
  advance(40);
  await finishListening();
  check(el.cloudReport.textContent.includes("失败") && state.isPlaying, "report failure blocked playback");
  delete performance.now;
  // Offline fixture for full-list playback, editing and the radio callbacks.
  const large = Array.from({length:429}, (_,i) => ({ ...tracks[0], id:i+1, title:"曲目 " + (i+1), lyrics:[] }));
  const calls = [];
  apiJson = async url => {
    calls.push(url);
    if (url.startsWith("/api/playlist/detail")) return {playlist:{name:"完整歌单"},songs:large};
    if (url.startsWith("/api/search")) {
      const offset = Number(new URL(url, location.href).searchParams.get("offset"));
      return {songs:large.slice(offset,offset+30),total:429};
    }
    return {ok:true,cached:true};
  };
  await openPlaylist(123);
  check(calls.at(-1).includes("limit=0"), "playlist still capped");
  const host = el.playlistDetailWrap;
  check(host.querySelectorAll(".track-row").length === 100, "initial playlist page");
  host.querySelector(".more-results").click();
  check(host.querySelectorAll(".track-row").length === 200, "scroll paging");
  host.querySelector("#plPlayAllBtn").click();
  check(queue.length === 429 && currentTrack().id === 1, "play all only queued visible rows");
  closeImmersive();
  const filter = host.querySelector("input");
  filter.value = "曲目 429";
  filter.dispatchEvent(new Event("input"));
  check(host.querySelectorAll(".track-row").length === 1 && host.querySelector(".tr-title").textContent.includes("429"), "deep playlist search");
  await runSearch("歌手");
  el.searchResultsWrap.querySelector(".more-results").click();
  await Promise.resolve();
  check(el.searchResultsWrap.querySelectorAll(".track-row").length === 60 && calls.at(-1).includes("offset=30"), "search paging");
  el.searchResultsWrap.querySelectorAll(".track-row")[38].click();
  check(currentTrack().id === 39 && queue.length === 430 && queue[2].id === 2, "search replaced queue");
  el.searchResultsWrap.querySelector(".tr-more").click();
  check(!document.getElementById("songMenu").hidden, "song menu");
  document.getElementById("songMenu").children[1].click();
  check(queue[2].id === 1 && queue.length === 431, "insert next");
  replaceQueueAndPlay(large.slice(0,4), 3);
  changeMode("order",false);
  await advanceQueue(true);
  check(!state.isPlaying && state.trackIndex === 3, "order should stop at end");
  changeMode("loop",false);
  await advanceQueue(true);
  check(state.trackIndex === 0 && state.isPlaying, "loop");
  changeMode("one",false);
  await advanceQueue(true);
  check(state.trackIndex === 0, "single repeat");
  await nextTrack();
  check(state.trackIndex === 1, "manual next in single repeat");
  changeMode("shuffle",false);
  const predicted = peekNext();
  const order = [currentTrack()];
  for (let i=1;i<queue.length;i++) { await nextTrack(); order.push(currentTrack()); }
  check(order[1]===predicted,"prefetch consumed or changed shuffle");
  check(new Set(order).size === 4, "shuffle repeated before round finished");
  await prevTrack();
  check(currentTrack() === order[2], "shuffle history");
  await nextTrack();
  check(currentTrack() === order[3], "shuffle redo");
  enqueueSong(large[12], true);
  await nextTrack();
  check(currentTrack().id === 13, "forced next in shuffle");
  const playing = currentTrack();
  moveQueueItem(state.trackIndex,0);
  check(currentTrack() === playing && state.trackIndex === 0, "reorder restarted song");
  enqueueSong(playing);
  uniqueQueue();
  check(queue.length === 5 && currentTrack() === playing, "dedupe dropped active");
  openImmersive("queue");
  document.getElementById("queueSelect").click();
  el.queueList.children[1].click();
  el.queueList.children[2].click();
  document.getElementById("queueRemove").click();
  check(queue.length === 3 && currentTrack() === playing, "multi-remove");
  document.getElementById("queueSelect").click();
  const saved = queue.map(t=>t.id).join();
  await flushQueue();
  const snap = await queueStorage("auto");
  removeQueueItems(new Set(queue));
  check(!queue.length && !state.isPlaying && !state.trackPlayable, "clear queue");
  restoreQueue(snap, true);
  check(queue.map(t=>t.id).join() === saved && state.mode === "shuffle" && !state.isPlaying, "restore full queue");
  const file = new File(["fixture"], "sample.mp3", {type:"audio/mpeg"});
  queue.push({isLocal:true, source:"local", id:0, file, localUrl:URL.createObjectURL(file), title:"导入曲目",artist:"本地",duration:30});
  await queueStorage("saved", queueSnapshot());
  const manual = await queueStorage("saved");
  const oldBlob = queue.at(-1).localUrl;
  restoreQueue(manual,false);
  check(await queue.at(-1).file.text() === "fixture" && queue.at(-1).localUrl !== oldBlob, "local queue restoration");
  const transfer = new DataTransfer();
  const drag = (row,type) => row.dispatchEvent(new DragEvent(type,{dataTransfer:transfer,bubbles:true,cancelable:true}));
  drag(el.queueList.lastElementChild,"dragstart");
  drag(el.queueList.firstElementChild,"dragover");
  drag(el.queueList.firstElementChild,"drop");
  check(queue[0].isLocal && state.trackIndex === 1, "drag and drop");
  closeImmersive();
  let batch = 0;
  const inventory = [{id:3,cacheLevel:"standard",quality:"standard",bytes:40000,modified:1,format:"MP3",ext:"mp3",song:large[2]},
    {id:2,cacheLevel:"hires",quality:"lossless",bytes:2000000,modified:0,format:"FLAC",ext:"flac",song:large[1]}];
  window.pywebview.api.library = async ({action}) => {
    if (action === "fm") return {ok:true,songs:batch++ ? large.slice(2,6) : large.slice(0,3)};
    if (action === "offline") return {ok:true,files:inventory};
    if (action === "recent") return {ok:true,songs:[{...large[2],playedAt:Date.now()}]};
    return {ok:true};
  };
  await startRadio();
  await radio.pending;
  check(queue.length === 6 && queue[5].id === 6 && batch === 2, "radio refill and dedupe");
  await dislikeRadio();
  check(currentTrack().id === 2 && blockedRadioIds(23).has(1), "radio feedback");
  closeImmersive();
  stopRadio();
  switchAppView("recent");
  const library = document.getElementById("libraryBody");
  check(library.textContent.includes("今天") && library.querySelector(".track-row"), "local history");
  recentTab = "cloud";
  await showRecent();
  check(library.textContent.includes("曲目 3"), "cloud history");
  switchAppView("offline");
  await showOffline();
  check(library.querySelectorAll(".track-row").length === 2, "offline library");
  const sort = library.querySelector("select");
  sort.value = "bytes"; sort.dispatchEvent(new Event("change"));
  check(library.querySelector(".tr-title").textContent.includes("曲目 2"), "file size sorting");
  const quality = library.querySelector(".offline-tier");
  quality.value = "standard"; quality.dispatchEvent(new Event("change"));
  check(library.querySelectorAll(".track-row").length === 1, "offline filter");
  library.querySelector(".track-row").click();
  await Promise.resolve(); await Promise.resolve();
  check(media.at(-1).url.includes("id=3&level=standard&ext=mp3"), "offline playback used wrong tier");
  apiJson = async url => url.includes("/song/url?id=1&") ? {ok:false,networkError:true} : {ok:true,cached:true};
  replaceQueueAndPlay(large.slice(0,3));
  for (let i=0;i<10;i++) await Promise.resolve();
  check(state.trackIndex === 1 && state.isPlaying && state.trackCached, "network fallback");
  metrics.library = "429 songs, paging, modes, history, queue, radio and offline passed";
  return metrics;
}

const soundTest = process.argv.includes("--sound");
const dir = resolve(process.argv.slice(2).find(s => !s.startsWith("--")) || "ui");
const read = name => readFileSync(join(dir, name), "utf8");
const build = resolve("build");
mkdirSync(build, { recursive: true });
const temp = mkdtempSync(join(build, "player-test-"));
const server = createServer();
try {
  const page = read("index.html")
    .replace(/<link [^>]*customSkinLink[^>]*>/, "")
    .replace(/<script src="([\w\/-]+)\.js"><\/script>/g, (_, file) =>
      "<script>" + read(file + ".js").replace(/^init\(\);$/m, "window.ready = init();") + "</script>")
    .replace("<head>", '<head><script>window.onerror = (m,src,l) => document.title="TEST FAIL "+m+" L"+l; window.fetch = async () => ({json: async () => ({})});</script>')
    .replace("</body>", () => `<img src="/pending" hidden><script>
      const report = text => {
        document.title = "TEST " + encodeURIComponent(text);
        navigator.sendBeacon("/finished");
      };
      ${soundTest ? readFileSync("tests/sound.js","utf8") : ""}
      (${soundTest ? "window.ready.then(() => testSound(false))" : "(" + exercise + ")(" + process.argv.includes("--bench") + ")"}).then(
        data => report("PASS " + JSON.stringify(data)), e => report("FAIL " + e.stack));
    </script></body>`);
  // Keep load pending until real IndexedDB transactions complete. Chromium's
  // --dump-dom otherwise captures the page before asynchronous restores finish.
  let pending, finished = false;
  server.on("request", (req, res) => {
    if (req.url === "/") return res.writeHead(200, {"Content-Type":"text/html;charset=utf-8"}).end(page);
    if (/^\/(styles\/)?[\w-]+\.css$/.test(req.url)) return res.writeHead(200, {"Content-Type":"text/css"}).end(read(req.url.slice(1)));
    if (req.url === "/pending" && !finished) { pending = res; return; }
    if (req.url === "/finished") { finished = true; pending?.end(); }
    res.writeHead(204).end();
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const run = { stdout:"", stderr:"" };
  const child = spawn(browser, [
    "--autoplay-policy=no-user-gesture-required", "--headless", "--disable-background-networking", "--no-first-run", "--no-default-browser-check",
    "--user-data-dir=" + join(temp, "profile"), "--dump-dom", "http://127.0.0.1:" + server.address().port,
  ], { timeout: 45000, windowsHide: true });
  for (const stream of ["stdout","stderr"]) child[stream].setEncoding("utf8").on("data", chunk => run[stream] += chunk);
  run.status = await new Promise((resolve,reject) => {child.on("error",reject);child.on("close",resolve);});
  const result = decodeURIComponent(run.stdout.match(/<title>TEST ([^<]+)<\/title>/)?.[1] || "");
  if (run.status || !result.startsWith("PASS")) throw new Error(result || run.stderr || "No result");
  console.log(result);
} finally {
  server.close();
  server.closeAllConnections();
  if (temp.startsWith(join(build, "player-test-"))) rmSync(temp, { recursive: true, force: true, maxRetries: 3 });
}
