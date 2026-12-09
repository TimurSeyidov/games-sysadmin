// The player: loads converted movie data, runs the timeline at the movie frame rate,
// executes transpiled AS2 code, dispatches input and renders.
import { MovieClip, Shape, Button, Video } from './display.js';
import { TextField } from './text.js';
import { Assets, net, fetchBytes, inflateText, openCache } from './assets.js';
import { SoundSystem } from './sound.js';
import { AVM } from './avm.js';
import { Renderer } from './render.js';
import { Warmup } from './warmup.js';
import { invert, apply } from './geom.js';

const MOUSE_EVENTS = ['press', 'release', 'releaseOutside', 'rollOver', 'rollOut', 'dragOver', 'dragOut'];
const HANDLER_NAMES = { press: 'onPress', release: 'onRelease', releaseOutside: 'onReleaseOutside', rollOver: 'onRollOver', rollOut: 'onRollOut', dragOver: 'onDragOver', dragOut: 'onDragOut' };

export class Player {
  constructor(canvas, { base = './', scripts, hooks = {} } = {}) {
    this.canvas = canvas;
    this.base = base;
    this.scripts = scripts;
    this.hooks = hooks;
    this.hitByBounds = new Set();
    this.tick = 0;
    this.width = 800;
    this.height = 600;
    this.fps = 24;
    this.queue = [];
    this.keys = { down: new Set(), lastCode: 0, lastAscii: 0, listeners: [] };
    this.mouseListeners = [];
    this.mouseX = 0; this.mouseY = 0;
    this.hover = null; this.pressed = null;
    this.drag = null;
    this.focusField = null;
    this.caretOn = true;
    this.cursorHidden = false;
    this.startTime = performance.now();
    this.MovieClipClass = MovieClip;
    this.TextFieldClass = TextField;
    this.running = false;
    this.paused = false;
  }

  // onProgress(fraction, info): info = {stage: 'download' | 'shapes' | 'video', net, done, total}
  async load(onProgress = () => {}) {
    // movie.json.z holds the asset version, so it is always revalidated and never cached here
    const movieZ = await fetchBytes(this.base + 'data/movie.json.z', { cacheable: false });
    this.movie = JSON.parse(await inflateText(movieZ));
    await openCache(this.movie.version);
    net.total = movieZ.byteLength + (this.movie.bytes || 0);
    this.fps = this.movie.fps;
    this.width = this.movie.w;
    this.height = this.movie.h;
    this.assets = new Assets(this.base, this.movie);
    this.sound = new SoundSystem(this);
    this.avm = new AVM(this);
    this.renderer = new Renderer(this, this.canvas);
    this.warmup = new Warmup(this);
    // 0..0.8: downloads (everything in parallel), then decoding: shapes, then video frames
    const dl = () => Math.min(1, net.total ? net.loaded / net.total : 0);
    net.onChange = () => onProgress(dl() * 0.8, { stage: 'download', net });
    net.onChange();
    const soundFiles = Object.values(this.movie.chars)
      .flatMap((c) => [c.t === 'sound' ? c.file : null, c.stream ? c.stream.file : null])
      .filter(Boolean);
    this.sound.ensure();
    // each part's own time goes to the console, to tell slow downloads from slow decoding
    const t0 = performance.now();
    const timed = (name, p) => p.then((v) => { console.info('[boot]', name, ((performance.now() - t0) / 1000).toFixed(2) + 's'); return v; });
    await Promise.all([
      timed('fonts', this.assets.loadFonts()),
      timed('pack', this.assets.loadPack()),
      timed('videos', this.assets.loadVideos()),
      timed('sounds', this.sound.preload(soundFiles)),
    ]);
    net.onChange = null;
    const shapeIds = Object.entries(this.movie.chars).filter(([, c]) => c.t === 'shape').map(([id]) => +id);
    await this.assets.preloadShapes(shapeIds, (p, done, total) => onProgress(0.8 + p * 0.15, { stage: 'shapes', net, done, total }));
    await this.assets.decodeVideos((p, done, total) => onProgress(0.95 + p * 0.05, { stage: 'video', net, done, total }));
    onProgress(1, { stage: 'done', net });
  }

