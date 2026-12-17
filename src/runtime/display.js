// Display list with AS2 (AVM1) semantics.
// MovieClip instances are wrapped in a Proxy so that AS2 code can reach child instances by name
// (`_root.blok.ko`) and store arbitrary timeline variables on them.
import { IDENTITY, CX_IDENTITY, mul, invert, apply, transformRect, unionRect } from './geom.js';
import { Graphics } from './graphics.js';

const TIMELINE_DEPTH_OFFSET = -16384;
let instanceCounter = 0;

export class DisplayObject {
  constructor(player, def, id) {
    this.$player = player;
    this.$def = def;
    this.$id = id;
    this.$parent = null;
    this.$depth = 0;
    this.$name = '';
    this.$m = IDENTITY.slice();
    this.$cx = CX_IDENTITY.slice();
    this.$visible = true;
    this.$filters = null;
    this.$blend = 0;
    this.$clipDepth = 0;
    this.$ratio = 0;
    this.$timeline = false;
    this.$placeFrame = 0;
    this.$scripted = false; // a script changed the transform -> timeline no longer animates it
    this.$removed = false;
    this.$raw = this;
    this.$self = this; // replaced by the proxy for MovieClips
    this.$rot = null; // cached decomposition
  }

  // ---- AS2 properties ---------------------------------------------------------------
  get _x() { return this.$m[4]; }
  set _x(v) { v = +v; if (!isFinite(v)) return; this.$m[4] = v; this.$scripted = true; }
  get _y() { return this.$m[5]; }
  set _y(v) { v = +v; if (!isFinite(v)) return; this.$m[5] = v; this.$scripted = true; }
  $decomp() {
    const m = this.$m;
    const sx = Math.hypot(m[0], m[1]);
    const sy = Math.hypot(m[2], m[3]) * (m[0] * m[3] - m[1] * m[2] < 0 ? -1 : 1);
    const rot = Math.atan2(m[1], m[0]);
    const skew = Math.atan2(-m[2], m[3]) - rot;
    return { sx, sy, rot, skew };
  }
  $recompose(d) {
    const m = this.$m;
    const cr = Math.cos(d.rot), sr = Math.sin(d.rot);
    const ck = Math.cos(d.rot + d.skew), sk = Math.sin(d.rot + d.skew);
    m[0] = d.sx * cr; m[1] = d.sx * sr; m[2] = -d.sy * sk; m[3] = d.sy * ck;
    this.$scripted = true;
  }
  get _xscale() { return this.$decomp().sx * 100; }
  set _xscale(v) { v = +v; if (!isFinite(v)) return; const d = this.$decomp(); d.sx = v / 100; this.$recompose(d); }
  get _yscale() { return this.$decomp().sy * 100; }
  set _yscale(v) { v = +v; if (!isFinite(v)) return; const d = this.$decomp(); d.sy = v / 100; this.$recompose(d); }
  get _rotation() { return this.$decomp().rot * 180 / Math.PI; }
  set _rotation(v) {
    v = +v; if (!isFinite(v)) return;
    v = ((v % 360) + 540) % 360 - 180;
    const d = this.$decomp(); d.rot = v * Math.PI / 180; this.$recompose(d);
  }
  get _alpha() { return this.$cx[3] * 100; }
  set _alpha(v) { v = +v; if (!isFinite(v)) return; this.$cx = this.$cx.slice(); this.$cx[3] = v / 100; this.$scripted = true; }
  get _visible() { return this.$visible; }
  set _visible(v) { this.$visible = !!v; }
  get _name() { return this.$name; }
  set _name(v) { this.$rename(String(v)); }
  get _parent() { return this.$parent ? this.$parent.$self : undefined; }
  get _root() { return this.$player.root.$self; }
  get _target() {
    const parts = [];
    let o = this;
    while (o && o.$parent) { parts.unshift(o.$name); o = o.$parent; }
    return '/' + parts.join('/');
  }
  get _width() { const b = this.$boundsIn(this.$parent ? this.$m : IDENTITY); return b ? b.w : 0; }
  set _width(v) {
    v = +v; if (!isFinite(v)) return;
    const b = this.$localBounds(); if (!b || !b.w) return;
    const d = this.$decomp(); d.sx = v / b.w * Math.sign(d.sx || 1); this.$recompose(d);
  }
  get _height() { const b = this.$boundsIn(this.$parent ? this.$m : IDENTITY); return b ? b.h : 0; }
  set _height(v) {
    v = +v; if (!isFinite(v)) return;
    const b = this.$localBounds(); if (!b || !b.h) return;
    const d = this.$decomp(); d.sy = v / b.h * Math.sign(d.sy || 1); this.$recompose(d);
  }
  get _xmouse() { const p = this.globalToLocalPt(this.$player.mouseX, this.$player.mouseY); return p[0]; }
  get _ymouse() { const p = this.globalToLocalPt(this.$player.mouseX, this.$player.mouseY); return p[1]; }

