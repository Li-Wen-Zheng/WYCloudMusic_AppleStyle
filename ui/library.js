// Shared views for songs, albums, recommendations and the offline inventory.
function readStored(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
}

async function libraryRequest(action, args = {}) {
  const api = window.pywebview?.api;
  if (!api?.library) throw new Error("请使用新版 Tauri 主程序");
  const userId = accountId();
  const data = await api.library({ action, userId, ...args });
  if (userId !== accountId()) throw new Error("登录账号已变更");
  if (!data?.ok) throw new Error(data?.error || "加载失败，请稍后重试");
  return data;
}

function pageButton(host, more) {
  const btn = document.createElement("button");
  btn.className = "more-results section-action-btn";
  btn.textContent = "加载更多";
  host.append(btn);
  let observer;
  const run = () => {
    if (btn.disabled || !btn.isConnected) return;
    observer?.disconnect();
    btn.disabled = true;
    more(btn);
  };
  btn.onclick = run;
  if (typeof IntersectionObserver !== "undefined") {
    observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) run();
      if (!btn.isConnected) observer.disconnect();
    }, { rootMargin: "180px" });
    observer.observe(btn);
  }
}

// Always bind playback to the full list, even when only the first page is mounted.
function pagedTracks(host, songs) {
  host.replaceChildren();
  const table = document.createElement("div");
  table.className = "track-table";
  host.append(table);
  let count = 0;
  const append = btn => {
    btn?.remove();
    const previous = count;
    count = Math.min(songs.length, count + 100);
    renderTrackRows(table, songs, count, previous);
    if (count < songs.length) pageButton(host, append);
  };
  append();
}

function filterBar(sortOptions = "") {
  return `<div class="library-tools"><input type="search" placeholder="筛选歌曲、歌手或专辑" aria-label="筛选歌曲" />
    <select aria-label="排序">${sortOptions || '<option value="origin">默认顺序</option>'}
    <option value="title">歌曲名</option><option value="artist">歌手</option><option value="album">专辑</option>
    <option value="duration">时长优先</option></select></div>`;
}

const zhCollator = typeof Intl !== "undefined" && Intl.Collator ? new Intl.Collator("zh-CN") : null;
const songSearchCache = new WeakMap();
function songSearchText(t) {
  let s = songSearchCache.get(t);
  if (s === undefined) {
    s = `${t.title || ""}\0${t.artist || ""}\0${t.album || ""}`.toLowerCase();
    songSearchCache.set(t, s);
  }
  return s;
}

function filterSongs(host, songs) {
  const query = host.querySelector("input").value.trim().toLowerCase();
  const sort = host.querySelector(".library-tools select").value;
  const result = query ? songs.filter(t => songSearchText(t).includes(query)) : songs.slice();
  if (["bytes","duration","modified"].includes(sort)) result.sort((a,b) => b[sort] - a[sort]);
  else if (["title","artist","album"].includes(sort)) {
    result.sort((a,b) => zhCollator
      ? zhCollator.compare(a[sort] || "", b[sort] || "")
      : (a[sort] || "").localeCompare(b[sort] || "", "zh-CN"));
  }
  return result;
}

function bindFilter(host, getSongs) {
  const play = host.querySelector(".play-filtered");
  let filterTimer = 0;
  const update = () => {
    clearTimeout(filterTimer);
    const songs = filterSongs(host, getSongs());
    play.textContent = `播放全部 (${songs.length})`;
    play.disabled = !songs.length;
    play.onclick = () => replaceQueueAndPlay(songs, 0, true);
    pagedTracks(host.querySelector(".library-results"), songs);
  };
  host.querySelector("input").oninput = () => {
    clearTimeout(filterTimer);
    if (getSongs().length > 500) filterTimer = setTimeout(update, 120);
    else update();
  };
  host.querySelectorAll("select").forEach(sel => sel.onchange = update);
  update();
  return update;
}

