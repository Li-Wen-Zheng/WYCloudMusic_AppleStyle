// The queue owns order. A preparation belongs to one queue entry, never just a song ID.
let prepared = null, qualityRequest = null;
function songRequest(t, signal, fallback = false) {
  const level = encodeURIComponent(t.cacheLevel || settings.audioLevel);
  const ext = t.cacheLevel && t.ext ? "&ext=" + encodeURIComponent(t.ext) : "";
  const offline = t.cacheLevel || fallback || !navigator.onLine ? "&offline=1" + ext : "";
  return apiJson("/api/song/url?id=" + t.id + "&level=" + level + offline, {signal}).catch(() => null);
}

function audioUrl(t, result) {
  if (t.isLocal) return t.localUrl;
  const ext = t.cacheLevel && t.ext ? "&ext=" + encodeURIComponent(t.ext) : "";
  const level = result.cached ? result.level || t.cacheLevel || settings.audioLevel : settings.audioLevel;
  return "/api/proxy/audio?id=" + t.id + "&level=" + encodeURIComponent(level) +
    (result.cached ? ext : "&url=" + encodeURIComponent(result.url));
}

function showQuality(t, r) {
  state.trackCached = !!r.cached;
  el.qualityBadge.classList.toggle("is-cached",state.trackCached);
  const label = r.level === "hires" ? "Hi-Res" : r.type?.toLowerCase() === "flac" ? "无损 FLAC" :
    r.br > 0 ? Math.round(r.br / 1000) + "k" : AUDIO_LEVEL_LABELS[r.level] || "在线";
  el.qualityBadge.textContent = t.isLocal ? "本地" : r.cached ?
    "已缓存 · " + (t.format || r.type?.toUpperCase() || label) : label;
  if (r.isTrial) showToast("当前为试听片段（受官方会员/版权限制）",2400);
}

function cancelPreparation() {
  clearTimeout(state.prefetchTimer);
  const old = prepared;
  prepared = null;
  old?.controller.abort();
  if (old?.deck && old.deck !== audio.active) audio.release(old.deck);
  if (old && audio.native.id) void audio.native.send("cancel");
}

function shouldBufferNow() {
  const m = audio.audioEl;
  const dur = isFinite(m.duration) && m.duration > 1 ? m.duration : (state.duration || 180);
  const cur = audio.getLocalTime() ?? state.currentTime;
  const rate = Math.max(0.5, Number(settings.playbackRate) || 1);
  const rem = (dur - cur) / rate;
  const lead = Math.max(25, (settings.fade || 0) + 15);
  return rem <= lead;
}

async function bufferPrepared(job) {
  if (!job || job !== prepared || !job.pendingBuffer || job.buffering) return;
  const { signal } = job.controller;
  if (signal.aborted) return;
  job.pendingBuffer = false;
  job.buffering = true;
  try {
    if (audio.native.id) {
      const after = audio.native.id;
      const decoded = await audio.native.decode(job.url, signal);
      if (signal.aborted || after !== audio.native.id || job !== prepared) return;
      job.decoded = decoded;
      const reply = await audio.native.send("next", { id: decoded.id, after });
      if (!reply.ok) job.decoded = null;
    } else {
      job.deck = audio.spare;
      audio.load(job.deck, job.url);
    }
  } catch { /* The normal resolver retries when the queue actually advances. */ }
}

function maybeBufferPrepared() {
  if (prepared?.pendingBuffer && shouldBufferNow()) void bufferPrepared(prepared);
}

function scheduleNext(delay = 800) {
  cancelPreparation();
  if (!state.clientConfig.preloadNext || !audio.usingLocalFile || state.trackLoading ||
      qualityRequest || !queue.length || !state.isPlaying) return;
  const t = peekNext();
  if (!t || t.source === "demo") return;
  const job = prepared = {track:t, controller:new AbortController(), pendingBuffer:false, buffering:false};
  state.prefetchTimer = setTimeout(async () => {
    const {signal} = job.controller;
    try {
      const result = t.isLocal ? {} : await songRequest(t,signal);
      if (signal.aborted || (!t.isLocal && !(result?.cached || result?.url))) return;
      job.result = result;
      job.url = audioUrl(t,result);
      if (!t.isLocal && navigator.onLine) {
        let prefetchCover = t.coverThumb || t.coverUrl || "";
        if (prefetchCover && /126\.net\//i.test(prefetchCover)) {
          prefetchCover = /[?&]param=[^&]*/i.test(prefetchCover)
            ? prefetchCover.replace(/([?&])param=[^&]*/i, "$1param=160y160")
            : `${prefetchCover}${prefetchCover.includes("?") ? "&" : "?"}param=160y160`;
        }
        void apiJson("/api/song/prefetch",{method:"POST",
          body:JSON.stringify({id:t.id,level:t.cacheLevel || settings.audioLevel,coverUrl:prefetchCover}),signal}).catch(()=>{});
      }
      job.pendingBuffer = true;
      if (shouldBufferNow()) await bufferPrepared(job);
    } catch { /* The normal resolver retries when the queue actually advances. */ }
  }, Math.max(delay,(audio.busyUntil || 0) - performance.now()));
}