  toString() {
    const parts = [];
    let o = this;
    while (o && o.$parent) { parts.unshift(o.$name); o = o.$parent; }
    return '_level0' + (parts.length ? '.' + parts.join('.') : '');
  }

  $rename(n) {
    if (this.$parent) this.$parent.$renameChild(this, n);
    else this.$name = n;
  }

  // ---- geometry -----------------------------------------------------------------------
  $worldMatrix() {
    let m = this.$m;
    let p = this.$parent;
    while (p) { m = mul(p.$m, m); p = p.$parent; }
    return m;
  }
  $localBounds() { return null; }
  $boundsIn(m) { return transformRect(m, this.$localBounds()); }
  globalToLocalPt(x, y) {
    const inv = invert(this.$worldMatrix());
    return inv ? apply(inv, x, y) : [x, y];
  }
  localToGlobalPt(x, y) { return apply(this.$worldMatrix(), x, y); }

  $hitPoint(x, y) { return false; } // world coords

  $applyPlace(ent, isNew) {
    if (ent.m && (isNew || !this.$scripted)) this.$m = ent.m.slice();
    if (ent.cx && (isNew || !this.$scripted)) this.$cx = ent.cx.slice();
    if (isNew && !ent.cx) this.$cx = CX_IDENTITY.slice();
    if (ent.r !== undefined) this.$ratio = ent.r;
    if (ent.f !== undefined) this.$filters = ent.f;
    if (ent.bm !== undefined) this.$blend = ent.bm;
    if (ent.cd !== undefined) this.$clipDepth = ent.cd;
    if (ent.vis !== undefined) this.$visible = !!ent.vis;
  }

  $unload() { this.$removed = true; }
}

// ---------------------------------------------------------------------------------------------
export class Shape extends DisplayObject {
  $localBounds() { const d = this.$def; return { x: d.x, y: d.y, w: d.w, h: d.h }; }
  $hitPoint(x, y) {
    const inv = invert(this.$worldMatrix());
    if (!inv) return false;
    const [lx, ly] = apply(inv, x, y);
    const d = this.$def;
    if (lx < d.x || ly < d.y || lx > d.x + d.w || ly > d.y + d.h) return false;
    return this.$player.assets.shapeHit(this.$id, lx - d.x, ly - d.y);
  }
}

export class Video extends DisplayObject {
  $localBounds() { return { x: 0, y: 0, w: this.$def.w, h: this.$def.h }; }
}

// ---------------------------------------------------------------------------------------------
const mcHandler = {
  get(t, k, r) {
    if (typeof k === 'symbol' || k in t) return Reflect.get(t, k, r);
    const c = t.$byName.get(k);
    return c ? c.$self : undefined;
  },
  set(t, k, v, r) {
    if (typeof k === 'symbol' || k in t) return Reflect.set(t, k, v, r);
    t[k] = v;
    return true;
  },
  has(t, k) {
    return k in t || t.$byName.has(k);
  },
};

export class MovieClip extends DisplayObject {
  constructor(player, def, id) {
    super(player, def, id);
    this.$frame = 0;
    this.$playing = true;
    this.$children = [];
    this.$byName = new Map();
    this.$tl = new Map(); // timeline state: depth -> placement entry
    this.$detached = new Set();
    // detached slots whose clip is gone: freed once that placement is over (see $reconcile)
    this.$detachedGone = new Set();
    this.$graphics = null;
    this.$mask = null; // display object used as mask for this clip (setMask)
    this.$maskOf = null;
    this.$clipActions = null;
    this.$enabled = true;
    this.$stream = null;
    this.$createdTick = player.tick;
    this.$scope = null;
    const p = new Proxy(this, mcHandler);
    this.$self = p;
    return p;
  }

  get _currentframe() { return Math.max(1, this.$frame); }
  get _totalframes() { return this.$def.n || 1; }
  get _framesloaded() { return this.$def.n || 1; }
  get enabled() { return this.$enabled; }
  set enabled(v) { this.$enabled = !!v; }
  get _droptarget() { return this.$player.dropTarget(this); }

