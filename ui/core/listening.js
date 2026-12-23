// ---------- Playback ----------
// Track media progress independently of the animation loop (it stops in the
// tray). A session owns its original song and account even if the queue changes.
let listening = null;
let pendingReport = Promise.resolve();

function sendListening(session, event) {
  const { id, userId } = session;
  pendingReport = pendingReport.then(async () => {
    if (userId !== accountId()) return;
    let result;
    try {
      result = await window.pywebview.api.report_listening({ id, userId, ...event });
    } catch {}
    if (userId !== accountId()) return;
    if (event.action === "startplay") session.startAccepted = !!result?.ok;
    if (!result?.ok) {
      el.cloudReport.textContent = result?.error === "session" || [301, 401].includes(Number(result?.code))
        ? "听歌记录提交失败，请重新登录" : "听歌记录提交失败，请检查网络或登录状态";
    } else if (event.action === "play" && session.startAccepted) {
      el.cloudReport.textContent = `已提交 ${event.time} 秒听歌记录，统计以网易云为准`;
    }
  });
}

function sampleListening() {
  const media = audio.audioEl;
  const session = listening;
  if (!session || !session.sample) return;
  const { position, rate, at } = session.sample;
  session.sample = null;
  if (media.seeking || session.userId !== accountId()) return;
  const heard = (media.currentTime - position) / rate;
  // Ignore discontinuities, including a seek whose DOM event hasn't fired yet.
  if (heard > 0 && heard <= (performance.now() - at) / 1000 + 0.5) session.seconds += heard;
  if (!session.started && session.seconds >= 1) {
    session.started = true;
    recordHistory(session.track, session.userId);
    if (session.cloud) sendListening(session, { action: "startplay" });
  }
}

function updateListening() {
  sampleListening();
  const media = audio.audioEl;
  const track = currentTrack();
  const userId = accountId();
  if (listening && listening.userId !== userId) listening = null;
  if (el.logoutBtn.disabled || !state.isPlaying || state.trackLoading ||
      !audio.usingLocalFile || media.paused || media.seeking || media.ended ||
      !(track?.isLocal || (track?.source === "netease" && track.id > 0))) return;
  listening ??= { track, id: Number(track.id), userId, seconds: 0, started: false,
    cloud: !!(userId && !track.isLocal && window.pywebview?.api?.report_listening) };
  listening.sample = { position: media.currentTime, at: performance.now(), rate: media.playbackRate };
}

function finishListening(end = "interrupt") {
  sampleListening();
  const session = listening;
  listening = null;
  if (session?.started && session.cloud && session.userId === accountId()) {
    sendListening(session, { action: "play", end, time: Math.floor(session.seconds) });
  }
  return pendingReport;
}
