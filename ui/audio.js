// Audio engine supporting both the built-in soothing Web Audio ambient synth
// AND imported local audio files (<audio> element), plus a live spectrum array.

class PlayerAudioEngine {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.filter = null;
    this.analyser = null;
    this.freqData = null;
    this.volume = 0.68;
    this.enabled = true;
    this.playing = false;
    this.playbackRate = 1.0;
    this.lastChordIndex = -1;

    this.native = new NativeOutput();
    this.decks = [this.deck(),this.deck()];
    this.active = this.decks[0];
    this.usingLocalFile = false;
    this.options = {eq:[0,0,0,0,0],smooth:true};
    this.eqBypassed = false;
    this.suspendTimer = 0;
    this.vizLevels = new Float32Array(64);
    this.vizShape = new Float32Array(0);
    this.vizShapeCount = 0;
    this.powLut = new Float32Array(256);
    for (let i = 0; i < 256; i++) {
      const v = Math.pow(i / 255, 0.65) * 1.15;
      this.powLut[i] = v < 0.12 ? 0.12 : (v > 0.98 ? 0.98 : v);
    }

  }

  get audioEl() { return this.native.id ? this.native.media : this.active.media; }
  get spare() { return this.decks.find(d => d !== this.active); }

  deck() {
    const media = new Audio();
    media.preload = "auto";
    media.crossOrigin = "anonymous";
    const deck = {media};
    for (const name of ["ended","error","playing","timeupdate","seeked","ratechange","pause","waiting","seeking"]) {
      media.addEventListener(name, () => {
        if (this.audioEl !== media || !this.usingLocalFile) return;
        if (name === "ended") this.onLocalEnded?.();
        else if (name === "error") {
          if (media.getAttribute("src")) this.onLocalError?.();
        } else this.onEvent?.(name);
      });
    }
    return deck;
  }

  ensureContext() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return false;
      this.ctx = new AudioCtx();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0;

      this.filter = this.ctx.createBiquadFilter();
      this.filter.type = "lowpass";
      this.filter.frequency.value = 920;
      this.filter.Q.value = 0.6;

      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 64;
      this.analyser.smoothingTimeConstant = 0.82;
      this.freqData = new Uint8Array(this.analyser.frequencyBinCount);

      this.filter.connect(this.master);
      this.bus = this.ctx.createGain();
      this.master.connect(this.bus);
      this.bands = [60,250,1000,4000,12000].map(hz => {
        const filter = this.ctx.createBiquadFilter();
        filter.type = "peaking";
        filter.frequency.value = hz;
        filter.Q.value = 1;
        return filter;
      });
      for (let i = 0; i < this.bands.length - 1; i++) this.bands[i].connect(this.bands[i + 1]);
      // Protect against peaks after loudness compensation, without adding
      // compressor latency to the normal unprocessed path.
      this.limiter = this.ctx.createDynamicsCompressor();
      this.limiter.threshold.value = -2;
      this.limiter.knee.value = 2;
      this.limiter.ratio.value = 18;
      this.limiter.attack.value = 0.002;
      this.limiter.release.value = 0.2;
      this.limiter.connect(this.analyser);
      this.limited = false;
      this.eqBypassed = true;
      this.bus.connect(this.analyser);
      this.analyser.connect(this.ctx.destination);
      for (const d of this.decks) {
        d.mix = this.ctx.createGain();
        d.level = this.ctx.createGain();
        d.meter = this.ctx.createAnalyser();
        d.meter.fftSize = 2048;
        d.samples = new Float32Array(d.meter.fftSize);
        d.input = this.ctx.createMediaElementSource(d.media);
        d.input.connect(d.meter).connect(d.level).connect(d.mix).connect(this.bus);
      }
      this.configure(this.options);
    }
    clearTimeout(this.suspendTimer);
    this.suspendTimer = 0;
    if (this.ctx.state === "suspended") this.ctx.resume().catch(() => {});
    return true;
  }

  suspendContext(delayMs = 260) {
    clearTimeout(this.suspendTimer);
    if (!this.ctx) return;
    if (delayMs <= 0) {
      if (this.ctx.state === "running") this.ctx.suspend().catch(() => {});
      return;
    }
    this.suspendTimer = setTimeout(() => {
      this.suspendTimer = 0;
      if ((!this.playing || this.native.id) && this.ctx?.state === "running") {
        this.ctx.suspend().catch(() => {});
      }
    }, delayMs);
  }

  nativeOptions() {
    return {...this.options,volume:this.volume,speed:this.playbackRate};
  }

  configure(options) {
    this.options = options;
    if (this.native.id) void this.native.send("settings",this.nativeOptions());
    if (!this.ctx) return;
    const flatEq = !options.eq || options.eq.every(v => !v);
    const needLim = !!options.normalize;
    if (this.limited !== needLim || this.eqBypassed !== flatEq) {
      this.limited = needLim;
      this.eqBypassed = flatEq;
      const dest = this.limited ? this.limiter : this.analyser;
      this.bus.disconnect();
      this.bands.at(-1).disconnect();
      if (flatEq) {
        this.bus.connect(dest);
      } else {
        this.bus.connect(this.bands[0]);
        this.bands.at(-1).connect(dest);
      }
    }
    if (!flatEq) {
      this.bands.forEach((b,i) => b.gain.setTargetAtTime(options.eq[i],this.ctx.currentTime,0.025));
      // Leave headroom for positive EQ boosts.
      this.bus.gain.setTargetAtTime(10 ** (-Math.max(0,...options.eq)/20),this.ctx.currentTime,0.025);
    } else {
      this.bus.gain.setTargetAtTime(1,this.ctx.currentTime,0.025);
    }
    for (const d of this.decks) if (!options.normalize) d.level.gain.setTargetAtTime(1,this.ctx.currentTime,0.2);
  }

  // Slow RMS matching for streams. Ignore silence and avoid boosting quiet gaps.
  measure() {
    const d = this.active;
    if (!this.options.normalize || !d.meter || this.native.id || d.media.paused) return;
    d.meter.getFloatTimeDomainData(d.samples);
    let power = 0;
    for (const sample of d.samples) power += sample * sample;
    power /= d.samples.length;
    if (power < 0.0004) return;
    d.power = d.power ? 0.95*d.power + 0.05*power : power;
    const target = Math.min(2,Math.max(0.25,0.126/Math.sqrt(d.power)));
    d.level.gain.setTargetAtTime(target,this.ctx.currentTime,1.5);
  }

  setVolume(val) {
    this.volume = Math.max(0,Math.min(1,val));
    for (const d of this.decks) d.media.volume = this.volume;
    if (this.native.id) this.configure(this.options);
    if (this.master && this.playing && !this.usingLocalFile)
      this.master.gain.setTargetAtTime(this.volume * 0.16,this.ctx.currentTime,0.12);
  }

  setPlaybackRate(rate) {
    if (this.playbackRate === rate) return;
    this.playbackRate = rate;
    for (const d of this.decks) d.media.playbackRate = rate;
    if (this.native.id) {
      this.native.media.playbackRate = rate;
      this.configure(this.options);
    }
  }

  ramp(d,value,seconds) {
    if (!d.mix) return;
    const gain = d.mix.gain, now = this.ctx.currentTime;
    const initial = gain.value;
    gain.cancelScheduledValues(now);
    gain.setValueAtTime(initial,now);
    if (seconds) gain.linearRampToValueAtTime(value,now+seconds);
    else gain.setValueAtTime(value,now);
  }

  release(d) {
    clearTimeout(d.pauseTimer);
    d.media.pause();
    if (d.media.hasAttribute("src")) {
      d.media.removeAttribute("src");
      d.media.load();
    }
    d.power = 0;
    if (d.level) {
      d.level.gain.cancelScheduledValues(this.ctx.currentTime);
      d.level.gain.value = 1;
    }
  }

  load(d,url,time = 0) {
    this.release(d);
    d.media.src = url;
    d.media.volume = this.volume;
    d.media.playbackRate = this.playbackRate;
    if (time > 0) d.media.currentTime = time;
  }

  useLocalAudio(url,time = 0) {
    if (this.native.id) this.native.clear();
    this.usingLocalFile = true;
    this.ensureContext();
    this.load(this.active,url,time);
    this.ramp(this.active,0,0);
    this.master?.gain.setTargetAtTime(0,this.ctx.currentTime,0.04);
  }

  promote(fade) {
    this.ensureContext();
    const old = this.active;
    this.active = this.spare;
    this.usingLocalFile = true;
    this.ramp(old,0,fade);
    this.busyUntil = performance.now() + fade*1000 + 50;
    if (fade) old.pauseTimer = setTimeout(() => this.release(old),fade*1000+30);
    else this.release(old);
    this.ramp(this.active,0,0);
    this.entryFade = fade;
  }

  clearLocalAudio() {
    this.usingLocalFile = false;
    this.playing = false;
    this.busyUntil = 0;
    this.entryFade = null;
    if (this.native.id) this.native.clear();
    for (const d of this.decks) this.release(d);
    this.lastChordIndex = -1;
    this.master?.gain.setTargetAtTime(0,this.ctx.currentTime,0.04);
    this.suspendContext(160);
  }

  useDemoSynth() {
    this.clearLocalAudio();
  }

  seekLocal(time) {
    if (!this.usingLocalFile) return;
    if (this.native.id) return this.native.seek(time);
    if (!this.spare.media.paused) this.release(this.spare);
    if (this.playing) this.ramp(this.active,1,0.03);
    this.audioEl.currentTime = Math.max(0,time);
  }

  getLocalTime() {
    if (this.native.id) return this.native.position();
    return this.usingLocalFile ? this.audioEl.currentTime || 0 : null;
  }

  start() {
    this.playing = true;
    if (this.native.id) {
      this.suspendContext(0);
      return this.native.play(true);
    }
    if (!this.ensureContext() && !this.usingLocalFile) return;
    if (this.usingLocalFile) {
      const d = this.active;
      clearTimeout(d.pauseTimer);
      this.ramp(d,1,this.entryFade ?? (this.options.smooth ? 0.12 : 0));
      this.entryFade = null;
      d.media.play().catch(e => {
        if (this.audioEl === d.media && e.name === "NotAllowedError") this.onBlocked?.();
      });
      return;
    }
    this.lastChordIndex = -1;
    this.master.gain.setTargetAtTime(this.volume*0.16,this.ctx.currentTime,0.15);
  }

  stop() {
    this.playing = false;
    if (this.native.id) return this.native.play(false);
    const d = this.active;
    if (!this.spare.media.paused) this.release(this.spare);
    clearTimeout(d.pauseTimer);
    if (this.usingLocalFile && !d.media.paused && this.options.smooth && d.mix) {
      this.ramp(d,0,0.12);
      d.pauseTimer = setTimeout(() => { d.media.pause(); this.suspendContext(120); },125);
    } else {
      d.media.pause();
      this.suspendContext(180);
    }
    this.master?.gain.setTargetAtTime(0,this.ctx.currentTime,0.04);
  }

  update(currentTime, chords) {
    if (this.usingLocalFile || !this.playing || !this.enabled || !this.ctx || !chords || !chords.length) return;
    const chordDuration = 4.6;
    const chordIdx = Math.floor(currentTime / chordDuration) % chords.length;
    if (chordIdx === this.lastChordIndex) return;
    this.lastChordIndex = chordIdx;
    this.triggerChord(chords[chordIdx], chordDuration);
  }

  triggerChord(freqs, duration) {
    const now = this.ctx.currentTime;
    const scaledDur = duration / Math.max(0.5, this.playbackRate);
    freqs.forEach((f, idx) => {
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = idx === 0 ? "triangle" : "sine";
      osc.frequency.setValueAtTime(f * (1 + (idx - 1.5) * 0.0018), now);

      g.gain.setValueAtTime(0.0001, now);
      g.gain.linearRampToValueAtTime(idx === 0 ? 0.32 : 0.22, now + 0.5);
      g.gain.exponentialRampToValueAtTime(0.08, now + scaledDur * 0.8);
      g.gain.exponentialRampToValueAtTime(0.0001, now + scaledDur + 1.1);

      osc.connect(g);
      g.connect(this.filter);
      osc.start(now);
      osc.stop(now + scaledDur + 1.2);
    });
  }

  getVisualizerLevels(barCount, nowMs) {
    const out = this.vizLevels.length >= barCount ? this.vizLevels : (this.vizLevels = new Float32Array(barCount));
    if (!this.playing) {
      for (let i = 0; i < barCount; i++) out[i] = 0.08;
      return out;
    }

    let hasRealSignal = false;
    if (this.analyser && this.freqData && this.enabled && this.usingLocalFile) {
      this.analyser.getByteFrequencyData(this.freqData);
      let sum = 0;
      const fd = this.freqData;
      const fdLen = fd.length;
      for (let i = 0; i < fdLen; i++) sum += fd[i];
      if (sum > 80) {
        hasRealSignal = true;
        const scale = 20 / barCount;
        const lut = this.powLut;
        for (let i = 0; i < barCount; i++) {
          const idx = Math.min(fdLen - 1, (i * scale) | 0);
          out[i] = lut[fd[idx]];
        }
      }
    }

    // Smooth organic harmonic wave for the soothing ambient synth (and silent fallback)
    if (!hasRealSignal) {
      if (this.vizShapeCount !== barCount) {
        this.vizShapeCount = barCount;
        this.vizShape = new Float32Array(barCount);
        const inv = Math.PI / Math.max(1, barCount - 1);
        for (let i = 0; i < barCount; i++) this.vizShape[i] = 0.48 + Math.sin(i * inv) * 0.62;
      }
      const shapeArr = this.vizShape;
      const t = nowMs * 0.0042 * this.playbackRate;
      const t2 = t * 1.48;
      for (let i = 0; i < barCount; i++) {
        const w = 0.38 + 0.32 * Math.sin(t + i * 0.52) + 0.24 * Math.cos(t2 - i * 0.41);
        const v = w * shapeArr[i];
        out[i] = v < 0.12 ? 0.12 : (v > 0.95 ? 0.95 : v);
      }
    }
    return out;
  }
}
