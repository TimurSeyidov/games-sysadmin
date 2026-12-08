import { fetchBytes } from './assets.js';
// WebAudio-based sound: event sounds, timeline-synced stream sounds and the AS2 Sound class.
export class SoundSystem {
  constructor(player) {
    this.player = player;
    this.ctx = null;
    this.master = null;
    this.buffers = new Map();
    this.active = new Set(); // {src, gain, soundId, owner(mc raw), soundObj}
    this.streams = new Map(); // mc raw -> {src, gain, startFrame}
    this.globalVolume = 1;
    this.targetVolume = new Map(); // mc raw -> 0..1 (from Sound(mc).setVolume)
    this.unlocked = false;
  }

  ensure() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.master.connect(this.ctx.destination);
    }
    return this.ctx;
  }
  unlock() {
    const ctx = this.ensure();
    if (ctx && ctx.state !== 'running') ctx.resume();
    this.unlocked = true;
  }

  buffer(file) {
    if (!file) return Promise.resolve(null);
    let p = this.buffers.get(file);
    if (!p) {
      const ctx = this.ensure();
      p = fetchBytes(this.player.assets.url(file))
        .then((ab) => new Promise((res, rej) => ctx.decodeAudioData(ab, res, rej)))
        .catch((e) => { console.warn('audio', file, e); return null; });
      p.then((b) => { p.value = b; });
      this.buffers.set(file, p);
    }
    return p;
  }
  preload(files) { return Promise.all(files.map((f) => this.buffer(f))); }

  volumeFor(mc) {
    let v = this.globalVolume;
    for (let o = mc; o; o = o.$parent) {
      const tv = this.targetVolume.get(o);
      if (tv !== undefined) v *= tv;
    }
    return v;
  }

  $play(file, { offset = 0, loops = 1, volume = 1, onEnd, rec }) {
    const ctx = this.ensure();
    if (!ctx) return null;
    // Before the first user gesture the browser keeps the context suspended: sources started
    // now would pile up and all play at once on the first click. Flash would have played them
    // in the past, so they are simply dropped.
    if (!this.unlocked && ctx.state !== 'running') return null;
    const entry = rec || {};
    entry.stopped = false;
    const start = (buf) => {
      if (!buf || entry.stopped) return;
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const gain = ctx.createGain();
      gain.gain.value = volume;
      src.connect(gain).connect(this.master);
      let remaining = Math.max(1, loops | 0);
      if (remaining > 1) {
        // emulate a finite loop count
        src.loop = true;
        const total = buf.duration * remaining - offset;
        src.start(0, offset % buf.duration);
        src.stop(ctx.currentTime + total);
      } else {
        src.start(0, Math.min(offset, buf.duration));
      }
      entry.src = src;
      entry.gain = gain;
      entry.startedAt = ctx.currentTime - offset;
      entry.duration = buf.duration;
      src.onended = () => {
        if (entry.src !== src) return;
        this.active.delete(entry);
        entry.src = null;
        if (!entry.stopped && onEnd) onEnd();
      };
    };
    const p = this.buffer(file);
    if (p.value) start(p.value); else p.then(start);
    this.active.add(entry);
    return entry;
  }
  $stop(entry) {
    if (!entry) return;
    entry.stopped = true;
    try { entry.src && entry.src.stop(); } catch (e) { /* already stopped */ }
    entry.src = null;
    this.active.delete(entry);
  }

  // ---- timeline sounds ------------------------------------------------------------------------
  startEvent(soundId, info, mc) {
    const def = this.player.movie.chars[soundId];
    if (!def || !def.file) return;
    if (info && info.stop) {
      for (const e of [...this.active]) if (e.soundId === soundId) this.$stop(e);
      return;
    }
    if (info && info.nomult) {
      for (const e of this.active) if (e.soundId === soundId && e.src) return;
    }
    this.$play(def.file, { loops: (info && info.loops) || 1, volume: this.volumeFor(mc), rec: { soundId, owner: mc } });
  }

  syncStream(mc, prevFrame, natural) {
    const st = mc.$def.stream;
    if (!st || !st.file) return;
    const f = mc.$frame;
    const inRange = f >= st.start && f <= st.end;
    const cur = this.streams.get(mc);
    if (!mc.$playing || !inRange || mc.$removed) {
      if (cur) this.stopStream(mc);
      // a stopped clip whose stream starts here: Flash plays nothing
      return;
    }
    if (cur && natural && f === prevFrame + 1) return; // keep playing
    if (cur) this.stopStream(mc);
    const offset = (f - st.start) / this.player.fps;
    const e = this.$play(st.file, { offset, volume: this.volumeFor(mc), rec: { stream: true, owner: mc } });
    if (e) this.streams.set(mc, e);
  }
  stopStream(mc) {
    const e = this.streams.get(mc);
    if (e) { this.$stop(e); this.streams.delete(mc); }
  }
  pauseStream(mc) { this.stopStream(mc); }
  resumeStream() { /* restarted by syncStream on the next frame */ }

  stopAll() {
    for (const e of [...this.active]) this.$stop(e);
    this.streams.clear();
  }

  refreshVolumes() {
    if (!this.ctx) return;
    for (const e of this.active) {
      if (!e.gain) continue;
      const v = e.soundObj ? e.soundObj.$effectiveVolume() : this.volumeFor(e.owner);
      e.gain.gain.value = v;
    }
  }
}