  // ---- instances ---------------------------------------------------------------------------
  instantiate(id) {
    const def = this.movie.chars[id];
    if (!def) return null;
    switch (def.t) {
      case 'shape': return new Shape(this, def, id);
      case 'sprite': return new MovieClip(this, def, id);
      case 'button': return new Button(this, def, id);
      case 'edit': return this.makeTextField(def, id);
      case 'video': return new Video(this, def, id);
      default: return null;
    }
  }
  makeTextField(def, id) {
    return new TextField(this, def ? { ...def, t: def.t || 'edit' } : { readOnly: true }, id);
  }

  // ---- script execution -----------------------------------------------------------------
  queueFrameAction(mc, frame, k) {
    const key = mc.$id + ':' + frame;
    const list = this.scripts.frames[key];
    if (!list || !list[k - 1]) return;
    this.queue.push({ mc, key: key + '#' + k, body: list[k - 1] });
  }
  drainActions() {
    let guard = 0;
    while (this.queue.length && guard++ < 20000) {
      const a = this.queue.shift();
      if (a.mc.$removed && a.kind !== 'force') continue;
      if (a.fn) { this.$safe(a.fn, a.key); continue; }
      const fn = this.avm.compile(a.key, a.body);
      const self = a.mc.$self;
      const override = this.hooks.beforeFrame && this.hooks.beforeFrame(a.key, self);
      if (override === false) continue;
      this.avm.run(fn, a.this || self, a.scope || self, a.key);
      if (this.hooks.afterFrame) this.hooks.afterFrame(a.key, self);
    }
  }
  $safe(fn, key) {
    try { fn(); } catch (e) { this.avm.errors++; console.warn('AS error in ' + key + ': ' + (e && e.stack ? e.stack.split('\n').slice(0, 14).join(' | ') : e)); }
  }
  // run a clip-event body (onClipEvent / on(...) on an instance): scope = the instance itself
  dispatchClipEvent(mc, ev, immediate = false) {
    const ca = mc.$clipActions;
    if (!ca || !ca[ev]) return false;
    const self = mc.$self;
    ca[ev].forEach((body, i) => {
      const key = `clip:${mc.$parent ? mc.$parent.$id : 0}:${mc.$placeFrame}:${mc.$depth}:${ev}:${i}`;
      const fn = this.avm.compile(key, body);
      if (immediate || ev === 'initialize') this.avm.run(fn, self, self, key);
      else this.queue.push({ mc, fn: () => this.avm.run(fn, self, self, key), key });
    });
    return true;
  }
  // run a DefineButton2 action: scope = the timeline that contains the button
  dispatchButtonAction(btn, ev) {
    const acts = this.scripts.buttons[btn.$id];
    if (!acts || !acts[ev]) return false;
    const parent = btn.$parent;
    if (!parent) return false;
    const self = parent.$self;
    acts[ev].forEach((body, i) => {
      const key = `button:${btn.$id}:${ev}:${i}`;
      const fn = this.avm.compile(key, body);
      this.avm.run(fn, self, self, key);
    });
    return true;
  }
  callHandler(obj, name, ...args) {
    const f = obj && obj[name];
    if (typeof f !== 'function') return false;
    try { f.apply(obj, args); } catch (e) { this.avm.errors++; console.warn('AS error in handler ' + name + ': ' + (e && e.stack ? e.stack.split('\n').slice(0, 14).join(' | ') : e)); }
    return true;
  }

  // ---- main loop ----------------------------------------------------------------------------
  start() {
    globalThis._root = undefined;
    this.root = new MovieClip(this, this.movie.root, 0);
    this.root.$raw.$name = '';
    this.hooks.onStart && this.hooks.onStart(this);
    this.root.$raw.$init();
    this.drainActions();
    this.running = true;
    this.$installInput();
    let last = performance.now();
    let acc = 0;
    const step = 1000 / this.fps;
    const loop = (now) => {
      if (!this.running) return;
      acc += Math.min(250, now - last);
      last = now;
      let n = 0;
      while (acc >= step && n < 4) {
        if (!this.paused) this.$tick();
        acc -= step;
        n++;
      }
      if (n) { this.renderer.render(); this.warmup.update(); }
      this.caretOn = Math.floor(now / 500) % 2 === 0;
      requestAnimationFrame(loop);
    };
    this.renderer.render();
    requestAnimationFrame(loop);
  }

