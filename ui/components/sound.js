const soundControl = id => document.getElementById(id);
const soundPresets = {
  "平直":[0,0,0,0,0], "低音增强":[5,3,0,0,1], "人声":[-2,0,3,2,0],
  "清亮":[-1,-1,0,2,4], "摇滚":[4,1,-2,2,4]
};

function syncOutputLabel() {
  soundControl("outputStatus").textContent = state.trackLoading ? "正在加载" :
    audio.native.id ? "WASAPI · 共享" : audio.usingLocalFile ? "流式播放" : "待机";
}

function applySound(persist = true) {
  if (!Array.isArray(settings.eq) || settings.eq.length !== 5) settings.eq = [0,0,0,0,0];
  settings.eq = settings.eq.map(x => clamp(Number(x)||0,-12,12));
  settings.fade = clamp(Number(settings.fade)||0,0,12);
  for (const id of ["normalize","smooth"]) soundControl(id).checked = !!settings[id];
  soundControl("outputEngine").value = settings.outputEngine;
  soundControl("engineHint").textContent = wantsNative() ?
    "共享模式，整首解码后播放。大文件和不支持的格式自动切回流式。原生倍速会改变音调。" :
    "边加载边播放，适合在线听歌。可选设备取决于系统授权。";
  soundControl("fade").value = settings.fade;
  soundControl("fade").disabled = !state.clientConfig.preloadNext;
  soundControl("fadeValue").textContent = settings.fade ? settings.fade + " 秒" : "关闭";
  soundControl("fadeHint").textContent = !state.clientConfig.preloadNext ? "开启预加载后可连续衔接。" :
    settings.fade ? "自动切歌时叠加两首歌，短曲会自动缩短过渡。" :
    wantsNative() ? "下一首就绪后，直接衔接两首歌的音频帧。" : "预先缓冲下一首。专辑无缝衔接请选原生引擎。";
  syncRangeFill(soundControl("fade"));
  const preset = Object.keys(soundPresets).find(k => soundPresets[k].every((v,i) => v === settings.eq[i]));
  soundControl("eqPreset").value = preset || "自定义";
  window.syncGlassSelect?.(soundControl("outputEngine"));
  window.syncGlassSelect?.(soundControl("eqPreset"));
  soundControl("eqBands").querySelectorAll("input").forEach((input,i) => {
    input.value = settings.eq[i];
    input.nextElementSibling.textContent = (settings.eq[i]>0?"+":"") + settings.eq[i] + " dB";
    syncRangeFill(input);
  });
  audio.configure({eq:settings.eq,smooth:settings.smooth,normalize:settings.normalize,
    fade:state.clientConfig.preloadNext ? settings.fade : 0,device:settings.nativeDevice});
  syncOutputLabel();
  if (persist) saveSettings();
}

async function refreshOutputs() {
  const sel = soundControl("outputDevice");
  const native = wantsNative();
  const key = native ? "nativeDevice" : "webDevice";
  const options = [new Option("跟随系统","")];
  try {
    if (native) {
      const {names} = await audio.native.send("devices");
      for (const name of names || []) options.push(new Option(name,name));
    } else if (window.AudioContext?.prototype.setSinkId) {
      const list = await navigator.mediaDevices.enumerateDevices();
      for (const d of list.filter(d => d.kind === "audiooutput" && d.deviceId && d.deviceId !== "default"))
        options.push(new Option(d.label || "音频设备 " + options.length,d.deviceId));
      if (navigator.mediaDevices.selectAudioOutput) options.push(new Option("选择其他设备…","choose"));
    }
  } catch { /* System default remains selectable. */ }
  if (native !== wantsNative()) return;
  if (!native && options.length === 1 && window.pywebview?.api?.prepare_audio) {
    soundControl("engineHint").textContent = "系统仅提供默认输出。选择原生引擎可直接列出 Windows 音频设备。";
  }
  sel.replaceChildren(...options);
  sel.value = options.some(o => o.value === settings[key]) ? settings[key] : "";
  sel.disabled = options.length === 1;
  window.syncGlassSelect?.(sel);
}

async function routeOutput(device,native) {
  const key = native ? "nativeDevice" : "webDevice";
  try {
    if (native) {
      if (audio.native.id) {
        const res = await audio.native.send("device",{...audio.nativeOptions(),device});
        if (!res.ok) throw Error();
      }
    } else {
      if (device === "choose") device = (await navigator.mediaDevices.selectAudioOutput()).deviceId;
      audio.ensureContext();
      await audio.ctx.setSinkId(device);
    }
    settings[key] = device;
    applySound();
  } catch { showToast("无法切换输出设备，已保留原设置"); }
  void refreshOutputs();
}

function restartOutput() {
  applySound();
  void refreshOutputs();
  if (currentTrack()?.source !== "demo" && queue.length && (audio.usingLocalFile || state.trackLoading))
    void playTrackAt(state.trackIndex,state.isPlaying,audio.getLocalTime() ?? state.currentTime);
}

function resetSoundSettings() {
  for (const key of ["outputEngine","nativeDevice","webDevice","normalize","smooth","fade","eq","playbackRate","audioLevel"]) {
    settings[key] = DEFAULT_SETTINGS[key];
  }
  applySettings();
  if (audio.ctx?.setSinkId) void audio.ctx.setSinkId("").catch(()=>{});
  restartOutput();
}

function bindSoundSettings() {
  const engine = soundControl("outputEngine");
  engine.options[1].disabled = !window.pywebview?.api?.prepare_audio;
  if (engine.options[1].disabled) settings.outputEngine = "web";
  engine.onchange = () => { settings.outputEngine = engine.value; restartOutput(); };
  const output = soundControl("outputDevice");
  output.onchange = () => void routeOutput(output.value,wantsNative());
  navigator.mediaDevices?.addEventListener("devicechange",refreshOutputs);
  if (settings.webDevice) void routeOutput(settings.webDevice,false);
  for (const id of ["normalize","smooth"]) soundControl(id).onchange = e => {
    settings[id] = e.target.checked;
    applySound();
  };
  soundControl("fade").oninput = e => { settings.fade = Number(e.target.value); applySound(); };
  const presets = soundControl("eqPreset");
  for (const key of Object.keys(soundPresets)) presets.add(new Option(key,key));
  presets.add(new Option("自定义","自定义"));
  presets.lastElementChild.disabled = true;
  presets.onchange = () => { settings.eq = [...soundPresets[presets.value]]; applySound(); };
  for (const [i,label] of ["60 Hz","250 Hz","1 kHz","4 kHz","12 kHz"].entries()) {
    const row = document.createElement("label");
    row.innerHTML = label + '<input type="range" min="-12" max="12" step="1"><output></output>';
    row.querySelector("input").oninput = e => { settings.eq[i] = Number(e.target.value); applySound(); };
    soundControl("eqBands").append(row);
  }
  soundControl("resetSound").onclick = resetSoundSettings;
  window.enhanceGlassSelects?.(document.querySelector('[data-settings-pane="sound"]'));
  applySound(false);
}
