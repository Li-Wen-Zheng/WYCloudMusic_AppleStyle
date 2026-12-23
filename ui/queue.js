// Queue entries have identity even when the same song occurs more than once.
const modes = { order: "顺序播放", loop: "列表循环", one: "单曲循环", shuffle: "随机播放" };
let shuffleDeck = [], playedStack = [], nextStack = [];
let radio = null, radioRequest = 0;
let selecting = false;
const selectedSongs = new Set();

function resetOrder() {
  shuffleDeck = [];
  playedStack = [];
  nextStack = [];
}

function changeMode(mode, notify = true) {
  if (!Object.hasOwn(modes, mode)) mode = "loop";
  if (state.mode !== mode) resetOrder();
  state.mode = mode;
  if (notify && radio) stopRadio();
  for (const btn of [el.shuffleBtn, el.miniShuffleBtn]) {
    btn.classList.toggle("active", mode === "shuffle");
    btn.title = mode === "shuffle" ? "关闭随机，恢复顺序播放" : "随机播放";
  }
  for (const btn of [el.repeatBtn, el.miniRepeatBtn]) {
    btn.classList.toggle("active", mode === "loop" || mode === "one");
    btn.classList.toggle("single-repeat", mode === "one");
    btn.title = modes[mode] + " · 点击切换模式";
    btn.setAttribute("aria-label", btn.title);
  }
  if (notify) { scheduleNext(); showToast(modes[mode]); savePlaybackSnapshot(); }
}

function fillShuffle() {
  if (!shuffleDeck.length && !nextStack.length) {
    shuffleDeck = queue.filter(t => t !== currentTrack());
    for (let i = shuffleDeck.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [shuffleDeck[i], shuffleDeck[j]] = [shuffleDeck[j], shuffleDeck[i]];
    }
  }
}

function peekNext() {
  if (!queue.length) return null;
  if (state.mode === "one") return currentTrack();
  if (state.mode === "shuffle" && queue.length > 1) {
    fillShuffle();
    return nextStack.at(-1) || shuffleDeck.at(-1);
  }
  return queue[state.trackIndex+1] || (state.mode === "order" || radio ? null : queue[0]);
}

function shuffleNext() {
  if (queue.length < 2) return 0;
  fillShuffle();
  const next = nextStack.pop() || shuffleDeck.pop();
  playedStack.push(currentTrack());
  if (playedStack.length > queue.length * 2) playedStack.shift();
  return queue.indexOf(next);
}

function prevTrack() {
  if (!queue.length) return;
  if (state.mode === "shuffle") {
    if (!playedStack.length) return seekTo(0, false);
    nextStack.push(currentTrack());
    return playTrackAt(queue.indexOf(playedStack.pop()), true);
  }
  if (state.trackIndex === 0 && state.mode === "order") return seekTo(0, false);
  return playTrackAt(state.trackIndex - 1, true);
}

function nextTrack() { return advanceQueue(false); }

async function advanceQueue(natural) {
  if (!queue.length) return;
  let index = state.trackIndex + 1;
  if (radio && index >= queue.length) {
    const token = state.playRequestToken, active = radio;
    if (natural) setPlaying(false);
    await refillRadio();
    if (token !== state.playRequestToken || active !== radio) return;
    index = state.trackIndex + 1;
    if (index >= queue.length) return showToast("暂时没有新推荐，点击下一首重试");
  } else if (natural && state.mode === "one") {
    index = state.trackIndex;
  } else if (state.mode === "shuffle") {
    index = shuffleNext();
  } else if (natural && state.mode === "order" && index >= queue.length) {
    setPlaying(false);
    seekTo(0, false);
    return;
  }
  return playTrackAt(index, true, 0, false, natural);
}

function stopRadio() {
  radioRequest++;
  radio = null;
  el.roamNavBtn.classList.remove("active");
  window.uiFx?.syncNavIndicator(false);
  document.getElementById("roamDislike").hidden = true;
  document.getElementById("queueHeading").textContent = "播放队列";
}

function blockedRadioIds(uid) {
  return new Set(readStored("radio-block-" + uid, []));
}

