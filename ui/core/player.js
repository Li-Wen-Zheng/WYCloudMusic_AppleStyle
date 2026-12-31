function revokeOldLocalUrls() {
  for (let i = 0; i < queue.length; i++) {
    const t = queue[i];
    if (t?.isLocal && typeof t.localUrl === "string" && t.localUrl.startsWith("blob:")) {
      try { URL.revokeObjectURL(t.localUrl); } catch {}
    }
  }
}
function replaceQueueAndPlay(songs, startIdx = 0, showImmersive = false, autoplay = true, offset = 0) {
  if (!songs?.length) return;
  stopRadio();
  resetOrder();
  selectedSongs.clear();
  selecting = false;
  revokeOldLocalUrls();
  queue.length = 0;
  songs.forEach((s) => queue.push({ ...s }));
  state.tracksRevision++;
  state.queueDirty = true;
  playTrackAt(startIdx, autoplay, offset);
  if (showImmersive) openImmersive("lyrics");
}

async function loadTrackLyrics(track, signal) {
  const pending = track.lyrics;
  const data = await apiJson(`/api/song/lyrics?id=${track.id}`, { signal }).catch(() => null);
  // A manually imported LRC takes precedence over an outstanding request.
  if (signal.aborted || track.lyrics !== pending) return;
  if (data?.lines?.length) {
    const hasWordTiming = data.hasWordTiming === true &&
      data.lines.some((ln) => ln?.isWordTimed !== false && Array.isArray(ln?.words) && ln.words.length > 1);
    track.lyrics = data.lines;
    state.currentLyricsSource = data.source || "LRC 同步";
    state.currentHasYrc = hasWordTiming;
  } else {
    const text = data?.source || "纯音乐 · 尽情享受旋律";
    track.lyrics = [{ start: 0, end: track.duration || 180, text, trans: "", isWordTimed: false, words: [] }];
    state.currentLyricsSource = "纯音乐";
    state.currentHasYrc = false;
  }
  state.downloadedLyrics = track.lyrics;
  updateLyricChip();
  buildLyricsDom();
}

async function loadTrackComments(track, signal) {
  if (!track?.id || track.source !== "netease") return;
  state.commentsRequested = true;
  const data = await apiJson(`/api/song/comments?id=${track.id}&limit=25`, { signal }).catch(() => null);
  if (signal?.aborted || track !== currentTrack()) return;
  state.currentCommentsTotal = data?.total || 0;
  state.currentComments = [...(data?.hotComments || []), ...(data?.comments || [])];
  state.commentsDirty = true;
  if (state.immersiveOpen && state.playerSubView === "comments") renderComments();
}