  // ---- children ---------------------------------------------------------------------
  $sortChildren() { this.$children.sort((a, b) => a.$depth - b.$depth); }
  $childAt(depth) { return this.$children.find((c) => c.$depth === depth); }
  $addChild(child, depth, name) {
    child.$parent = this;
    child.$depth = depth;
    child.$name = name;
    const prev = this.$childAt(depth);
    if (prev) this.$removeChild(prev);
    this.$children.push(child);
    this.$sortChildren();
    if (name) this.$byName.set(name, child);
    return child;
  }
  $removeChild(child) {
    if (child && child.$raw && child.$raw !== child) child = child.$raw;
    const i = this.$children.indexOf(child);
    if (i >= 0) this.$children.splice(i, 1);
    if (child.$name && this.$byName.get(child.$name) === child) {
      this.$byName.delete(child.$name);
      const other = this.$children.find((c) => c.$name === child.$name);
      if (other) this.$byName.set(child.$name, other);
    }
    if (child.$detachedKey) {
      this.$detachedGone.add(child.$detachedKey);
      child.$detachedKey = null;
      this.$freeDetached(this.$tl);
    }
    child.$unload();
    child.$parent = null;
  }
  $renameChild(child, n) {
    if (child.$name && this.$byName.get(child.$name) === child) this.$byName.delete(child.$name);
    child.$name = n;
    if (n) this.$byName.set(n, child);
  }
  $unload() {
    if (this.$removed) return;
    this.$removed = true;
    this.$player.sound.stopStream(this);
    this.$player.dispatchClipEvent(this, 'unload');
    if (typeof this.$self.onUnload === 'function') this.$player.callHandler(this.$self, 'onUnload');
    for (const c of this.$children) c.$unload();
  }

  // ---- timeline -----------------------------------------------------------------------
  $init() {
    // enter frame 1 of a freshly placed clip
    this.$gotoFrame(1, true, true);
  }

  $advance() {
    if (!this.$playing || this.$removed) return;
    const n = this.$def.n || 1;
    if (n <= 1) { if (this.$frame === 0) this.$gotoFrame(1, true, true); return; }
    let next = this.$frame + 1;
    if (next > n) next = 1;
    this.$gotoFrame(next, true, false, true);
  }

  $labelFrame(f) {
    if (typeof f === 'number') return f;
    if (typeof f === 'string') {
      const lbl = this.$def.labels && this.$def.labels[f];
      if (lbl) return lbl;
      const num = Number(f);
      if (!isNaN(num) && f.trim() !== '') return num;
      return null;
    }
    const num = Number(f);
    return isNaN(num) ? null : num;
  }

  $gotoFrame(target, play, initial = false, natural = false) {
    const n = this.$def.n || 1;
    let f = Math.floor(target);
    if (!(f >= 1)) f = 1;
    if (f > n) f = n;
    this.$playing = play;
    if (f === this.$frame && !initial) return;
    const frames = this.$def.frames || [];
    let state;
    let from;
    if (f > this.$frame && !initial) {
      state = this.$tl;
      from = this.$frame + 1;
    } else {
      state = new Map();
      from = 1;
    }
    const actions = [];
    const sounds = [];
    for (let fi = from; fi <= f; fi++) {
      const ops = frames[fi - 1] || [];
      for (const op of ops) {
        switch (op[0]) {
          case 'p': {
            const o = op[1];
            const cur = state.get(o.d);
            if (o.c !== undefined && (!o.mv || !cur || cur.c !== o.c)) {
              const base = o.mv && cur ? { ...cur } : {};
              state.set(o.d, Object.assign(base, o, { pf: fi }));
            } else if (cur) {
              state.set(o.d, Object.assign({ ...cur }, o, { c: cur.c, pf: cur.pf }));
            }
            break;
          }
          case 'x':
            state.delete(op[1]);
            break;
          case 'a':
            if (fi === f) actions.push(op[1]);
            break;
          case 's':
            if (fi === f) sounds.push(op);
            break;
        }
      }
    }
    this.$tl = state;
    const prevFrame = this.$frame;
    this.$frame = f;
    const created = this.$reconcile(state);
    // sounds
    for (const s of sounds) this.$player.sound.startEvent(s[1], s[2], this);
    this.$player.sound.syncStream(this, prevFrame, natural);
    // actions: this frame's scripts first, then new children init
    for (const k of actions) this.$player.queueFrameAction(this, f, k);
    for (const c of created) {
      if (c instanceof MovieClip || c.$raw instanceof MovieClip) c.$raw.$afterCreate();
    }
  }

