// Offline Chromium integration test. No account, network, audio output or npm packages.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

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
  check(lyricNodes.length === 80 && el.lyricsWheel.querySelectorAll(".lyric-word").length === 800, "lyrics mount");
  for (const button of el.presetBtns) {
    button.click();
    check(settings.lyricStyle === button.dataset.preset, "style " + button.dataset.preset);
  }
  for (const i of [79, 1, 50, 0]) {
    seekTo(i * 3, false);
    check(state.activeLineIndex === i && !lyricNodes[i].classList.contains("is-culled"), "seek " + i);
    check(el.lyricsWheel.querySelectorAll(".lyric-line:not(.is-culled)").length <= 23, "stale rows");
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
  requests[3].resolve({ ok: false });
  await retry;
  check(state.isPlaying, "old retry paused current song");
  setPlaying(false);
  seekTo(45, false);
  requests[4].resolve({ ok: true, url: "https://music.163.com/test" });
  await next;
  check(media[1].seek === 45 && !state.isPlaying && !audio.playing, "pause/seek during load");
  requests[5].resolve({ lines, source: "YRC 逐字", hasWordTiming: true });
  requests[6].resolve({ total: 1, comments: [{ user: "甲", text: "新歌" }] });
  requests[1].resolve({ lines: [] });
  requests[2].resolve({ total: 100 });
  await Promise.resolve();
  await Promise.resolve();
  switchPlayerSubView("comments");
  check(state.currentCommentsTotal === 1 && el.commentsList.textContent.includes("新歌"), "stale comments");
  switchPlayerSubView("lyrics");
  check(state.currentHasYrc && state.activeLineIndex === 15 && lyricNodes.length === 80, "stale lyrics");
  const denied = playTrackAt(2);
  check(!tracks[1].lyrics.length, "previous network lyrics retained");
  const imported = parseLrcClient("[00:00.00][00:02.00]本地 LRC");
  currentTrack().lyrics = imported;
  buildLyricsDom();
  requests[7].resolve({ ok: false });
  requests[8].resolve({ lines });
  requests[9].resolve({});
  await denied;
  check(!state.trackPlayable && !audio.usingLocalFile && !state.isPlaying, "denied track");
  check(currentTrack().lyrics === imported && lyricNodes.length === 2, "LRC overwritten");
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
  const slow = playTrackAt(4);
  const fast = playTrackAt(5);
  requests[13].resolve({ ok: true, cached: true });
  requests[14].resolve({ lines });
  requests[15].resolve({ total: 6 });
  await fast;
  requests[10].resolve({ ok: false });
  requests[11].resolve({ lines: [] });
  requests[12].resolve({ total: 5 });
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
  return metrics;
}

const dir = resolve(process.argv[2] || "ui");
const read = name => readFileSync(join(dir, name), "utf8");
const build = resolve("build");
mkdirSync(build, { recursive: true });
const temp = mkdtempSync(join(build, "player-test-"));
try {
  const page = read("index.html")
    .replace(/<link [^>]*customSkinLink[^>]*>/, "")
    .replace('href="styles.css"', () => 'href="' + pathToFileURL(join(dir, "styles.css")) + '"')
    .replace(/<script src="(tracks|audio|app).js"><\/script>/g, (_, file) =>
      "<script>" + read(file + ".js").replace(/^init\(\);$/m, "window.ready = init();") + "</script>")
    .replace("<head>", '<head><script>window.fetch = async () => ({json: async () => ({})});</script>')
    .replace("</body>", () => `<script>
      const report = text => document.title = "TEST " + encodeURIComponent(text);
      (${exercise})(${process.argv.includes("--bench")}).then(
        data => report("PASS " + JSON.stringify(data)), e => report("FAIL " + e.stack));
    </script></body>`);
  const html = join(temp, "test.html");
  writeFileSync(html, page);
  const run = spawnSync(browser, [
    "--headless", "--disable-background-networking", "--no-first-run", "--no-default-browser-check",
    "--user-data-dir=" + join(temp, "profile"), "--dump-dom", pathToFileURL(html).href,
  ], { encoding: "utf8", timeout: 45000, maxBuffer: 16 * 1024 * 1024, windowsHide: true });
  if (run.error) throw run.error;
  const result = decodeURIComponent(run.stdout.match(/<title>TEST ([^<]+)<\/title>/)?.[1] || "");
  if (run.status || !result.startsWith("PASS")) throw new Error(result || run.stderr || "No result");
  console.log(result);
} finally {
  if (temp.startsWith(join(build, "player-test-"))) rmSync(temp, { recursive: true, force: true, maxRetries: 3 });
}