async function playTrackAt(index, autoplay = true, startOffsetSec = 0, fallback = false, natural = false) {
  if (!queue.length) return;
  finishListening();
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
  qualityRequest?.abort();
  qualityRequest = null;
  loadTiming(track);
  const next = takePrepared(track,natural);
  if (!next) audio.clearLocalAudio();
  if (wantsNative()) audio.setVolume(state.muted ? 0 : state.volume);
  state.trackRequests = new AbortController();
  const {signal} = state.trackRequests;

  state.currentTime = next?.switched?.time || Math.max(0,startOffsetSec);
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
  state.commentsRequested = false;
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
    showQuality(track,{});
    if (!next && wantsNative()) {
      state.trackLoading = true;
      setPlaying(autoplay);
      const active = await openNative(track.localUrl,signal);
      if (signal.aborted) return;
      state.trackLoading = false;
      if (!active) audio.useLocalAudio(track.localUrl,state.currentTime);
      setPlaying(state.isPlaying);
    } else {
      if (!next) audio.useLocalAudio(track.localUrl, startOffsetSec);
      setPlaying(autoplay);
    }
    if (audio.native.id) updateListening();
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
  state.trackLoading = true;
  const urlRequest = next ? next.result : songRequest(track,signal,fallback);
  setPlaying(autoplay);
  el.lyricSourceChip.textContent = "加载中…";
  el.lyricSourceChip.classList.remove("yrc");
  track.lyrics = [];
  buildLyricsDom();

  void loadTrackLyrics(track, signal);
  if (state.immersiveOpen && state.playerSubView === "comments") {
    void loadTrackComments(track, signal);
  }
  const urlRes = await urlRequest;
  if (token !== state.playRequestToken) return;
  state.trackLoading = false;

  if (urlRes?.ok && (urlRes.cached || urlRes.url)) {
    state.trackPlayable = true;
    state.trackPlayError = "";
    const url = next?.url || audioUrl(track,urlRes);
    if (!next && wantsNative()) {
      state.trackLoading = true;
      const active = await openNative(url,signal);
      if (signal.aborted) return;
      state.trackLoading = false;
      if (!active) audio.useLocalAudio(url,state.currentTime);
    } else if (!next) audio.useLocalAudio(url,state.currentTime);
    showQuality(track,urlRes);
    if (radio) void refillRadio();
    setPlaying(state.isPlaying);
    if (audio.native.id) updateListening();
  } else {
    state.trackPlayable = false;
    state.trackPlayError = urlRes?.error || "无法获取播放地址";
    const shouldSkip = state.isPlaying && !fallback && urlRes?.networkError;
    const skipRadio = radio && state.isPlaying && !urlRes?.networkError && radio.failed++ < 4;
    state.trackCached = false;
    audio.clearLocalAudio();
    setPlaying(false);
    showToast(state.trackPlayError, 2600);
    if (shouldSkip) void skipToCached(token);
    else if (skipRadio) void nextTrack();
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
  if (!val && audio.native.id) sampleListening();
  state.isPlaying = val;
  el.immersiveOverlay.classList.toggle("is-playing", val);
  el.miniPlayBtn?.classList.toggle("is-playing", !!val);
  document.documentElement.classList.toggle("is-app-playing", !!val);
  el.miniIconPlay.style.display = val ? "none" : "block";
  el.miniIconPause.style.display = val ? "block" : "none";
  state.vizWasIdle = false;
  if (!val) { audio.stop(); savePlaybackSnapshot(); }
  else if (!state.trackLoading) { audio.setVolume(state.muted ? 0 : state.volume); audio.start(); }
  if (val && audio.usingLocalFile && !state.trackLoading && !prepared) scheduleNext(400);
  syncOutputLabel();
  updateMediaSession();
  syncTrayInfo();
  wakeLoop();
}

function bindPlayback() {
  window.__finishListening = () => {
    audio.stop();
    return Promise.all([finishListening(), flushQueue(), lastWrite]);
  };
  audio.onEvent = name => {
    if (["pause","waiting","seeking"].includes(name)) sampleListening();
    else updateListening();
    if (name === "timeupdate") streamProgress();
  };
  audio.onBlocked = () => { setPlaying(false); showToast("请点击播放继续"); };
  audio.native.onTime = () => { updateListening(); maybeBufferPrepared(); };
  audio.native.onEnd = () => audio.onLocalEnded();
  audio.native.onFailure = () => {
    const time = audio.getLocalTime();
    setPlaying(false);
    audio.clearLocalAudio();
    settings.nativeDevice = "";
    applySound();
    showToast("音频设备已断开，已暂停并恢复默认设备");
    void playTrackAt(state.trackIndex,false,time);
  };
  audio.native.onSwitch = s => {
    if (prepared?.decoded?.id !== s.id || peekNext() !== prepared.track) {
      return playTrackAt(state.trackIndex,state.isPlaying,state.currentTime);
    }
    prepared.switched = s;
    audio.native.media.currentTime = audio.native.media.duration;
    audio.onLocalEnded();
  };
  audio.onLocalEnded = () => {
    if (!state.isPlaying) return;
    finishListening("ui");
    void advanceQueue(true);
  };
  audio.onLocalError = async () => {
    sampleListening();
    const t = currentTrack();
    const token = state.playRequestToken;
    if (t?.id && !state.audioRetriedNocache && t.source === "netease" && !t.cacheLevel && navigator.onLine) {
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
      const lostNetwork = state.isPlaying && t?.source === "netease" && !state.trackCached;
      finishListening();
      setPlaying(false);
      showToast("音频加载失败或链接已过期", 2400);
      if (lostNetwork) void skipToCached(token);
    }
  };
}