// AS2 `Sound` class factory bound to a player.
export function makeSoundClass(player) {
  const sys = player.sound;
  return class Sound {
    constructor(target) {
      this.$target = target && target.$raw ? target.$raw : null;
      this.$soundId = null;
      this.$entries = new Set();
      this.$volume = 100;
      this.$pan = 0;
      this.onSoundComplete = undefined;
    }
    $effectiveVolume() {
      const own = this.$target ? 1 : 1;
      return own * sys.volumeFor(this.$target) * (this.$target ? 1 : 1);
    }
    attachSound(linkage) {
      const id = player.movie.exports[linkage];
      if (id === undefined) return;
      this.$soundId = id;
    }
    start(offset, loops) {
      if (this.$soundId == null) return;
      const def = player.movie.chars[this.$soundId];
      if (!def || !def.file) return;
      const e = sys.$play(def.file, {
        offset: +offset || 0,
        loops: +loops || 1,
        volume: sys.volumeFor(this.$target),
        rec: { soundId: this.$soundId, owner: this.$target, soundObj: this },
        onEnd: () => {
          this.$entries.delete(e);
          if (typeof this.onSoundComplete === 'function') player.callHandler(this, 'onSoundComplete');
        },
      });
      if (e) this.$entries.add(e);
    }
    stop(linkage) {
      if (linkage !== undefined) {
        const id = player.movie.exports[linkage];
        for (const e of [...sys.active]) if (e.soundId === id) sys.$stop(e);
        return;
      }
      if (!this.$target || this.$target === player.root) {
        // stop everything started through any Sound object / timeline (Flash semantics for global sounds)
        for (const e of [...this.$entries]) sys.$stop(e);
        if (!this.$target) return;
      }
      for (const e of [...sys.active]) {
        for (let o = e.owner; o; o = o.$parent) if (o === this.$target) { sys.$stop(e); break; }
      }
    }
    setVolume(v) {
      v = Math.max(0, +v || 0);
      this.$volume = v;
      if (!this.$target || this.$target === player.root) sys.globalVolume = v / 100;
      else sys.targetVolume.set(this.$target, v / 100);
      sys.refreshVolumes();
    }
    getVolume() { return this.$volume; }
    setPan(p) { this.$pan = +p || 0; }
    getPan() { return this.$pan; }
    setTransform() {}
    getTransform() { return { ll: 100, lr: 0, rr: 100, rl: 0 }; }
    get position() {
      for (const e of this.$entries) if (e.src) return Math.max(0, (sys.ctx.currentTime - e.startedAt) * 1000);
      return 0;
    }
    get duration() {
      const def = player.movie.chars[this.$soundId];
      const p = def && sys.buffers.get(def.file);
      return p && p.value ? p.value.duration * 1000 : 0;
    }
    loadSound() {}
    getBytesLoaded() { return 1; }
    getBytesTotal() { return 1; }
  };
}
