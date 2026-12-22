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

    // Local audio support
    this.audioEl = new Audio();
    this.audioEl.preload = "auto";
    this.audioEl.crossOrigin = "anonymous";
    this.mediaSource = null;
    this.usingLocalFile = false;
    this.onLocalEnded = null;
    this.onLocalError = null;
    this.vizLevels = new Float32Array(64);
    this.vizShape = new Float32Array(0);
    this.vizShapeCount = 0;
    this.powLut = new Float32Array(256);
    for (let i = 0; i < 256; i++) {
      const v = Math.pow(i / 255, 0.65) * 1.15;
      this.powLut[i] = v < 0.12 ? 0.12 : (v > 0.98 ? 0.98 : v);
    }

    this.audioEl.addEventListener("ended", () => {
      if (this.usingLocalFile && this.onLocalEnded) this.onLocalEnded();
    });
    this.audioEl.addEventListener("error", () => {
      if (this.usingLocalFile && this.audioEl.getAttribute("src") && this.onLocalError) {
        this.onLocalError();
      }
    });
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
      this.master.connect(this.analyser);
      this.analyser.connect(this.ctx.destination);
    }
    if (this.ctx.state === "suspended") {
      this.ctx.resume().catch(() => {});
    }
    return true;
  }

  setVolume(val) {
    this.volume = Math.max(0, Math.min(1, val));
    this.audioEl.volume = this.volume;
    if (this.master && this.ctx && this.playing && this.enabled && !this.usingLocalFile) {
      this.master.gain.setTargetAtTime(this.volume * 0.16, this.ctx.currentTime, 0.12);
    }
  }

  setPlaybackRate(rate) {
    this.playbackRate = rate;
    this.audioEl.playbackRate = rate;
  }

  setEnabled(enabled) {
    this.enabled = enabled;
    if (this.usingLocalFile) {
      this.audioEl.muted = !enabled;
      return;
    }
    if (!this.ctx || !this.master) return;
    if (!enabled) {
      this.master.gain.setTargetAtTime(0, this.ctx.currentTime, 0.18);
    } else if (this.playing) {
      this.master.gain.setTargetAtTime(this.volume * 0.16, this.ctx.currentTime, 0.25);
    }
  }

  useLocalAudio(url, startTime = 0) {
    this.usingLocalFile = true;
    if (this._pendingSeekHandler) {
      this.audioEl.removeEventListener("loadedmetadata", this._pendingSeekHandler);
      this._pendingSeekHandler = null;
    }
    this.audioEl.src = url;
    this.audioEl.volume = this.volume;
    this.audioEl.muted = !this.enabled;
    this.audioEl.playbackRate = this.playbackRate;
    if (startTime > 0) {
      const seekTarget = startTime;
      const onMeta = () => {
        this._pendingSeekHandler = null;
        if (this.usingLocalFile && isFinite(this.audioEl.duration)) {
          this.audioEl.currentTime = Math.max(0, Math.min(this.audioEl.duration - 0.1, seekTarget));
        }
      };
      this._pendingSeekHandler = onMeta;
      this.audioEl.addEventListener("loadedmetadata", onMeta, { once: true });
    }

    if (this.ensureContext() && !this.mediaSource) {
      try {
        this.mediaSource = this.ctx.createMediaElementSource(this.audioEl);
        this.mediaSource.connect(this.analyser);
      } catch {
        // Fallback silently if already connected
      }
    }
    if (this.master && this.ctx) {
      this.master.gain.setTargetAtTime(0, this.ctx.currentTime, 0.1);
    }
    if (this.playing) {
      this.audioEl.play().catch(() => {});
    }
  }

  clearLocalAudio() {
    this.usingLocalFile = false;
    this.audioEl.pause();
    this.audioEl.removeAttribute("src");
    this.lastChordIndex = -1;
    if (this.ctx && this.master) {
      this.master.gain.setTargetAtTime(0, this.ctx.currentTime, 0.1);
    }
  }

  useDemoSynth() {
    this.usingLocalFile = false;
    this.audioEl.pause();
    this.lastChordIndex = -1;
    if (this.playing && this.enabled && this.ensureContext()) {
      this.master.gain.setTargetAtTime(this.volume * 0.16, this.ctx.currentTime, 0.25);
    }
  }

  seekLocal(timeSec) {
    if (this.usingLocalFile && isFinite(this.audioEl.duration)) {
      this.audioEl.currentTime = Math.max(0, Math.min(this.audioEl.duration, timeSec));
    }
  }

  getLocalTime() {
    return this.usingLocalFile ? this.audioEl.currentTime || 0 : null;
  }

  start() {
    this.playing = true;
    if (this.usingLocalFile) {
      this.audioEl.play().catch(() => {});
      return;
    }
    if (!this.enabled) return;
    if (!this.ensureContext()) return;
    this.lastChordIndex = -1;
    this.master.gain.setTargetAtTime(this.volume * 0.16, this.ctx.currentTime, 0.35);
  }

  stop() {
    this.playing = false;
    if (this.usingLocalFile) {
      this.audioEl.pause();
    }
    if (this.ctx && this.master) {
      this.master.gain.setTargetAtTime(0, this.ctx.currentTime, 0.25);
    }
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