  $afterCreate() {
    this.$player.dispatchClipEvent(this, 'load');
    this.$init();
  }

  // A clip that swapDepths took off the timeline and that was then removed frees its slot, as in
  // Flash, once the timeline is past that placement (or already was when it was removed): the
  // next time the playhead comes to it a new instance is placed (e.g. the "Задание провалено"
  // panel on a second failed girls test).
  $freeDetached(state) {
    for (const key of this.$detachedGone) {
      const [d, pf] = key.split(':').map(Number);
      const ent = state.get(d);
      if (!ent || ent.pf !== pf) {
        this.$detached.delete(key);
        this.$detachedGone.delete(key);
      }
    }
  }

  $reconcile(state) {
    const created = [];
    const owner = this.$id;
    this.$freeDetached(state);
    // remove timeline children no longer valid
    for (const child of this.$children.slice()) {
      if (!child.$timeline) continue;
      const d = child.$depth - TIMELINE_DEPTH_OFFSET;
      const ent = state.get(d);
      if (!ent || ent.c !== child.$id || ent.pf !== child.$placeFrame) this.$removeChild(child);
    }
    for (const [d, ent] of state) {
      const depth = d + TIMELINE_DEPTH_OFFSET;
      let child = this.$children.find((c) => c.$timeline && c.$depth === depth);
      if (child) {
        child.$raw.$applyPlace(ent, false);
        if (ent.n && child.$name !== ent.n) this.$renameChild(child.$raw, ent.n);
        continue;
      }
      if (this.$detached.has(d + ':' + ent.pf)) continue;
      const inst = this.$player.instantiate(ent.c);
      if (!inst) continue;
      const raw = inst.$raw;
      raw.$timeline = true;
      raw.$placeFrame = ent.pf;
      raw.$applyPlace(ent, true);
      this.$addChild(raw, depth, ent.n || 'instance' + (++instanceCounter));
      raw.$createdTick = this.$player.tick;
      const ca = this.$player.scripts.clips[owner + ':' + ent.pf + ':' + d];
      if (ca) {
        raw.$clipActions = ca;
        this.$player.dispatchClipEvent(raw, 'initialize');
      }
      created.push(inst);
    }
    return created;
  }

  // ---- AS2 MovieClip API ------------------------------------------------------------------
  play() { this.$playing = true; this.$player.sound.resumeStream(this); }
  stop() { this.$playing = false; this.$player.sound.pauseStream(this); }
  gotoAndPlay(f) {
    const fr = this.$labelFrame(f);
    if (fr === null) return;
    this.$gotoFrame(fr, true);
  }
  gotoAndStop(f) {
    const fr = this.$labelFrame(f);
    if (fr === null) return;
    this.$gotoFrame(fr, false);
  }
  nextFrame() { this.$gotoFrame(this.$frame + 1, false); }
  prevFrame() { this.$gotoFrame(this.$frame - 1, false); }

  getDepth() { return this.$depth; }
  getNextHighestDepth() {
    let max = -1;
    for (const c of this.$children) if (c.$depth > max) max = c.$depth;
    return max + 1;
  }
  getInstanceAtDepth(d) { const c = this.$childAt(d); return c ? c.$self : undefined; }

  swapDepths(target) {
    const p = this.$parent;
    if (!p) return;
    let depth;
    let other = null;
    if (target && typeof target === 'object') {
      other = target.$raw;
      if (!other || other.$parent !== p) return;
      depth = other.$depth;
    } else {
      depth = Math.floor(+target);
      if (!isFinite(depth)) return;
      other = p.$childAt(depth) || null;
    }
    if (other === this) return;
    const myDepth = this.$depth;
    if (this.$timeline) {
      this.$detachedKey = (myDepth - TIMELINE_DEPTH_OFFSET) + ':' + this.$placeFrame;
      p.$detached.add(this.$detachedKey);
      this.$timeline = false;
    }
    this.$depth = depth;
    if (other) {
      if (other.$timeline) {
        other.$detachedKey = (other.$depth - TIMELINE_DEPTH_OFFSET) + ':' + other.$placeFrame;
        p.$detached.add(other.$detachedKey);
        other.$timeline = false;
      }
      other.$depth = myDepth;
    }
    p.$sortChildren();
  }