  $tick() {
    this.tick++;
    // 1. advance timelines (pre-order)
    const clips = [];
    const collect = (mc) => {
      clips.push(mc);
      for (const c of mc.$children) {
        const r = c.$raw;
        if (r instanceof MovieClip) collect(r);
        else if (r instanceof Button) for (const bc of r.$allChildren) if (bc instanceof MovieClip || bc.$raw instanceof MovieClip) collect(bc.$raw);
      }
    };
    collect(this.root.$raw);
    for (const mc of clips) {
      if (mc.$removed) continue;
      if (mc.$createdTick === this.tick) continue;
      mc.$advance();
    }
    for (const c of clips) {
      for (const ch of c.$children) if (ch instanceof Button) ch.$ensureInit();
    }
    // 2. enterFrame events
    for (const mc of clips) {
      if (mc.$removed) continue;
      if (mc.$clipActions && mc.$clipActions.enterFrame) this.dispatchClipEvent(mc, 'enterFrame', true);
      const self = mc.$self;
      if (Object.prototype.hasOwnProperty.call(mc, 'onEnterFrame') && typeof mc.onEnterFrame === 'function') {
        this.callHandler(self, 'onEnterFrame');
      }
    }
    // 3. frame actions
    this.drainActions();
    this.hooks.afterTick && this.hooks.afterTick(this);
    this.$updateHover();
  }

  // ---- input ---------------------------------------------------------------------------------
  stageToWorld(x, y) { return [x, y]; }

  $installInput() {
    const cv = this.canvas;
    const pos = (e) => {
      const r = cv.getBoundingClientRect();
      return [((e.clientX - r.left) / r.width) * this.width, ((e.clientY - r.top) / r.height) * this.height];
    };
    cv.addEventListener('pointermove', (e) => {
      [this.mouseX, this.mouseY] = pos(e);
      this.$onMouseMove();
    });
    cv.addEventListener('pointerdown', (e) => {
      this.sound.unlock();
      [this.mouseX, this.mouseY] = pos(e);
      cv.setPointerCapture && cv.setPointerCapture(e.pointerId);
      this.$onMouseDown();
      e.preventDefault();
    });
    cv.addEventListener('pointerup', (e) => {
      [this.mouseX, this.mouseY] = pos(e);
      this.$onMouseUp();
    });
    cv.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('keydown', (e) => this.$onKey(e, true));
    window.addEventListener('keyup', (e) => this.$onKey(e, false));
    window.addEventListener('blur', () => this.keys.down.clear());
  }

  $isInteractive(o) {
    if (o instanceof Button) return o.$enabled;
    const r = o.$raw;
    if (!(r instanceof MovieClip) || !r.$enabled) return false;
    for (const ev of MOUSE_EVENTS) {
      if (typeof r[HANDLER_NAMES[ev]] === 'function' && Object.prototype.hasOwnProperty.call(r, HANDLER_NAMES[ev])) return true;
      if (r.$clipActions && r.$clipActions[ev]) return true;
    }
    return false;
  }

  // clips that take clicks anywhere in their bounding box, not only on their filled pixels
  // (game fixes add to hitByBounds, e.g. thin handwritten labels)
  $inBounds(c, x, y) {
    const b = c.$boundsIn(c.$worldMatrix());
    return !!b && x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h;
  }

  findTarget(x, y, root = this.root.$raw) {
    const kids = root.$children;
    // masks for clipDepth groups
    const maskOf = new Map();
    for (let i = 0; i < kids.length; i++) {
      const c = kids[i];
      if (c.$clipDepth > 0) {
        const lim = c.$clipDepth + (c.$timeline ? -16384 : 0);
        for (let j = i + 1; j < kids.length && kids[j].$depth <= lim; j++) maskOf.set(kids[j], c);
      }
    }
    for (let i = kids.length - 1; i >= 0; i--) {
      const c = kids[i];
      if (!c.$visible || c.$clipDepth > 0 || c.$maskOf) continue;
      const mk = maskOf.get(c);
      if (mk && !mk.$hitPoint(x, y)) continue;
      if (this.$isInteractive(c)) {
        if (this.hitByBounds.has(c.$id) ? this.$inBounds(c, x, y) : c.$hitPoint(x, y)) return c;
        continue;
      }
      const r = c.$raw;
      if (r instanceof MovieClip) {
        if (r.$mask && !r.$mask.$hitPoint(x, y)) continue;
        const t = this.findTarget(x, y, r);
        if (t) return t;
      } else if (r instanceof TextField && r.type === 'input' && r.$hitPoint(x, y)) {
        return r;
      }
    }
    return null;
  }

