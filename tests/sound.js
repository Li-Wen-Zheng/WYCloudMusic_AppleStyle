// Run in a disposable WebView or headless Chromium profile. Only silent PCM is played.
async function testSound(desktop) {
  const check = (ok,message) => { if (!ok) throw Error(message); };
  const wait = ms => new Promise(resolve => setTimeout(resolve,ms));
  async function until(test,message,limit=5000) {
    const deadline = performance.now() + limit;
    while (!test() && performance.now() < deadline) await wait(30);
    check(test(),message);
  }
  function local(title) {
    const size = 4 * 8000 * 2;
    const data = new DataView(new ArrayBuffer(44 + size));
    for (const [at,txt] of [[0,"RIFF"],[8,"WAVEfmt "],[36,"data"]])
      [...txt].forEach((ch,i)=>data.setUint8(at+i,ch.charCodeAt(0)));
    for (const [at,n] of [[4,size+36],[16,16],[20,0x10001],[24,8000],[28,16000],[32,0x100002],[40,size]])
      data.setUint32(at,n,true);
    const file = new File([data],title+".wav",{type:"audio/wav"});
    return {isLocal:true,id:0,source:"local",title,artist:"Test",duration:4,file,localUrl:URL.createObjectURL(file)};
  }
  state.clientConfig.rememberPlayback = false;
  state.clientConfig.preloadNext = true;
  state.muted = true;
  toggleSettings(true);
  document.querySelector('[data-settings-tab="sound"]').click();
  const eq = soundControl("eqPreset");
  eq.value = "人声";
  eq.dispatchEvent(new Event("change"));
  check(settings.eq[2] === 3 && soundControl("eqBands").children.length === 5,"EQ preset");
  settings.fade = 1;
  settings.normalize = true;
  applySound(false);
  changeMode("order",false);
  replaceQueueAndPlay([local("A"),local("B")]);
  await until(() => prepared?.deck?.media.readyState >= 3,"stream preload");
  const pane = document.querySelector('[data-settings-pane="sound"]');
  check(pane.clientWidth > 0 && pane.scrollWidth <= pane.clientWidth + 1,"sound panel overflow");
  check(soundControl("fade").value === "1" && soundControl("normalize").checked,"sound settings state");
  check(audio.bands.length === 5 && !audio.native.id,"stream EQ");
  const second = prepared.deck;
  document.querySelector('[data-offset="100"]').click();
  await lastWrite;
  check(lyricOffset === 100,"per-song timing");
  seekTo(3.25,false);
  await until(() => audio.active === second,"stream handoff");
  check(currentTrack().title === "B" && !prepared,"order boundary");
  check(lyricOffset === 0,"timing leaked to next song");
  setPlaying(false);
  await wait(200);
  check(audio.audioEl.paused && audio.spare.media.paused,"fade pause stopped both");
  const before = audio.active;
  const originalApi=apiJson, originalUrl=audioUrl;
  const t=currentTrack();
  const url=t.localUrl;
  t.isLocal=false;
  t.source="netease";
  t.id=3;
  try {
    apiJson=async () => ({ok:true,cached:true,level:"lossless",type:"flac"});
    audioUrl=()=>url;
    seekTo(1.3,false);
    await changeQuality("lossless");
    check(before!==audio.active && Math.abs(audio.getLocalTime()-1.3)<0.1 && !state.isPlaying,"paused quality swap");
    const kept=audio.active;
    apiJson=async () => ({ok:false});
    await changeQuality("hires");
    check(kept===audio.active && !state.isPlaying,"failed quality swap");
    let complete;
    apiJson=()=>new Promise(resolve => {complete=resolve;});
    const pending=changeQuality("exhigh");
    apiJson=async () => ({ok:false});
    await changeQuality("standard");
    complete({ok:true,cached:true,level:"exhigh"});
    await pending;
    check(kept===audio.active && settings.audioLevel==="standard","stale quality request");
  } finally {
    apiJson=originalApi;
    audioUrl=originalUrl;
    Object.assign(t,{isLocal:true,source:"local",id:0});
  }
  let result="stream, EQ, crossfade, pause, quality";
  if (desktop) {
    await historyStore("record",42,{id:9,playedAt:Date.now()});
    const songs=await historyStore("history",42);
    check(songs[0].playCount === 1,"history SQL");
    await queueStorage("saved",queueSnapshot());
    check((await queueStorage("saved")).tracks[1].file.size>0,"blob fallback");
    await queueStorage("auto",{tracks:[{id:6}]});
    check((await queueStorage("auto")).tracks[0].id===6,"SQL queue");
    result+=", SQLite";
    const cached = await audio.native.decode("/api/proxy/audio?id=42&level=exhigh",new AbortController().signal);
    check(cached.duration>2 && cached.duration<2.1,"native cache decoder");
    result+=", cached decode";
    const {names}=await audio.native.send("devices");
    if (names.length) {
      settings.outputEngine="native";
      settings.fade=0;
      applySound(false);
      await playTrackAt(0,true);
      await lastWrite;
      check(lyricOffset === 100,"SQLite timing restore");
      check(audio.native.id,"native load: "+el.seekToast.textContent);
      const id=audio.native.id;
      await until(()=>prepared?.decoded?.id,"native preload");
      await until(()=>audio.native.position()>0.25,"WASAPI clock");
      seekTo(3.4,false);
      await until(()=>currentTrack().title==="B","WASAPI boundary");
      check(audio.native.id && audio.native.id!==id && state.isPlaying,"native second");
      setPlaying(false);
      await wait(180);
      const paused = await audio.native.send("status");
      await wait(150);
      check(!paused.playing && paused.time === (await audio.native.send("status")).time,"native pause");
      const device = await audio.native.send("device",{...audio.nativeOptions(),device:names[0]});
      check(device.ok,"native device selection");
      const stale = playTrackAt(0,true);
      await playTrackAt(1,false);
      await stale;
      check(audio.native.id && !state.isPlaying && currentTrack().title==="B","rapid changes");
      result+=", WASAPI";
    } else result+=", no audio device";
  }
  removeQueueItems(new Set(queue));
  toggleSettings(false);
  Object.assign(settings,DEFAULT_SETTINGS);
  applySound(false);
  return result;
}
