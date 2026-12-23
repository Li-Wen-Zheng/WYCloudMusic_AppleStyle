// Bridge commands are ordered, media reads and decoding remain cancellable.
class NativeOutput {
  constructor() {
    this.sequence = Date.now();
    this.commands = Promise.resolve();
    this.media = {currentTime:0, duration:NaN, paused:true, seeking:false, ended:false, playbackRate:1};
    window.__nativeAudioNotify = () => {
      if (this.id && !this.media.paused) {
        clearTimeout(this.timer);
        void this.poll();
      }
    };
  }

  send(action, args = {}) {
    const result = this.commands.then(() => window.pywebview.api.audio({action, ...args}));
    this.commands = result.catch(() => {});
    return result;
  }

  async decode(url, signal) {
    const id = ++this.sequence;
    const query = new URL(url,location.href).searchParams;
    if (url.startsWith("/api/proxy/audio?") && window.pywebview.api.cached_audio) {
      await this.send("reserve",{id});
      signal.throwIfAborted();
      const result = await window.pywebview.api.cached_audio({
        id,
        song: Number(query.get("id")),
        level: query.get("level"),
        ext: query.get("ext"),
        url: query.get("url") || undefined,
      });
      signal.throwIfAborted();
      if (!result.ok) throw Error(result.error || "缓存解码失败");
      return {id,duration:result.duration};
    }
    const response = await fetch(url,{signal});
    const size = Number(response.headers.get("Content-Length"));
    if (!response.ok || !size || size > 64 * 1024 * 1024) {
      void response.body?.cancel();
      throw Error("文件过大或长度未知");
    }
    const bytes = await response.arrayBuffer();
    signal.throwIfAborted();
    if (bytes.byteLength !== size) throw Error("音频不完整");
    await this.send("reserve",{id});
    signal.throwIfAborted();
    const result = await window.pywebview.api.prepare_audio(id,bytes,signal);
    signal.throwIfAborted();
    if (!result.ok) throw Error(result.error || "无法解码");
    return {id,duration:result.duration};
  }

  async activate(decoded, time, playing, options) {
    const result = await this.send("start",{...decoded,...options,time,playing});
    if (!result.ok) throw Error(result.error || "原生输出失败");
    this.adopt(decoded,time,playing,options.speed);
  }

  adopt(decoded,time,playing,speed) {
    this.id = decoded.id;
    Object.assign(this.media,{currentTime:time,duration:decoded.duration,paused:!playing,ended:false,playbackRate:speed});
    this.at = performance.now();
  }

  position() {
    const m = this.media;
    return Math.min(m.duration, m.currentTime + (m.paused || m.ended ? 0 :
      (performance.now() - this.at) * m.playbackRate / 1000));
  }

  nextPollDelay() {
    const m = this.media;
    const rem = isFinite(m.duration) ? (m.duration - this.position()) / Math.max(0.5, m.playbackRate) : 999;
    return rem <= 3.5 ? 100 : 400;
  }

  play(playing) {
    if (!this.id) return;
    if (this.media.ended && playing) this.seek(0);
    this.media.currentTime = this.position();
    this.media.paused = !playing;
    this.at = performance.now();
    void this.send("play",{playing});
    clearTimeout(this.timer);
    if (playing) this.timer = setTimeout(() => this.poll(), 120);
  }

  seek(time) {
    this.media.currentTime = time;
    this.media.ended = false;
    this.at = performance.now();
    void this.send("seek",{time,playing:!this.media.paused});
    if (!this.media.paused) {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.poll(), this.nextPollDelay());
    }
  }

  async poll() {
    const id = this.id, at = this.at;
    if (!id || this.media.paused) return;
    const s = await this.send("status");
    if (id !== this.id || this.media.paused) return;
    clearTimeout(this.timer);
    if (at === this.at) {
      if (!s.ok) return this.onFailure();
      if (id !== s.id) return this.onSwitch(s);
      this.media.currentTime = s.time;
      this.at = performance.now();
      this.media.ended = s.ended;
      this.onTime();
      if (s.ended) return this.onEnd();
    }
    this.timer = setTimeout(() => this.poll(), this.nextPollDelay());
  }

  clear() {
    clearTimeout(this.timer);
    this.id = null;
    this.media.paused = true;
    if (window.pywebview?.api?.audio) void this.send("clear");
  }
}