  $fire(o, ev) {
    if (!o) return;
    if (o instanceof Button) {
      o.$setState(ev === 'press' || ev === 'dragOver' ? 'd' : ev === 'rollOver' || ev === 'release' ? 'o' : 'u');
      this.dispatchButtonAction(o, ev);
      this.callHandler(o, HANDLER_NAMES[ev]);
    } else if (o.$raw instanceof MovieClip) {
      const r = o.$raw;
      if (r.$clipActions && r.$clipActions[ev]) this.dispatchClipEvent(r, ev, true);
      this.callHandler(r.$self, HANDLER_NAMES[ev]);
    }
    this.drainActions();
  }

  $broadcast(name, clipEv) {
    // MovieClip.onMouseDown etc. and onClipEvent(mouseDown) go to every clip
    const visit = (mc) => {
      if (mc.$clipActions && mc.$clipActions[clipEv]) this.dispatchClipEvent(mc, clipEv, true);
      if (Object.prototype.hasOwnProperty.call(mc, name) && typeof mc[name] === 'function') this.callHandler(mc.$self, name);
      for (const c of mc.$children.slice()) if (c.$raw instanceof MovieClip) visit(c.$raw);
    };
    visit(this.root.$raw);
    for (const l of this.mouseListeners.slice()) this.callHandler(l, name);
    this.drainActions();
  }

  $updateHover() {
    const t = this.drag ? this.pressed : this.findTarget(this.mouseX, this.mouseY);
    if (t !== this.hover) {
      const prev = this.hover;
      this.hover = t;
      if (this.pressed) {
        if (prev === this.pressed) this.$fire(prev, 'dragOut');
        else if (t === this.pressed) this.$fire(t, 'dragOver');
      } else {
        if (prev && !(prev instanceof TextField)) this.$fire(prev, 'rollOut');
        if (t && !(t instanceof TextField)) this.$fire(t, 'rollOver');
      }
    }
    let cursor = 'default';
    if (t instanceof TextField) cursor = 'text';
    else if (t && t.useHandCursor !== false) cursor = 'pointer';
    if (this.cursorHidden) cursor = 'none';
    if (this.canvas.style.cursor !== cursor) this.canvas.style.cursor = cursor;
  }

  $onMouseMove() {
    if (this.drag) this.$doDrag();
    this.$updateHover();
    this.$broadcast('onMouseMove', 'mouseMove');
  }
  $onMouseDown() {
    this.$updateHover();
    const t = this.hover;
    if (t instanceof TextField) { this.setFocus(t); }
    else if (this.focusField) this.setFocus(null);
    this.pressed = t && !(t instanceof TextField) ? t : null;
    if (this.pressed) this.$fire(this.pressed, 'press');
    this.$broadcast('onMouseDown', 'mouseDown');
  }
  $onMouseUp() {
    const p = this.pressed;
    this.pressed = null;
    if (p) {
      const now = this.findTarget(this.mouseX, this.mouseY);
      if (now === p || this.drag) this.$fire(p, 'release');
      else this.$fire(p, 'releaseOutside');
      if (p instanceof Button) p.$setState(now === p ? 'o' : 'u');
    }
    this.$broadcast('onMouseUp', 'mouseUp');
    this.hover = undefined;
    this.$updateHover();
  }

