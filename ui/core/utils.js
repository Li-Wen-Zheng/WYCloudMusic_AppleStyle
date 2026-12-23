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
function proxyImg(url, sizeParam) {
  if (!url) return "";
  if (url.startsWith("data:") || url.startsWith("/")) return url;
  let target = directImg(url);
  if (sizeParam && /126\.net\//i.test(target)) {
    if (/[?&]param=[^&]*/i.test(target)) {
      target = target.replace(/([?&])param=[^&]*/i, `$1param=${sizeParam}`);
    } else {
      target += (target.includes("?") ? "&" : "?") + `param=${sizeParam}`;
    }
  }
  return `/api/proxy/image?url=${encodeURIComponent(target)}`;
}
const fallbackCover = "data:image/svg+xml," + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><rect width="40" height="40" fill="#595969"/><path fill="#e6e6ef" d="M16 11l13-3v17a4 3 0 1 1-2-2.6V14l-9 2v12a4 3 0 1 1-2-2.6Z"/></svg>');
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
function formatBytes(bytes) {
  const b = Number(bytes || 0);
  if (b < 1024) return `${b} B`;
  if (b < 1048576) return `${(b / 1024).toFixed(b < 10240 ? 1 : 0)} KB`;
  if (b < 1073741824) return `${(b / 1048576).toFixed(1)} MB`;
  return `${(b / 1073741824).toFixed(2)} GB`;
}