  attachMovie(linkage, name, depth, init) {
    const id = this.$player.movie.exports[linkage];
    if (id === undefined) return undefined;
    const inst = this.$player.instantiate(id);
    if (!inst) return undefined;
    const raw = inst.$raw;
    this.$addChild(raw, Math.floor(+depth) || 0, String(name));
    if (init && typeof init === 'object') Object.assign(inst, init);
    if (raw instanceof MovieClip) raw.$afterCreate();
    return inst;
  }
  createEmptyMovieClip(name, depth) {
    const inst = new MovieClip(this.$player, { n: 1, frames: [] }, -1);
    const raw = inst.$raw;
    this.$addChild(raw, Math.floor(+depth) || 0, String(name));
    raw.$frame = 1;
    return inst;
  }
  createTextField(name, depth, x, y, w, h) {
    const tf = this.$player.makeTextField(null);
    tf.$m = [1, 0, 0, 1, +x || 0, +y || 0];
    tf.$w = +w || 0;
    tf.$h = +h || 0;
    this.$addChild(tf, Math.floor(+depth) || 0, String(name));
    return tf;
  }
  duplicateMovieClip(name, depth, init) {
    const p = this.$parent;
    if (!p) return undefined;
    const inst = this.$player.instantiate(this.$id);
    if (!inst) return undefined;
    const raw = inst.$raw;
    raw.$m = this.$m.slice();
    raw.$cx = this.$cx.slice();
    raw.$clipActions = this.$clipActions;
    p.$addChild(raw, Math.floor(+depth) || 0, String(name));
    if (init && typeof init === 'object') Object.assign(inst, init);
    if (raw instanceof MovieClip) raw.$afterCreate();
    return inst;
  }
  removeMovieClip() {
    const self = this.$raw || this; // called on the script-side object too
    if (self.$parent && self.$depth >= 0) self.$parent.$removeChild(self);
  }
  unloadMovie() {
    for (const c of this.$children.slice()) this.$removeChild(c);
  }
  setMask(m) {
    if (this.$mask) this.$mask.$maskOf = null;
    if (m && m.$raw) {
      this.$mask = m.$raw;
      m.$raw.$maskOf = this;
    } else {
      this.$mask = null;
    }
  }
  getBounds(target) {
    let m = this.$worldMatrix();
    if (target && target.$raw) {
      const inv = invert(target.$raw.$worldMatrix());
      if (inv) m = mul(inv, m);
    }
    const b = transformRect(m, this.$localBounds());
    if (!b) return { xMin: 0, yMin: 0, xMax: 0, yMax: 0 };
    return { xMin: b.x, yMin: b.y, xMax: b.x + b.w, yMax: b.y + b.h };
  }
  hitTest(x, y, shapeFlag) {
    if (x && typeof x === 'object') {
      const other = x.$raw;
      if (!other) return false;
      const a = this.$boundsIn(this.$worldMatrix());
      const b = other.$boundsIn(other.$worldMatrix());
      if (!a || !b) return false;
      return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
    }
    const s = this.$player.stageToWorld(+x, +y);
    if (shapeFlag) return this.$hitPoint(s[0], s[1]);
    const b = this.$boundsIn(this.$worldMatrix());
    return !!b && s[0] >= b.x && s[0] <= b.x + b.w && s[1] >= b.y && s[1] <= b.y + b.h;
  }
  localToGlobal(pt) {
    if (!pt) return;
    const r = apply(this.$worldMatrix(), +pt.x || 0, +pt.y || 0);
    pt.x = r[0]; pt.y = r[1];
  }
  globalToLocal(pt) {
    if (!pt) return;
    const r = this.globalToLocalPt(+pt.x || 0, +pt.y || 0);
    pt.x = r[0]; pt.y = r[1];
  }
  startDrag(lock, l, t, r, b, extra) {
    // the global form startDrag(target, lock, l, t, r, b) resolves to this method first in the
    // scope chain: a clip or a path as the first argument means that form
    if ((lock && typeof lock === 'object') || typeof lock === 'string') {
      const target = typeof lock === 'string' ? this.$player.avm.evalPath(lock) : lock;
      const mc = target && target.$raw;
      if (mc && mc.startDrag) mc.startDrag(l, t, r, b, extra);
      return;
    }
    this.$player.startDrag(this, !!lock, l, t, r, b);
  }
  stopDrag() { this.$player.stopDrag(); }
  getBytesLoaded() { return 1; }
  getBytesTotal() { return 1; }
  loadMovie() {}
  getURL(url, win) { this.$player.avm.getURL(url, win); }

