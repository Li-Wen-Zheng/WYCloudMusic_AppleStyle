// Positive offsets delay the lyric timeline. Media time and listening logs stay unchanged.
let lyricOffset = 0, timingRevision = 0;
function lyricTime() { return state.currentTime - lyricOffset / 1000; }
function timingKey(t) {
  return t.isLocal ? JSON.stringify(["local",t.file?.name || t.title,t.file?.size,t.file?.lastModified]) :
    t.source + "-" + t.id;
}
function setOffset(ms) {
  const old = lyricOffset;
  lyricOffset = clamp(Number(ms) || 0,-5000,5000);
  document.getElementById("offsetText").textContent = lyricOffset ?
    (lyricOffset < 0 ? "提前 " : "延后 ") + (Math.abs(lyricOffset)/1000).toFixed(1) + " 秒" : "同步";
  if (old === lyricOffset || !currentTrack()) return;
  state.lastLyricRenderKey = "";
  state.lastWheelKey = "";
  state.lastActiveWordsLine = -1;
  state.lastActiveWordsTime = -1;
  if (typeof refreshLyricTimeBadges === "function" && lyricNodes.length) {
    refreshLyricTimeBadges();
    state.activeLineIndex = findActiveLineIndex(state.currentTime);
    updateLyricsLayout(true);
  } else {
    buildLyricsDom();
  }
  wakeLoop();
}
function loadTiming(track) {
  const revision = ++timingRevision;
  setOffset(0);
  if (!track) return;
  const key = timingKey(track);
  if (!window.pywebview?.api?.store) return setOffset(readStored("offset-" + key,0));
  const info = track.isLocal ? {title:track.title,bytes:track.file?.size,modified:track.file?.lastModified} : undefined;
  orderedStore(() => desktopStore({action:"song",key,info})).then(data => {
    if (revision === timingRevision) setOffset(data.offset);
  }).catch(() => {});
}
function bindTiming() {
  for (const b of document.querySelectorAll("[data-offset]")) b.onclick = () => {
    const track = currentTrack();
    if (!track) return;
    ++timingRevision;
    const key = timingKey(track);
    const delta = Number(b.dataset.offset);
    setOffset(delta ? lyricOffset + delta : 0);
    const offset = lyricOffset;
    if (window.pywebview?.api?.store) {
      orderedStore(() => desktopStore({action:"song",key,offset})).catch(() => showToast("歌词校准保存失败"));
    } else localStorage.setItem("offset-" + key,JSON.stringify(offset));
  };
  loadTiming(currentTrack());
}