async function startRadio() {
  if (!accountId()) { showToast("登录后使用私人漫游"); return openAccountModal(); }
  if (radio) { openImmersive("lyrics"); return; }
  const uid = accountId(), request = ++radioRequest, token = state.playRequestToken;
  const blocked = blockedRadioIds(uid);
  showToast("正在获取私人推荐…");
  try {
    const { songs } = await libraryRequest("fm");
    if (uid !== accountId() || request !== radioRequest || token !== state.playRequestToken) return;
    const seen = new Set(blocked);
    const fresh = songs.filter(t => !seen.has(t.id) && seen.add(t.id));
    if (!fresh.length) return showToast("暂无新推荐，请稍后重试");
    replaceQueueAndPlay(fresh, 0, true);
    changeMode("order", false);
    radio = { uid, seen, pending: null, failed: 0 };
    el.roamNavBtn.classList.add("active");
    window.uiFx?.syncNavIndicator(false);
    document.getElementById("roamDislike").hidden = false;
    document.getElementById("queueHeading").textContent = "私人漫游";
    void refillRadio();
  } catch (err) { if (request === radioRequest) showToast(err.message); }
}

function refillRadio() {
  const active = radio;
  if (!active || active.uid !== accountId() || queue.length - state.trackIndex > 3) return;
  if (active.pending) return active.pending;
  active.pending = (async () => {
    for (let i = 0; i < 3 && active === radio; i++) {
      const { songs } = await libraryRequest("fm");
      if (active !== radio || active.uid !== accountId()) return;
      const fresh = songs.filter(t => !active.seen.has(t.id) && active.seen.add(t.id));
      if (!fresh.length) continue;
      queue.push(...fresh);
      state.tracksRevision++;
      queueChanged();
      return;
    }
  })().catch(err => { if (radio === active) showToast(err.message); })
    .finally(() => { active.pending = null; });
  return active.pending;
}

async function dislikeRadio() {
  const t = currentTrack(), active = radio;
  if (!active || !t?.id || active.uid !== accountId()) return;
  const key = "radio-block-" + active.uid;
  const blocked = blockedRadioIds(active.uid);
  blocked.add(t.id);
  try { localStorage.setItem(key, JSON.stringify([...blocked].slice(-1000))); } catch {}
  const time = Math.floor(listening?.seconds || 0);
  const feedback = libraryRequest("dislike", { id: t.id, time });
  void nextTrack();
  try { await feedback; showToast("已反馈不喜欢"); }
  catch { showToast("云端反馈失败，已在本机漫游中屏蔽"); }
}

function queueChanged() {
  scheduleNext();
  state.queueDirty = true;
  if (state.immersiveOpen && state.playerSubView === "queue") renderQueue();
  savePlaybackSnapshot();
}

function enqueueSong(song, next = false) {
  if (!queue.length || queue.every(t => t.source === "demo")) return replaceQueueAndPlay([song]);
  const copy = { ...song };
  queue.splice(next ? state.trackIndex + 1 : queue.length, 0, copy);
  state.tracksRevision++;
  if (state.mode === "shuffle") {
    if (next) nextStack.push(copy);
    else if (shuffleDeck.length) shuffleDeck.unshift(copy);
  }
  if (radio) radio.seen.add(copy.id);
  queueChanged();
  showToast(next ? "已设为下一首" : "已加入播放队列");
}

function moveQueueItem(from, to) {
  if (from === to || !queue[from] || !queue[to]) return;
  const current = currentTrack();
  queue.splice(to, 0, queue.splice(from, 1)[0]);
  state.tracksRevision++;
  state.trackIndex = queue.indexOf(current);
  queueChanged();
}