function streamProgress() {
  audio.measure();
  maybeBufferPrepared();
  const m = audio.audioEl, ready = prepared?.deck?.media;
  if (!state.isPlaying || !ready || ready.readyState < 3 || m.paused || m.seeking ||
      !audio.options.fade || peekNext() !== prepared.track) return;
  const left = (m.duration - m.currentTime) / m.playbackRate;
  if (left > 0 && left <= Math.min(audio.options.fade,m.duration/2/m.playbackRate,ready.duration/2/m.playbackRate)) {
    prepared.fade = left;
    audio.onLocalEnded();
  }
}

function takePrepared(track, natural) {
  if (track !== prepared?.track ||
      !(prepared.switched || (prepared.deck && !prepared.deck.media.error && prepared.deck.media.readyState >= 2))) {
    cancelPreparation();
    return null;
  }
  const job = prepared;
  prepared = null;
  if (job.switched) {
    audio.native.adopt(job.decoded,job.switched.time,true,audio.playbackRate);
  } else audio.promote(natural ? job.fade || 0 : 0.08);
  return job;
}

function wantsNative() {
  return settings.outputEngine === "native" && !!window.pywebview?.api?.prepare_audio;
}

async function openNative(url,signal,quality = false) {
  const n = audio.native;
  try {
    const decoded = await n.decode(url,signal);
    signal.throwIfAborted();
    const time = quality ? audio.getLocalTime() : state.currentTime;
    if (quality && time >= decoded.duration) throw Error("新音源时长不足");
    await n.activate(decoded,time,state.isPlaying,audio.nativeOptions());
    if (signal.aborted) { n.clear(); return false; }
    for (const d of audio.decks) audio.release(d);
    audio.usingLocalFile = true;
    if (quality) {
      n.play(state.isPlaying);
      updateListening();
    }
    state.currentTime = time;
    return true;
  } catch (e) {
    if (!signal.aborted && !quality) {
      n.clear();
      showToast((e.message || "原生播放不可用") + "，已改用流式播放");
    }
    return false;
  }
}

function waitForMedia(media,signal) {
  return new Promise((resolve,reject) => {
    const timer = setTimeout(fail,15000);
    function cleanup() {
      clearTimeout(timer);
      media.removeEventListener("canplay",ok);
      media.removeEventListener("error",fail);
      signal.removeEventListener("abort",fail);
    }
    function ok() { cleanup(); resolve(); }
    function fail() { cleanup(); reject(Error("无法加载新音质")); }
    signal.addEventListener("abort",fail);
    media.addEventListener("canplay",ok);
    media.addEventListener("error",fail);
  });
}

// Keep the old stream alive until the replacement has buffered at the playhead.
async function changeQuality(level) {
  const t = currentTrack();
  settings.audioLevel = level;
  applySettings();
  if (!t || t.source !== "netease" || t.cacheLevel) {
    scheduleNext();
    showToast("在线音质已设为" + AUDIO_LEVEL_LABELS[level]);
    return;
  }
  if (state.trackLoading || !audio.usingLocalFile) return playTrackAt(state.trackIndex,state.isPlaying,state.currentTime);
  qualityRequest?.abort();
  cancelPreparation();
  const request = qualityRequest = new AbortController();
  const {signal} = request;
  try {
    const r = await songRequest(t,signal);
    signal.throwIfAborted();
    if (!r?.ok || !(r.cached || r.url) || r.isTrial) throw Error("所选音质不可用");
    const url = audioUrl(t,r);
    if (audio.native.id) {
      if (!await openNative(url,signal,true)) throw Error("无法切换原生音质");
    } else {
      const d = audio.spare;
      audio.load(d,url,audio.getLocalTime());
      await waitForMedia(d.media,signal);
      signal.throwIfAborted();
      if (d.media.duration <= audio.getLocalTime()) throw Error("新音源时长不足");
      sampleListening();
      d.media.currentTime = audio.getLocalTime();
      audio.promote(0);
      if (state.isPlaying) audio.start();
    }
    showQuality(t,r);
    showToast("正在播放 · " + el.qualityBadge.textContent);
  } catch (e) {
    if (!signal.aborted) {
      if (!audio.native.id) audio.release(audio.spare);
      showToast((e.message || "音质切换失败") + "，保留原音源");
    }
  } finally {
    if (qualityRequest === request) {
      qualityRequest = null;
      scheduleNext();
    }
  }
}