  startDrag(mc, lock, l, t, r, b) {
    const parent = mc.$parent;
    const local = parent ? parent.globalToLocalPt(this.mouseX, this.mouseY) : [this.mouseX, this.mouseY];
    this.drag = {
      mc, ox: lock ? 0 : mc.$m[4] - local[0], oy: lock ? 0 : mc.$m[5] - local[1],
      // Flash takes a missing or non-numeric bound as 0, and the bounds in either order
      rect: l !== undefined ? Player.$dragRect(l, t, r, b) : null,
    };
    this.$doDrag();
  }
  static $dragRect(l, t, r, b) {
    const n = (v) => { v = Number(v); return isFinite(v) ? v : 0; };
    [l, t, r, b] = [n(l), n(t), n(r), n(b)];
    return { l: Math.min(l, r), r: Math.max(l, r), t: Math.min(t, b), b: Math.max(t, b) };
  }
  $doDrag() {
    const d = this.drag;
    const mc = d.mc;
    if (mc.$removed) { this.drag = null; return; }
    const parent = mc.$parent;
    const local = parent ? parent.globalToLocalPt(this.mouseX, this.mouseY) : [this.mouseX, this.mouseY];
    let x = local[0] + d.ox, y = local[1] + d.oy;
    if (d.rect) {
      x = Math.max(d.rect.l, Math.min(d.rect.r, x));
      y = Math.max(d.rect.t, Math.min(d.rect.b, y));
    }
    mc.$m[4] = x; mc.$m[5] = y;
    mc.$scripted = true;
  }
  stopDrag() {
    if (!this.drag) return;
    const mc = this.drag.mc;
    this.drag = null;
    mc.$lastDrop = this.$dropTargetFor(mc);
  }
  dropTarget(mc) { return mc.$lastDrop || ''; }
  $dropTargetFor(mc) {
    // topmost displayed object under the mouse, excluding the dragged clip
    let found = null;
    const visit = (o) => {
      if (!o.$visible || o === mc) return;
      const r = o.$raw;
      if (r instanceof MovieClip) {
        for (let i = r.$children.length - 1; i >= 0 && !found; i--) visit(r.$children[i]);
        if (!found && r !== this.root.$raw && r.$graphics && r.$graphics.hit(r.globalToLocalPt(this.mouseX, this.mouseY))) found = r;
      } else if (o.$hitPoint && o.$hitPoint(this.mouseX, this.mouseY)) {
        found = o.$parent;
      }
    };
    visit(this.root.$raw);
    return found && found !== this.root.$raw ? found._target : '';
  }

  setFocus(tf) {
    this.focusField = tf && tf instanceof TextField && tf.type === 'input' ? tf : null;
  }

  $onKey(e, down) {
    const code = e.keyCode || 0;
    const prevent = [8, 9, 13, 32, 37, 38, 39, 40].includes(code) && !e.metaKey && !e.ctrlKey;
    if (down) this.keys.down.add(code); else this.keys.down.delete(code);
    this.keys.lastCode = code;
    let ascii = 0;
    if (e.key && e.key.length === 1) ascii = e.key.charCodeAt(0);
    else ascii = { Enter: 13, Backspace: 8, Tab: 9, Escape: 27, Delete: 127 }[e.key] || 0;
    this.keys.lastAscii = ascii;
    if (e.metaKey || e.ctrlKey) return;
    if (prevent) e.preventDefault();
    if (down) this.sound.unlock();
    if (down && this.focusField) {
      const tf = this.focusField;
      if (code === 8) tf.text = tf.text.slice(0, -1);
      else if (ascii >= 32 && ascii !== 127) {
        if (!tf.maxChars || tf.text.length < tf.maxChars) tf.text = tf.text + e.key;
      }
      if (typeof tf.onChanged === 'function') this.callHandler(tf, 'onChanged', tf);
    }
    const name = down ? 'onKeyDown' : 'onKeyUp';
    for (const l of this.keys.listeners.slice()) this.callHandler(l, name);
    // clip events keyDown / keyUp and button keyPress
    const clipEv = down ? 'keyDown' : 'keyUp';
    const visit = (mc) => {
      if (mc.$clipActions && mc.$clipActions[clipEv]) this.dispatchClipEvent(mc, clipEv, true);
      for (const c of mc.$children.slice()) {
        if (c.$raw instanceof MovieClip) visit(c.$raw);
        else if (down && c instanceof Button) this.$buttonKey(c, e);
      }
    };
    visit(this.root.$raw);
    this.drainActions();
  }
  $buttonKey(btn, e) {
    const acts = this.scripts.buttons[btn.$id];
    if (!acts) return;
    for (const ev of Object.keys(acts)) {
      const m = /^keyPress\s+"?<?([^">]+)>?"?$/.exec(ev);
      if (!m) continue;
      const k = m[1];
      const ok = (k === 'Tab' && e.keyCode === 9) || (k === 'Enter' && e.keyCode === 13) || (k === 'Space' && e.keyCode === 32)
        || (k === 'Escape' && e.keyCode === 27) || (k.length === 1 && e.key === k);
      if (ok) this.dispatchButtonAction(btn, ev);
    }
  }
}