function showPlaylistDetail({ playlist: pl, songs = [], incomplete }) {
  if (typeof applyLikedOverrides === "function") applyLikedOverrides(songs);
  const host = el.playlistDetailWrap;
  host.innerHTML = `<div class="pl-detail-header">
    <img class="pl-detail-cover" src="${proxyImg(pl.coverUrl, "320y320")}" decoding="async" alt="">
    <div class="pl-detail-meta"><h2>${escHtml(pl.name || "歌单")}</h2>
    <p>${escHtml(pl.creator || "网易云音乐")} · ${songs.length} 首${incomplete ? " · 部分曲目未加载" : ""}</p>
    ${pl.description ? `<p>${escHtml(pl.description)}</p>` : ""}
    <button class="section-action-btn primary play-filtered" id="plPlayAllBtn"></button></div>
    </div>${filterBar()}<div class="library-results"></div>`;
  window.enhanceGlassSelects?.(host);
  bindFilter(host, () => songs);
}

async function runSearch(keyword) {
  const kw = (keyword || "").trim();
  if (!kw) return;
  const token = ++state.searchReqToken;
  state.searchQuery = kw;
  switchAppView("search");
  const type = state.searchType, playlists = type === 1000;
  const host = el.searchResultsWrap;
  host.parentElement.scrollTop = 0;
  el.searchTitle.textContent = `搜索 “${kw}”`;
  host.innerHTML = `<div class="${playlists ? "playlist-grid" : "track-table"}"></div>`;
  const table = host.firstElementChild;
  const all = [];
  const seen = new Set();
  let offset = 0;
  async function load(btn) {
    if (token !== state.searchReqToken) return;
    if (!btn) { btn = document.createElement("button"); btn.className = "more-results section-action-btn"; host.append(btn); }
    btn.textContent = "加载中…";
    btn.disabled = true;
    try {
      const data = await apiJson(`/api/search?q=${encodeURIComponent(kw)}&type=${type}&limit=30&offset=${offset}`);
      if (token !== state.searchReqToken) return;
      if (data.ok === false) throw Error();
      const page = (playlists ? data.playlists : data.songs) || [];
      const previous = all.length;
      all.push(...page.filter(t => !seen.has(t.id) && seen.add(t.id)));
      offset += page.length;
      btn.remove();
      if (playlists) renderPlaylistCards(table, all, previous);
      else renderTrackRows(table, all, all.length, previous);
      if (all.length > previous && (data.total ? offset < data.total : page.length === 30)) pageButton(host, load);
    } catch {
      btn.textContent = "加载失败，点击重试";
      btn.disabled = false;
      btn.onclick = () => load(btn);
    }
  }
  await load();
}

function recordHistory(track, userId) {
  const info = trackInfo(track);
  for (const key of ["cacheLevel","ext","bytes","quality","modified","format"]) delete info[key];
  if (track.isLocal) {
    info.duration = Number.isFinite(audio.audioEl.duration) ? audio.audioEl.duration : track.duration;
    info.fileSize = track.file?.size;
  }
  if (radio) radio.failed = 0;
  historyStore("record", userId, {...info, playedAt:Date.now()})?.catch(() => showToast("本机播放记录保存失败"));
  if (!track.isLocal && window.pywebview?.api?.library) void libraryRequest("remember", { id:track.id, song:info }).catch(() => {});
  if (state.appView === "recent" && recentTab === "local") showRecent();
}

function playImportedHistory(track) {
  const index = queue.findIndex(t => t.isLocal && t.title === track.title && t.file?.size === track.fileSize);
  if (index < 0) return showToast("这首本地歌曲已不在队列中，请重新导入");
  resetOrder();
  playTrackAt(index);
}

let recentTab = "local";
function libraryPage(title, actions = "") {
  const host = document.getElementById("libraryBody");
  host.scrollTop = 0;
  host.innerHTML = `<div class="section-head"><h1 class="page-hero-title">${escHtml(title)}</h1>
    <div class="library-actions">${actions}</div></div><div class="library-content"></div>`;
  return host.querySelector(".library-content");
}

