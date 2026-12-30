// ---------- Home / Sidebar / Playlists / Search (Event Delegation — 1 listener per list) ----------
function renderPlaylistCards(container, playlists, previous = 0) {
  if (!playlists.length) {
    container.innerHTML = `<div class="empty-state">暂无歌单</div>`;
    return;
  }
  const html = playlists.slice(previous)
    .map(
      (pl) => `
      <div class="pl-card" data-pl-id="${pl.id}" title="${escHtml(pl.name)}">
        <div class="pl-cover-wrap">
          <img src="${proxyImg(pl.coverUrl, "320y320")}" loading="lazy" decoding="async" alt="" />
          <span class="pl-play-badge"><svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M8 5.5v13l10.5-6.5L8 5.5z"/></svg></span>
        </div>
        <div class="pl-name">${escHtml(pl.name)}</div>
        <div class="pl-meta">${escHtml(pl.creator || `${pl.trackCount || 0} 首精选`)}</div>
      </div>`
    )
    .join("");
  if (previous) container.insertAdjacentHTML("beforeend", html);
  else container.innerHTML = html;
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
    const token = state.playRequestToken;
    const data = await apiJson(`/api/playlist/detail?id=${plId}&limit=0`);
    if (token !== state.playRequestToken) return;
    if (!data?.songs?.length) throw Error();
    replaceQueueAndPlay(data.songs, 0, false);
    if (data.incomplete) showToast("部分曲目暂时无法获取");
  } catch {
    showToast("载入歌单失败");
  }
}