function removeQueueItems(items) {
  if (!items.size) return;
  const current = currentTrack(), playing = state.isPlaying;
  const remaining = queue.filter(t => !items.has(t));
  const next = queue.slice(state.trackIndex + 1).find(t => !items.has(t)) || remaining[0];
  for (const t of items) {
    if (t.isLocal && t.localUrl) URL.revokeObjectURL(t.localUrl);
    selectedSongs.delete(t);
  }
  queue.length = 0;
  remaining.forEach(t => queue.push(t));
  state.tracksRevision++;
  shuffleDeck = shuffleDeck.filter(t => !items.has(t));
  playedStack = playedStack.filter(t => !items.has(t));
  nextStack = nextStack.filter(t => !items.has(t));
  state.queueDirty = true;
  if (!queue.length) {
    stopRadio();
    selecting = false;
    finishListening();
    state.trackRequests?.abort();
    ++state.playRequestToken;
    cancelPreparation();
    qualityRequest?.abort();
    qualityRequest = null;
    state.trackIndex = state.currentTime = state.activeLineIndex = state.wheelPos = state.wheelVel = 0;
    state.trackLoading = false;
    state.trackPlayable = false;
    loadTiming(null);
    state.trackPlayError = "播放队列为空，请选择歌曲";
    state.currentComments = [];
    state.currentCommentsTotal = 0;
    audio.stop();
    audio.clearLocalAudio();
    setPlaying(false);
    el.songTitle.textContent = el.miniTitle.textContent = "暂无播放";
    el.songArtist.textContent = el.miniArtist.textContent = "选择歌曲开始播放";
    el.qualityBadge.textContent = "—";
    el.lyricSourceChip.textContent = "暂无歌词";
    state.duration = 0;
    state.commentsDirty = true;
    el.qualityBadge.classList.remove("is-cached");
    loadCoverArtwork({title:"",artist:""});
    state.currentLyricsSource = "暂无歌词";
    syncHeartUI(false);
    syncActiveTrackRows();
    buildLyricsDom();
    updateProgressUI(0, true);
    if ("mediaSession" in navigator) navigator.mediaSession.metadata = null;
  } else if (items.has(current)) {
    playTrackAt(queue.indexOf(next), playing);
  } else {
    state.trackIndex = queue.indexOf(current);
  }
  queueChanged();
}

function uniqueQueue() {
  const key = t => t.isLocal ? (t.file ? [t.file.name,t.file.size,t.file.lastModified].join(":") : t.localUrl) : t.source + ":" + t.id;
  const seen = new Set([key(currentTrack())]);
  const drop = new Set();
  for (const t of queue) {
    if (t === currentTrack()) continue;
    if (seen.has(key(t))) drop.add(t);
    else seen.add(key(t));
  }
  removeQueueItems(drop);
  showToast(`已移除 ${drop.size} 首重复歌曲`);
}

function syncSelection() {
  document.getElementById("queueSelect").textContent = selecting ? "完成" : "多选";
  document.getElementById("queueAll").hidden = !selecting;
  const remove = document.getElementById("queueRemove");
  remove.hidden = !selecting;
  remove.disabled = !selectedSongs.size;
  remove.textContent = `移除所选 (${selectedSongs.size})`;
  el.queueList.classList.toggle("selecting", selecting);
  for (const box of el.queueList.querySelectorAll(".qi-select")) {
    box.checked = selectedSongs.has(queue[Number(box.closest(".queue-item").dataset.qIdx)]);
  }
}

function bindQueueTools() {
  const on = (id, cb) => document.getElementById(id).addEventListener("click", cb);
  for (const btn of [el.shuffleBtn, el.miniShuffleBtn]) {
    btn.onclick = () => changeMode(state.mode === "shuffle" ? "order" : "shuffle");
  }
  for (const btn of [el.repeatBtn, el.miniRepeatBtn]) {
    btn.onclick = () => changeMode(({order:"loop", loop:"one", one:"order", shuffle:"loop"})[state.mode]);
  }
  on("roamDislike", dislikeRadio);
  on("queueSelect", () => { selecting = !selecting; selectedSongs.clear(); syncSelection(); });
  on("queueAll", () => {
    if (selectedSongs.size === queue.length) selectedSongs.clear();
    else queue.forEach(t => selectedSongs.add(t));
    syncSelection();
  });
  on("queueRemove", () => { removeQueueItems(new Set(selectedSongs)); syncSelection(); });
  on("queueUnique", () => { if (queue.length) uniqueQueue(); });
  on("queueClear", () => { if (queue.length && confirm("清空当前播放队列？手动保存的队列将保留。")) removeQueueItems(new Set(queue)); });
  on("queueSave", async () => {
    if (!queue.length) return showToast("队列为空");
    try { await queueStorage("saved", queueSnapshot()); showToast("已保存当前队列，可随时载入"); }
    catch { showToast("保存失败，请检查本机存储空间"); }
  });
  on("queueRestore", async () => {
    try {
      const saved = await queueStorage("saved");
      if (!saved?.tracks?.length) return showToast("没有已保存的队列");
      restoreQueue(saved, false);
      showToast("已载入保存的播放队列");
    } catch { showToast("无法读取已保存的队列"); }
  });
  let dragged;
  el.queueList.addEventListener("dragstart", e => {
    const row = e.target.closest(".queue-item");
    if (!row || selecting) return e.preventDefault();
    dragged = queue[Number(row.dataset.qIdx)];
    e.dataTransfer.setData("text/plain", row.dataset.qIdx);
    e.dataTransfer.effectAllowed = "move";
  });
  const clearDrag = () => el.queueList.querySelector(".drop-target")?.classList.remove("drop-target");
  el.queueList.addEventListener("dragover", e => {
    if (!dragged) return;
    e.preventDefault();
    clearDrag();
    e.target.closest(".queue-item")?.classList.add("drop-target");
  });
  el.queueList.addEventListener("drop", e => {
    e.preventDefault();
    const row = e.target.closest(".queue-item");
    if (row && dragged) moveQueueItem(queue.indexOf(dragged), Number(row.dataset.qIdx));
    clearDrag();
    dragged = null;
  });
  el.queueList.addEventListener("dragend", () => { dragged = null; clearDrag(); });
}