  // drawing API
  get $g() { return this.$graphics || (this.$graphics = new Graphics()); }
  clear() { if (this.$graphics) this.$graphics.clear(); }
  beginFill(c, a) { this.$g.beginFill(c, a); }
  endFill() { this.$g.endFill(); }
  lineStyle(w, c, a) { this.$g.lineStyle(w, c, a); }
  moveTo(x, y) { this.$g.moveTo(x, y); }
  lineTo(x, y) { this.$g.lineTo(x, y); }
  curveTo(cx, cy, x, y) { this.$g.curveTo(cx, cy, x, y); }

  // ---- geometry ---------------------------------------------------------------------------
  $localBounds() {
    let r = this.$graphics ? this.$graphics.bounds() : null;
    for (const c of this.$children) {
      if (c.$maskOf) continue;
      r = unionRect(r, c.$boundsIn(c.$m));
    }
    return r;
  }
  $hitPoint(x, y) {
    if (!this.$visible) return false;
    if (this.$mask && !this.$mask.$hitPoint(x, y)) return false;
    if (this.$graphics && this.$graphics.hit(this.globalToLocalPt(x, y))) return true;
    for (let i = this.$children.length - 1; i >= 0; i--) {
      const c = this.$children[i];
      if (c.$clipDepth || c.$maskOf) continue;
      if (!c.$visible) continue;
      if (c.$hitPoint(x, y)) return true;
    }
    return false;
  }
}

// ---------------------------------------------------------------------------------------------
// DefineButton2 instance. AS2 buttons are not MovieClips but support the same events.
export class Button extends DisplayObject {
  // Like the Flash Player, only the records of the current state (up/over/down) exist as live
  // objects: entering a state creates its records (clips start at frame 1), leaving it unloads
  // the ones the new state does not share (which also stops their sounds). The hit area is kept
  // separately and never plays.
  constructor(player, def, id) {
    super(player, def, id);
    this.$state = 'u';
    this.$children = [];
    this.$records = [];
    this.$enabled = true;
    this.useHandCursor = true;
    for (const rec of def.recs) this.$records.push({ rec, inst: null, hit: null });
    this.$records.sort((a, b) => a.rec.d - b.rec.d);
    for (const r of this.$records) if (r.rec.s.includes('h')) r.hit = this.$make(r.rec);
    this.$created = false;
  }
  $make(rec) {
    const inst = this.$player.instantiate(rec.c);
    if (!inst) return null;
    const raw = inst.$raw;
    raw.$m = rec.m ? rec.m.slice() : IDENTITY.slice();
    if (rec.cx) raw.$cx = rec.cx.slice();
    if (rec.f) raw.$filters = rec.f;
    raw.$parent = this;
    raw.$depth = rec.d;
    raw.$name = '';
    return raw;
  }
  get enabled() { return this.$enabled; }
  set enabled(v) { this.$enabled = !!v; }
  $ensureInit() {
    if (this.$created) return;
    this.$created = true;
    for (const r of this.$records) if (r.hit instanceof MovieClip) r.hit.$init();
    this.$sync();
  }
  // create / unload records so that exactly the current state's records are live
  $sync() {
    if (this.$removed) return;
    for (const r of this.$records) {
      const want = r.rec.s.includes(this.$state);
      if (want && !r.inst) {
        r.inst = this.$make(r.rec);
        if (r.inst instanceof MovieClip) r.inst.$afterCreate();
      } else if (!want && r.inst) {
        r.inst.$unload();
        r.inst = null;
      }
    }
  }
  $setState(s) {
    if (s === this.$state) return;
    this.$state = s;
    if (this.$created) this.$sync();
  }
  get $visibleChildren() {
    if (!this.$created) this.$ensureInit();
    return this.$records.filter((r) => r.inst).map((r) => r.inst);
  }
  get $allChildren() { return this.$records.filter((r) => r.inst).map((r) => r.inst); }
  $localBounds() {
    let r = null;
    for (const c of this.$visibleChildren) r = unionRect(r, c.$boundsIn(c.$m));
    return r;
  }
  $hitPoint(x, y) {
    if (!this.$visible) return false;
    for (const { hit } of this.$records) {
      if (hit && hit.$hitPoint(x, y)) return true;
    }
    return false;
  }
  $unload() {
    this.$removed = true;
    for (const c of this.$allChildren) c.$unload();
    for (const r of this.$records) if (r.hit) r.hit.$unload();
  }
}
