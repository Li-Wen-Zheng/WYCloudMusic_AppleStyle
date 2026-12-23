// ---------- Account & QR Login ----------
let levelRequest = 0;
const likedOverrides = new Map();
function applyLikedOverrides(songs) {
  if (!likedOverrides.size || !Array.isArray(songs)) return;
  for (let i = 0; i < songs.length; i++) {
    const s = songs[i];
    if (s?.id && likedOverrides.has(s.id)) s.liked = likedOverrides.get(s.id);
  }
}
function accountId() {
  return state.account.loggedIn ? Number(state.account.profile?.userId) || 0 : 0;
}

async function refreshCloudLevel() {
  const userId = accountId();
  const request = ++levelRequest;
  if (!userId || !window.pywebview?.api?.account_level) return;
  el.cloudListening.hidden = false;
  el.cloudLevel.textContent = "正在读取网易云等级…";
  const data = await window.pywebview.api.account_level(userId).catch(() => null);
  if (request !== levelRequest || userId !== accountId()) return;
  if (!data?.ok || ![data.level, data.plays, data.days].every(Number.isInteger)) {
    el.cloudLevel.textContent = "暂时无法读取网易云等级";
    return;
  }
  const progress = (value, goal) => goal > 0 ? `${value}/${goal}` : String(value);
  el.cloudLevel.textContent = `Lv.${data.level} · 听歌 ${progress(data.plays, data.nextPlays)} 首 · 登录 ${progress(data.days, data.nextDays)} 天`;
}

function renderAccountUI() {
  if (state.account.loggedIn && state.account.profile) {
    const p = state.account.profile;
    el.accountName.textContent = p.nickname;
    el.accountAvatar.innerHTML = p.avatarUrl ? `<img src="${proxyImg(p.avatarUrl, "120y120")}" loading="lazy" decoding="async" alt="" />` : escHtml(p.nickname[0]);
    el.modalProfileAvatar.src = proxyImg(p.avatarUrl, "120y120");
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
    el.cloudListening.hidden = true;
    el.cloudReport.textContent = "";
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
    if (state.appView === "recent") showRecent();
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
      likedOverrides.clear();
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
  else void refreshCloudLevel();
}
function closeAccountModal() {
  stopQrPolling();
  el.accountModal.classList.remove("open");
  el.accountModal.setAttribute("aria-hidden", "true");
}

async function toggleLikeSong(songId, nextLike) {
  if (!songId) return false;
  if (!state.account.loggedIn) { showToast("请先扫码登录"); openAccountModal(); return false; }
  try {
    const res = await apiJson("/api/song/like", { method: "POST", body: JSON.stringify({ id: songId, like: nextLike }) });
    if (res.ok) {
      likedOverrides.set(songId, nextLike);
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
    window.uiFx?.triggerHeartBurst(state.immersiveOpen ? el.heartBtn : el.miniHeartBtn);
  }
}

function bindAccount() {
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
      likedOverrides.clear();
      await fetchAccount(true);
      void refreshCloudLevel();
      await Promise.all([loadHome(), loadSidebarPlaylists()]);
      showToast("已刷新歌单与红心");
    } finally {
      el.syncAccountBtn.disabled = false;
      el.syncAccountBtn.textContent = orig;
    }
  });
  el.logoutBtn.addEventListener("click", async () => {
    el.logoutBtn.disabled = true;
    try {
      await Promise.race([finishListening(), new Promise(resolve => setTimeout(resolve, 2000))]);
      await apiJson("/api/logout", { method: "POST" });
    } finally {
      el.logoutBtn.disabled = false;
    }
    stopRadio();
    likedOverrides.clear();
    state.account = { loggedIn: false, profile: null };
    if (state.appView === "recent") showRecent();
    state.userPlaylists = [];
    renderAccountUI();
    closeAccountModal();
    await loadHome();
    showToast("已退出登录");
  });

}