function trackInfo(t) {
  const { lyrics, localUrl, file, playedAt, displayNote, ...info } = t;
  return info;
}
function queueStateSnapshot() {
  const positions = new Map(queue.map((track, i) => [track, i]));
  const order = stack => stack.map(track => positions.get(track)).filter(Number.isInteger);
  return {
    index: state.trackIndex, mode: state.mode,
    remaining:order(shuffleDeck), previous:order(playedStack), upcoming:order(nextStack),
    time: audio.usingLocalFile && !state.trackLoading && !audio.audioEl.seeking
      ? audio.audioEl.currentTime || state.currentTime : state.currentTime,
    volume:state.volume, muted:state.muted,
  };
}
function queueSnapshot() {
  return {
    tracks: queue.map(t => t.isLocal ? {...trackInfo(t), file:t.file, lyrics:t.lyrics} :
      t.source === "demo" ? t : trackInfo(t)),
    ...queueStateSnapshot(),
  };
}

function flushQueue() {
  clearTimeout(state.savePlaybackTimer);
  if (!state.clientConfig.rememberPlayback) return;
  const rev = state.tracksRevision;
  const payload = savedAutoTracksRev === rev
    ? { _stateOnly: true, ...queueStateSnapshot() }
    : queueSnapshot();
  return queueStorage("auto", payload).then(() => {
    savedAutoTracksRev = rev;
    localStorage.removeItem(PLAYBACK_KEY);
  }).catch(() => showToast("无法保存播放进度，请检查本机存储空间"));
}
function savePlaybackSnapshot() {
  clearTimeout(state.savePlaybackTimer);
  if (state.clientConfig.rememberPlayback) state.savePlaybackTimer = setTimeout(flushQueue, 350);
}

function restoreQueue(snap, startup) {
  if (!snap) return;
  const tracks = snap.tracks || (snap.track ? [snap.track] : []);
  if (!tracks.length) { removeQueueItems(new Set(queue)); return; }
  if (startup && typeof snap.volume === "number") {
    state.volume = clamp(snap.volume, 0, 1);
    state.muted = !!snap.muted;
    el.volFill.style.transform = el.dockVolFill.style.transform = barTranslate(state.volume);
    window.uiFx?.syncVolumeKnobs(state.muted ? 0 : state.volume);
    syncMuteUI();
    audio.setVolume(state.muted ? 0 : state.volume);
  }
  changeMode(snap.mode || (snap.shuffle ? "shuffle" : snap.repeat === false ? "order" : "loop"), false);
  for (const t of tracks) if (t.isLocal && t.file) t.localUrl = URL.createObjectURL(t.file);
  replaceQueueAndPlay(tracks, clamp(snap.index || 0, 0, tracks.length - 1), false, false, Number(snap.time || 0));
  if (state.mode === "shuffle") {
    const restore = ids => (ids || []).map(i => queue[i]).filter(Boolean);
    shuffleDeck = restore(snap.remaining);
    nextStack = restore(snap.upcoming);
    playedStack = restore(snap.previous);
  }
}