function trackTables() {
  return [el.homeDailyList, el.dailyTrackList, el.playlistDetailWrap.querySelector(".track-table"),
    el.searchResultsWrap.querySelector(".track-table"), ...document.querySelectorAll("#libraryBody .track-table")];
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

function renderTrackRows(container, songs, visible = songs.length, previous = 0) {
  if (!songs.length) {
    boundSongsByContainer.delete(container);
    container.innerHTML = `<div class="empty-state">暂无歌曲</div>`;
    return;
  }
  const activeId = currentTrack()?.id || null;
  const html = songs.slice(previous, visible)
    .map(
      (s, i) => `
      <div class="track-row ${s.id && s.id === activeId ? "is-current" : ""}" data-idx="${previous+i}">
        <span class="tr-idx">${String(previous+i+1).padStart(2, "0")}</span>
        <img class="tr-cover" src="${proxyImg(s.coverThumb || s.coverUrl, "120y120") || fallbackCover}" loading="lazy" decoding="async" alt="" />
        <div class="tr-main">
          <div class="tr-title">${escHtml(s.title)}${s.isVip ? `<span class="vip-chip">VIP</span>` : ""}</div>
          <div class="tr-artist">${escHtml(s.artist)}</div>
        </div>
        <div class="tr-album" title="${escHtml(s.displayNote || s.album || "")}">${escHtml(s.displayNote || s.album || "")}</div>
        <div class="tr-dur">${formatTime(s.duration)}</div>
        <button class="tr-like-btn ${s.liked ? "liked" : ""}" data-like-id="${s.id}" title="喜欢" ${s.isLocal ? "disabled" : ""}>
          <svg viewBox="0 0 24 24" width="14" height="14"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>
        </button>
        ${container === el.homeDailyList ? "" : '<button class="tr-more" title="更多操作" aria-label="更多操作">•••</button>'}
      </div>`
    )
    .join("");
  if (previous) container.insertAdjacentHTML("beforeend", html);
  else container.innerHTML = html;
  const rows = previous ? boundSongsByContainer.get(container).rows : new Map();
  const children = container.children;
  for (let i = previous; i < visible; i++) {
    const id = songs[i].id;
    if (!id) continue;
    if (!rows.has(id)) rows.set(id, []);
    rows.get(id).push(children[i]);
  }
  boundSongsByContainer.set(container, { songs, rows, activeId });
  if (!delegatedContainers.has(container)) {
    delegatedContainers.add(container);
    container.addEventListener("contextmenu", e => openRowMenu(e, container));
    container.addEventListener("click", async (e) => {
      if (e.target.closest(".tr-more")) return openRowMenu(e, container);
      const likeBtn = e.target.closest(".tr-like-btn");
      if (likeBtn) {
        e.stopPropagation();
        const sid = Number(likeBtn.dataset.likeId);
        const next = !likeBtn.classList.contains("liked");
        if (await toggleLikeSong(sid, next)) {
          likeBtn.classList.toggle("liked", next);
          if (next) window.uiFx?.triggerHeartBurst(likeBtn);
        }
        return;
      }
      const row = e.target.closest(".track-row");
      if (!row) return;
      const list = boundSongsByContainer.get(container)?.songs;
      if (!list) return;
      const idx = Number(row.dataset.idx);
      const clicked = list[idx];
      if (clicked?.isLocal) return playImportedHistory(clicked);
      // Smart UX: clicking the currently active track toggles play/pause instead of restarting!
      if (clicked?.id && clicked.id === currentTrack()?.id && state.trackPlayable &&
          (!clicked.cacheLevel || (clicked.cacheLevel === currentTrack().cacheLevel && clicked.ext === currentTrack().ext))) {
        setPlaying(!state.isPlaying);
        return;
      }
      if (state.appView === "search" && queue.some(t => t.source !== "demo")) {
        enqueueSong(clicked, true);
        nextTrack();
      } else {
        const playable = list.filter(t => !t.isLocal);
        replaceQueueAndPlay(playable, playable.indexOf(clicked), false);
      }
    });
  }
}

function applyHomeLayout(layout, animate = false) {
  const selected = Array.from(el.homeLayouts).find(btn => btn.dataset.layout === layout) || el.homeLayouts[0];
  const changed = settings.homeLayout !== selected.dataset.layout;
  settings.homeLayout = selected.dataset.layout;
  el.viewHome.dataset.layout = settings.homeLayout;
  el.homeLayouts.forEach(btn => btn.setAttribute("aria-pressed", String(btn === selected)));
  window.uiFx?.syncSegThumb(document.querySelector(".home-layouts"), !animate);
  if (animate && changed) window.uiFx?.animateHomeLayoutSwitch();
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
    if (typeof applyLikedOverrides === "function") applyLikedOverrides(state.homeDailySongs);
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
        <img src="${proxyImg(pl.coverThumb || pl.coverUrl, "120y120")}" loading="lazy" decoding="async" alt="" />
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
  el.playlistDetailWrap.scrollTop = 0;
  el.playlistDetailWrap.innerHTML = '<div class="empty-state">正在加载完整歌单…</div>';
  try {
    const data = await apiJson(`/api/playlist/detail?id=${plId}&limit=0`);
    if (token !== state.playlistReqToken) return;
    if (!data.playlist) throw Error();
    showPlaylistDetail(data);
  } catch {
    if (token === state.playlistReqToken) el.playlistDetailWrap.innerHTML = '<div class="empty-state">加载歌单失败，请检查网络后重试</div>';
  }
}

function bindHome() {
  // Sidebar navigation
  el.navItems.forEach((b) => b.addEventListener("click", () => switchAppView(b.dataset.appView)));
  el.roamNavBtn.addEventListener("click", startRadio);
  bindQueueTools();
  bindLibraryActions();
  el.likedNavBtn.addEventListener("click", async () => {
    if (!state.account.loggedIn) { showToast("登录后同步我喜欢的音乐"); return openAccountModal(); }
    if (!state.userPlaylists.length) await loadSidebarPlaylists();
    const likedPl = state.userPlaylists.find((p) => p.specialType === 5);
    if (likedPl) openPlaylist(likedPl.id);
    else showToast("暂时无法读取我喜欢的音乐");
  });

  el.sidebarSearchForm.addEventListener("submit", (e) => { e.preventDefault(); runSearch(el.sidebarSearchInput.value); });
  el.searchTabBtns.forEach((b) => b.addEventListener("click", () => {
    state.searchType = Number(b.dataset.searchType);
    el.searchTabBtns.forEach((x) => x.classList.toggle("active", x === b));
    window.uiFx?.syncSegThumb(b.parentElement, false);
    if (state.searchQuery) runSearch(state.searchQuery);
  }));

  // Keep the same lists, queue and playback position when changing layouts.
  el.homeLayouts.forEach(btn => btn.addEventListener("click", () => {
    applyHomeLayout(btn.dataset.layout, true);
    saveSettings();
  }));
  el.homeRoamBtn.addEventListener("click", () => el.roamNavBtn.click());
  el.homeDailyBtn.addEventListener("click", () => switchAppView("daily"));
  el.viewAllPlaylistsBtn.addEventListener("click", () => switchAppView("allPlaylists"));
  el.backHomeFromAllBtn.addEventListener("click", () => switchAppView("home"));
  el.playAllDailyBtn.addEventListener("click", () => { if (state.homeDailySongs.length) replaceQueueAndPlay(state.homeDailySongs, 0, false); });
  el.dailyPlayAllBtn.addEventListener("click", () => { if (state.homeDailySongs.length) replaceQueueAndPlay(state.homeDailySongs, 0, true); });

}
