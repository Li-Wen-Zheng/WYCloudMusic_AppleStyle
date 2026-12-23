function bindImport() {
  // Local import
  el.importAudioBtn.addEventListener("click", () => el.audioFileInput.click());
  el.audioFileInput.addEventListener("change", (e) => {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (!f) return;
    stopRadio();
    queue.push({ id: 0, title: f.name.replace(/\.[^.]+$/, ""), file: f, artist: "本地导入", album: "本地文件", duration: 180, isLocal: true, localUrl: URL.createObjectURL(f), source: "local", lyrics: [] });
    state.tracksRevision++;
    state.queueDirty = true;
    resetOrder();
    playTrackAt(queue.length - 1, true);
  });
  el.importLrcBtn.addEventListener("click", () => el.lrcFileInput.click());
  el.lrcFileInput.addEventListener("change", async (e) => {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (!f) return;
    const token = state.playRequestToken;
    const parsed = parseLrcClient(await f.text());
    if (token !== state.playRequestToken) return;
    if (parsed.length && currentTrack()) { currentTrack().lyrics = parsed; state.currentLyricsSource = "导入 LRC"; state.currentHasYrc = false; updateLyricChip(); buildLyricsDom(); showToast(`已加载 ${parsed.length} 行歌词`); }
  });

}