function renderHistory(host, songs) {
  const now = new Date();
  const start = n => new Date(now.getFullYear(), now.getMonth(), now.getDate() - n).getTime();
  const groups = [["今天",start(0)],["昨天",start(1)],["近七天",start(6)],["更早",0]];
  if (!songs.length) { host.innerHTML = '<div class="empty-state">暂无播放记录</div>'; return; }
  host.replaceChildren();
  let before = Infinity;
  for (const [name, since] of groups) {
    const rows = songs.filter(s => s.playedAt >= since && s.playedAt < before);
    before = since;
    if (!rows.length) continue;
    const section = document.createElement("section");
    section.innerHTML = `<h3 class="library-label">${name} · ${rows.length}</h3><div></div>`;
    host.append(section);
    for (const t of rows) {
      const date = new Date(t.playedAt);
      t.displayNote = date.toLocaleString("zh-CN", {month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit",hour12:false});
      if (t.playCount) t.displayNote += " · 已听 " + t.playCount + " 次";
    }
    pagedTracks(section.lastElementChild, rows);
  }
}

async function showRecent() {
  const local = recentTab === "local";
  const host = libraryPage("最近播放", `<div class="search-tabs">
    <button class="search-tab-btn ${local ? "active" : ""}">本机</button>
    <button class="search-tab-btn ${local ? "" : "active"}">网易云</button></div>
    <button class="text-link-btn">${local ? "清空本机记录" : "刷新"}</button>`);
  const [left,right,action] = host.parentElement.querySelectorAll("button");
  requestAnimationFrame(() => window.uiFx?.syncAllSegThumbs(host.parentElement, true));
  left.onclick = () => { recentTab = "local"; showRecent(); };
  right.onclick = () => { recentTab = "cloud"; showRecent(); };
  action.onclick = async () => {
    if (local) {
      if (!confirm("清空当前账号在这台电脑上的播放记录？网易云记录会保留。")) return;
      try { await historyStore("clear", accountId()); } catch (e) { return showToast(e.message); }
    }
    showRecent();
  };
  if (local) {
    try {
      const songs = historyStore("history",accountId());
      if (Array.isArray(songs)) return renderHistory(host,songs);
      const rows = await songs;
      if (host.isConnected) renderHistory(host,rows);
    } catch (e) { host.textContent = e.message; }
    return;
  }
  if (!accountId()) { host.innerHTML = '<div class="empty-state">登录后查看网易云最近播放</div>'; return; }
  host.innerHTML = '<div class="empty-state">正在读取网易云记录…</div>';
  try {
    const { songs } = await libraryRequest("recent");
    if (host.isConnected) renderHistory(host, songs);
  } catch (err) { host.textContent = err.message; }
}

const tierNames = { standard:"标准", higher:"较高", exhigh:"极高", lossless:"无损", hires:"Hi-Res" };

async function showOffline() {
  const host = libraryPage("离线音乐", '<button class="text-link-btn">刷新</button><button class="section-action-btn primary play-filtered"></button>');
  const parent = host.parentElement;
  parent.querySelector(".text-link-btn").onclick = showOffline;
  const play = parent.querySelector(".play-filtered");
  play.disabled = true;
  play.textContent = "播放全部";
  host.innerHTML = '<div class="empty-state">正在检查音频缓存…</div>';
  let files;
  try { ({ files } = await libraryRequest("offline")); }
  catch (err) { host.textContent = err.message; return; }
  if (!host.isConnected) return;
  if (!files.length) {
    host.innerHTML = '<div class="empty-state">还没有完整的缓存歌曲。开启音频缓存后，完整加载的歌曲会出现在这里。</div>';
    return;
  }
  const tier = Object.entries(tierNames).map(([v,label]) => `<option value="${v}">${label}</option>`).join("");
  host.innerHTML = `<p class="library-label">${files.length} 个音频文件 · ${formatBytes(files.reduce((n,f) => n+f.bytes,0))} · 自动清理受缓存上限控制</p>
    ${filterBar('<option value="modified">最近缓存</option><option value="bytes">文件从大到小</option>')}
    <div class="library-results offline-results"></div>`;
  host.querySelector(".library-tools").insertAdjacentHTML("beforeend", `<select aria-label="音质" class="offline-tier"><option value="">全部音质</option>${tier}</select>`);
  window.enhanceGlassSelects?.(host);
  const quality = host.querySelector(".offline-tier");
  const tracks = files.map(({ song, ...file }) => ({
    title:`歌曲 ${file.id}`, artist:"暂无歌曲信息", source:"netease", ...song, ...file,
    displayNote:`${tierNames[file.quality]} · ${file.format} · ${formatBytes(file.bytes)}`,
  }));
  const update = bindFilter(parent, () => tracks.filter(s => !quality.value || s.quality === quality.value));
  if (!navigator.onLine) return;
  const missing = files.filter(f => !f.song).map(f => f.id);
  for (let i = 0; i < missing.length && host.isConnected; i += 200) {
    try {
      const { songs } = await libraryRequest("details", { ids:missing.slice(i,i+200) });
      const map = new Map(songs.map(t => [t.id,t]));
      for (const t of tracks) if (map.has(t.id)) Object.assign(t, map.get(t.id));
      if (host.isConnected) update();
    } catch { break; }
  }
}

async function removeOffline(t) {
  if (!confirm(`删除《${t.title}》的这份音频缓存（${formatBytes(t.bytes)}）？`)) return;
  try {
    await libraryRequest("deleteAudio", { id:t.id,cacheLevel:t.cacheLevel,ext:t.ext,bytes:t.bytes });
    showToast("音频缓存已删除");
    if (state.appView === "offline") showOffline();
  } catch (err) { showToast(err.message); }
}

async function skipToCached(token) {
  if (queue.length < 2 || state.mode === "one") return;
  try {
    const res = await libraryRequest("offlineIds");
    if (token !== state.playRequestToken) return;
    let ids;
    if (Array.isArray(res.ids)) {
      ids = new Set(res.ids);
    } else {
      const { files } = await libraryRequest("offline");
      if (token !== state.playRequestToken) return;
      ids = new Set((files || []).map(f => f.id));
    }
    for (let step = 1; step < queue.length; step++) {
      const i = (state.trackIndex + step) % queue.length;
      if (state.mode === "order" && i < state.trackIndex) break;
      if (queue[i].isLocal || ids.has(queue[i].id)) {
        showToast("网络不可用，已切换到可离线播放的歌曲");
        playTrackAt(i, true, 0, true);
        return;
      }
    }
  } catch {}
}

async function openCollection(action, t) {
  const id = action === "artist" ? t.artistId : action === "album" ? t.albumId : t.id;
  const from = state.appView, pid = state.activePlaylistId;
  const immersive = state.immersiveOpen;
  if (state.immersiveOpen) closeImmersive();
  if (!id) {
    state.searchType = 1;
    el.searchTabBtns.forEach(btn => btn.classList.toggle("active",btn.dataset.searchType === "1"));
    return runSearch(action === "artist" ? t.artist : t.album);
  }
  switchAppView("collection");
  const title = {similar:"相似歌曲", artist:t.artist + " · 热门歌曲", album:t.album, comments:"歌曲评论"}[action];
  const host = libraryPage(title, '<button class="text-link-btn">‹ 返回</button>');
  host.parentElement.querySelector("button").onclick = () => {
    if (pid) state.activePlaylistId = pid;
    switchAppView(from === "collection" ? "home" : from);
    if (immersive) openImmersive("queue");
  };
  host.innerHTML = '<div class="empty-state">加载中…</div>';
  try {
    if (action === "comments") {
      const data = await apiJson(`/api/song/comments?id=${id}&limit=30`);
      const list = [...(data.hotComments || []), ...(data.comments || [])];
      host.innerHTML = `<h3 class="library-label">${escHtml(t.title)} · ${escHtml(t.artist)}</h3>` +
        (list.map(c => `<article class="comment-card"><div class="comment-body"><div class="comment-head">
          <b>${escHtml(c.user)}</b><span>${escHtml(c.time)} · ${c.likes} 赞</span></div>
          <p class="comment-text">${escHtml(c.text)}</p></div></article>`).join("") || "暂无评论");
      return;
    }
    const { songs } = await libraryRequest(action, {id});
    if (host.isConnected) pagedTracks(host, songs);
  } catch (err) { host.textContent = err.message; }
}

function hideSongMenu() {
  const menu = document.getElementById("songMenu");
  menu.hidden = true;
  menu.replaceChildren();
}

function showSongMenu(e, actions) {
  const menu = document.getElementById("songMenu");
  menu.replaceChildren();
  for (const [label, run] of actions) {
    const btn = document.createElement("button");
    btn.textContent = label;
    btn.title = label;
    btn.onclick = () => { hideSongMenu(); run(); };
    menu.append(btn);
  }
  menu.hidden = false;
  const menuW = menu.offsetWidth;
  const menuH = menu.offsetHeight;
  const left = Math.max(6, Math.min(e.clientX, innerWidth - menuW - 10));
  const top = Math.max(6, Math.min(e.clientY, innerHeight - menuH - 10));
  menu.style.left = left + "px";
  menu.style.top = top + "px";
  menu.style.transformOrigin = `${e.clientX > left + menuW * 0.5 ? "100%" : "0%"} ${e.clientY > top + menuH * 0.5 ? "100%" : "0%"}`;
}

async function collectSong(e, t) {
  if (!accountId()) return openAccountModal();
  if (!state.userPlaylists.length) await loadSidebarPlaylists();
  const mine = state.userPlaylists.filter(p => p.creatorId === accountId() && p.specialType !== 5);
  const actions = [["我喜欢的音乐", () => t.liked ? showToast("已在我喜欢的音乐中") : toggleLikeSong(t.id, true)]];
  for (const pl of mine) actions.push([pl.name, async () => {
    try {
      await libraryRequest("collect", { id:t.id, pid:pl.id });
      showToast(`已添加到「${pl.name}」`);
      if (state.activePlaylistId === pl.id) openPlaylist(pl.id);
    } catch (err) { showToast(err.message); }
  }]);
  showSongMenu(e, actions);
}

function openRowMenu(e, container) {
  const row = e.target.closest(".track-row, .queue-item");
  if (!row) return;
  e.preventDefault();
  const inQueue = container === el.queueList;
  const index = Number(inQueue ? row.dataset.qIdx : row.dataset.idx);
  const list = inQueue ? queue : boundSongsByContainer.get(container)?.songs;
  const t = list?.[index];
  if (!t) return;
  if (t.isLocal && !inQueue) return showSongMenu(e, [["从队列播放", () => playImportedHistory(t)]]);
  const actions = [
    ["立即播放", () => {
      if (inQueue) { resetOrder(); playTrackAt(index); }
      else if (!queue.length || queue.every(x => x.source === "demo")) {
        const playable = list.filter(song => !song.isLocal);
        replaceQueueAndPlay(playable,playable.indexOf(t));
      }
      else { enqueueSong(t, true); nextTrack(); }
    }],
  ];
  if (!inQueue) actions.push(["下一首播放", () => enqueueSong(t,true)],["添加到播放队列", () => enqueueSong(t)]);
  else if (t !== currentTrack()) actions.push(["下一首播放", () => {
    const to = state.trackIndex + (index < state.trackIndex ? 0 : 1);
    moveQueueItem(index, to);
    if (state.mode === "shuffle") {
      shuffleDeck = shuffleDeck.filter(x => x !== t);
      nextStack = nextStack.filter(x => x !== t);
      nextStack.push(t);
    }
  }]);
  if (t.source === "netease") {
    actions.push([t.liked ? "取消红心" : "添加到我喜欢", () => toggleLikeSong(t.id, !t.liked)],
      ["收藏到歌单  ›", () => collectSong(e,t)],
      ["相似歌曲", () => openCollection("similar",t)],
      ["查看歌手", () => openCollection("artist",t)],
      ["查看专辑", () => openCollection("album",t)],
      ["查看评论", () => openCollection("comments",t)],
      ["复制分享链接", async () => {
        try { await navigator.clipboard.writeText(`https://music.163.com/song?id=${t.id}`); showToast("已复制歌曲链接"); }
        catch { showToast("无法写入剪贴板"); }
      }]);
  }
  if (inQueue) actions.push(["从队列移除", () => removeQueueItems(new Set([t]))]);
  if (t.cacheLevel && state.appView === "offline" && !inQueue) actions.push(["删除这份缓存", () => removeOffline(t)]);
  showSongMenu(e,actions);
}

function bindLibraryActions() {
  document.addEventListener("error", e => {
    const img = e.target;
    if (img.matches?.(".tr-cover,.pl-detail-cover,.side-pl-btn img,.pl-cover-wrap img") && img.src !== fallbackCover) {
      img.src = fallbackCover;
    }
  }, true);
  el.queueList.addEventListener("contextmenu", e => openRowMenu(e, el.queueList));
  document.addEventListener("pointerdown", e => { if (!e.target.closest("#songMenu")) hideSongMenu(); });
  document.addEventListener("keydown", e => {
    if (e.key === "Escape" && !document.getElementById("songMenu").hidden) { hideSongMenu(); e.stopPropagation(); }
  });
  document.addEventListener("scroll", e => { if (e.target.id !== "songMenu" && !document.getElementById("songMenu").hidden) hideSongMenu(); }, true);
  window.addEventListener("blur", hideSongMenu);
}
