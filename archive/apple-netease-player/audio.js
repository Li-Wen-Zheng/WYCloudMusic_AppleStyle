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

    this.audioEl.addEventListener("ended", () => {
      if (this.usingLocalFile && this.onLocalEnded) this.onLocalEnded();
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
    this.audioEl.src = url;
    this.audioEl.volume = this.volume;
    this.audioEl.muted = !this.enabled;
    this.audioEl.playbackRate = this.playbackRate;
    this.audioEl.currentTime = startTime;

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
    const out = new Array(barCount).fill(0.08);
    if (!this.playing) return out;

    let hasRealSignal = false;
    if (this.analyser && this.freqData && this.enabled && this.usingLocalFile) {
      this.analyser.getByteFrequencyData(this.freqData);
      let sum = 0;
      for (let i = 0; i < this.freqData.length; i++) sum += this.freqData[i];
      if (sum > 80) {
        hasRealSignal = true;
        for (let i = 0; i < barCount; i++) {
          const idx = Math.min(this.freqData.length - 1, Math.floor((i / barCount) * 20));
          const val = Math.pow(this.freqData[idx] / 255, 0.65) * 1.15;
          out[i] = Math.max(0.12, Math.min(0.98, val));
        }
      }
    }

    // Smooth organic harmonic wave for the soothing ambient synth (and silent fallback)
    if (!hasRealSignal) {
      const t = nowMs * 0.0042 * this.playbackRate;
      for (let i = 0; i < barCount; i++) {
        const shape = Math.sin((i / (barCount - 1)) * Math.PI);
        const w =
          0.38 +
          0.32 * Math.sin(t + i * 0.52) +
          0.24 * Math.cos(t * 1.48 - i * 0.41);
        out[i] = Math.max(0.12, Math.min(0.95, w * (0.48 + shape * 0.62)));
      }
    }
    return out;
  }
}
