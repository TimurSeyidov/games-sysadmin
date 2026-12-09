// AS2 runtime environment: globals, scope chain emulation and script compilation.
import { makeSoundClass } from './sound.js';

// AS2 (SWF7+) loose equality: like JS, except that empty / blank strings convert to NaN
// when compared with numbers or booleans.
export function asEquals(a, b) {
  const ta = typeof a, tb = typeof b;
  if (ta === 'string' && (tb === 'number' || tb === 'boolean')) {
    if (a.trim() === '') return false;
  } else if (tb === 'string' && (ta === 'number' || ta === 'boolean')) {
    if (b.trim() === '') return false;
  }
  // eslint-disable-next-line eqeqeq
  return a == b;
}

// Flash Player timers never fired faster than the OS timer resolution (~15 ms), and scripts
// rely on that (letter-by-letter text uses setInterval(..., 1)).
const MIN_INTERVAL = 15;

const JS_GLOBALS = new Set([
  'Math', 'Number', 'String', 'Boolean', 'Array', 'Object', 'Function', 'Date', 'RegExp', 'JSON',
  'Error', 'TypeError', 'RangeError', 'parseInt', 'parseFloat', 'isNaN', 'isFinite', 'escape', 'unescape',
  'encodeURIComponent', 'decodeURIComponent', 'encodeURI', 'decodeURI', 'undefined', 'NaN', 'Infinity',
  'console', 'Symbol', 'Map', 'Set', 'WeakMap', 'Promise', 'Proxy', 'Reflect',
]);

export const SINK = new Proxy({}, { set: () => true, get: () => undefined });

export class AVM {
  constructor(player) {
    this.player = player;
    this.global = {};
    this.compiled = new Map();
    this.intervals = new Map();
    this.nextInterval = 1;
    this.scopes = new WeakMap();
    this.errors = 0;
    this.builtins = this.$makeBuiltins();
  }

  $makeBuiltins() {
    const player = this.player;
    const avm = this;
    const keys = player.keys;
    const Key = {
      BACKSPACE: 8, TAB: 9, ENTER: 13, SHIFT: 16, CONTROL: 17, CAPSLOCK: 20, ESCAPE: 27, SPACE: 32,
      PGUP: 33, PGDN: 34, END: 35, HOME: 36, LEFT: 37, UP: 38, RIGHT: 39, DOWN: 40, INSERT: 45, DELETEKEY: 46,
      isDown: (c) => keys.down.has(+c),
      getCode: () => keys.lastCode,
      getAscii: () => keys.lastAscii,
      isToggled: () => false,
      addListener: (o) => { if (o && !keys.listeners.includes(o)) keys.listeners.push(o); },
      removeListener: (o) => { const i = keys.listeners.indexOf(o); if (i >= 0) keys.listeners.splice(i, 1); return i >= 0; },
    };
    const Mouse = {
      show: () => { player.cursorHidden = false; },
      hide: () => { player.cursorHidden = true; },
      addListener: (o) => { if (o && !player.mouseListeners.includes(o)) player.mouseListeners.push(o); },
      removeListener: (o) => { const i = player.mouseListeners.indexOf(o); if (i >= 0) player.mouseListeners.splice(i, 1); },
    };
    const Stage = { width: 800, height: 600, scaleMode: 'showAll', align: '', showMenu: false, addListener() {}, removeListener() {} };

    class Color {
      constructor(target) { this.$t = target && target.$raw ? target.$raw : null; }
      setRGB(c) {
        if (!this.$t) return;
        c = (+c || 0) >>> 0;
        const cx = this.$t.$cx.slice();
        cx[0] = cx[1] = cx[2] = 0;
        cx[4] = (c >> 16) & 255; cx[5] = (c >> 8) & 255; cx[6] = c & 255;
        this.$t.$cx = cx;
        this.$t.$scripted = true;
      }
      getRGB() { const cx = this.$t ? this.$t.$cx : [1, 1, 1, 1, 0, 0, 0, 0]; return (cx[4] << 16) | (cx[5] << 8) | cx[6]; }
      setTransform(o) {
        if (!this.$t || !o) return;
        const cx = this.$t.$cx.slice();
        if (o.ra !== undefined) cx[0] = o.ra / 100; if (o.ga !== undefined) cx[1] = o.ga / 100;
        if (o.ba !== undefined) cx[2] = o.ba / 100; if (o.aa !== undefined) cx[3] = o.aa / 100;
        if (o.rb !== undefined) cx[4] = +o.rb; if (o.gb !== undefined) cx[5] = +o.gb;
        if (o.bb !== undefined) cx[6] = +o.bb; if (o.ab !== undefined) cx[7] = +o.ab;
        this.$t.$cx = cx;
        this.$t.$scripted = true;
      }
      getTransform() {
        const c = this.$t ? this.$t.$cx : [1, 1, 1, 1, 0, 0, 0, 0];
        return { ra: c[0] * 100, ga: c[1] * 100, ba: c[2] * 100, aa: c[3] * 100, rb: c[4], gb: c[5], bb: c[6], ab: c[7] };
      }
    }
    class TextFormat {
      constructor(font, size, color, bold, italic, underline, url, target, align, leftMargin, rightMargin, indent, leading) {
        Object.assign(this, { font, size, color, bold, italic, underline, url, target, align, leftMargin, rightMargin, indent, leading });
      }
    }
    class ContextMenu {
      constructor() { this.customItems = []; this.builtInItems = {}; }
      hideBuiltInItems() {}
      copy() { return new ContextMenu(); }
    }
    class ContextMenuItem { constructor(caption) { this.caption = caption; } }
    // AsBroadcaster: used by some of the dialogs (bablobj.broadcastMessage("ready", n))
    const AsBroadcaster = {
      initialize(o) {
        if (!o) return;
        o._listeners = [];
        o.addListener = AsBroadcaster.addListener;
        o.removeListener = AsBroadcaster.removeListener;
        o.broadcastMessage = AsBroadcaster.broadcastMessage;
      },
      addListener(l) { const a = this._listeners || (this._listeners = []); const i = a.indexOf(l); if (i >= 0) a.splice(i, 1); a.push(l); return true; },
      removeListener(l) { const a = this._listeners || []; const i = a.indexOf(l); if (i < 0) return false; a.splice(i, 1); return true; },
      broadcastMessage(name, ...args) {
        for (const l of (this._listeners || []).slice()) {
          const f = l && l[name];
          if (typeof f === 'function') avm.runCallback(() => f.apply(l, args));
        }
      },
    };
    const Selection = { setFocus: (tf) => { if (typeof tf === 'string') tf = avm.evalPath(tf); player.setFocus(tf && tf.$raw ? tf.$raw : tf); return true; }, getFocus: () => null, setSelection() {}, getBeginIndex: () => 0, getEndIndex: () => 0, getCaretIndex: () => 0 };
    const System = { capabilities: { language: 'ru', os: 'Web', version: 'WEB 8,0,0,0' }, security: { allowDomain() {} }, useCodepage: false };

    const setIntervalAS = (a, b, ...rest) => {
      let fn, ms, args;
      if (typeof a === 'function') { ms = b; args = rest; fn = () => a(...args); }
      else if (a && typeof b === 'string') {
        const obj = a; const name = b; ms = rest[0]; args = rest.slice(1);
        // a game fix may ask for a named method to run several times per tick (avm.intervalRepeat)
        const n = avm.intervalRepeat ? avm.intervalRepeat(name) || 1 : 1;
        fn = () => { for (let i = 0; i < n; i++) { const f = obj[name]; if (typeof f === 'function') f.apply(obj, args); } };
      }
      else return undefined;
      const id = avm.nextInterval++;
      const h = setInterval(() => avm.runCallback(fn), Math.max(+ms || 0, MIN_INTERVAL));
      avm.intervals.set(id, h);
      return id;
    };
    const clearIntervalAS = (id) => { const h = avm.intervals.get(id); if (h !== undefined) { clearInterval(h); avm.intervals.delete(id); } };
    const setTimeoutAS = (a, b, ...rest) => {
      let fn, ms;
      if (typeof a === 'function') { ms = b; fn = () => a(...rest); }
      else if (a && typeof b === 'string') { ms = rest[0]; const args = rest.slice(1); fn = () => { const f = a[b]; if (typeof f === 'function') f.apply(a, args); }; }
      else return undefined;
      const id = avm.nextInterval++;
      const h = setTimeout(() => { avm.intervals.delete(id); avm.runCallback(fn); }, Math.max(+ms || 0, 0));
      avm.intervals.set(id, h);
      return id;
    };
    const clearTimeoutAS = (id) => { const h = avm.intervals.get(id); if (h !== undefined) { clearTimeout(h); avm.intervals.delete(id); } };

    return {
      _global: this.global,
      get _root() { return player.root.$self; },
      get _level0() { return player.root.$self; },
      trace: (...a) => console.log('[trace]', ...a),
      random: (n) => Math.floor(Math.random() * (+n || 0)),
      // Flash: chr(0) is "", which the console relies on to drop Shift/Ctrl presses
      chr: (n) => (+n ? String.fromCharCode(+n) : ""),
      ord: (s) => String(s).charCodeAt(0) || 0,
      mbchr: (n) => (+n ? String.fromCharCode(+n) : ""),
      int: (v) => { const n = Number(v); return isFinite(n) ? Math.trunc(n) : 0; },
      length: (s) => String(s).length,
      substring: (s, i, n) => String(s).substr((+i || 1) - 1, n),
      getTimer: () => Math.floor(performance.now() - player.startTime),
      AsBroadcaster,
      setInterval: setIntervalAS,
      clearInterval: clearIntervalAS,
      setTimeout: setTimeoutAS,
      clearTimeout: clearTimeoutAS,
      getURL: (url, win) => avm.getURL(url, win),
      fscommand: () => {},
      stopAllSounds: () => player.sound.stopAll(),
      updateAfterEvent: () => {},
      loadMovie: () => {}, loadMovieNum: () => {}, unloadMovie: () => {}, loadVariables: () => {},
      removeMovieClip: (mc) => { const t = avm.resolveTarget(mc); if (t && t.removeMovieClip) t.removeMovieClip(); },
      duplicateMovieClip: (mc, name, depth) => { const t = avm.resolveTarget(mc); return t && t.duplicateMovieClip ? t.duplicateMovieClip(name, depth) : undefined; },
      startDrag: (mc, ...a) => { const t = avm.resolveTarget(mc); if (t && t.startDrag) t.startDrag(...a); },
      stopDrag: () => player.stopDrag(),
      getProperty: (mc, p) => { const t = avm.resolveTarget(mc); return t ? t[p] : undefined; },
      setProperty: (mc, p, v) => { const t = avm.resolveTarget(mc); if (t) t[p] = v; },
      targetPath: (mc) => (mc && mc.toString ? mc.toString() : ''),
      escape: (s) => encodeURIComponent(String(s)), unescape: (s) => decodeURIComponent(String(s)),
      Key, Mouse, Stage, Color, TextFormat, ContextMenu, ContextMenuItem, Selection, System,
      Sound: makeSoundClass(player),
      MovieClip: player.MovieClipClass,
      TextField: player.TextFieldClass,
      __eval: (scope, path) => avm.evalPath(path, scope),
      __eq: asEquals,
      __sink: SINK,
    };
  }

  resolveTarget(t) {
    if (t && typeof t === 'object') return t;
    if (typeof t === 'string') return this.evalPath(t);
    return undefined;
  }

  getURL(url, win) {
    url = String(url || '');
    if (!url || /^javascript:/i.test(url)) return;
    window.open(url, win && win !== '_self' ? win : '_blank', 'noopener');
  }

  // resolve "a.b.c" / "_root.x" style paths relative to current scope
  evalPath(path, scope = this.currentScope) {
    path = String(path);
    const parts = path.split(/[.:/]/).filter(Boolean);
    let o = scope;
    for (const p of parts) {
      if (o == null) return undefined;
      o = o[p];
    }
    return o;
  }

  // scope proxy: identifiers resolve on the clip, then _global, then builtins, then JS globals
  scopeFor(target) {
    let s = this.scopes.get(target);
    if (s) return s;
    const avm = this;
    const builtins = this.builtins;
    const g = this.global;
    s = new Proxy(target, {
      has(t, k) { return typeof k === 'string' && k !== '__S'; },
      get(t, k) {
        if (typeof k === 'symbol') return undefined; // Symbol.unscopables etc.
        if (k in t) return t[k];
        if (k in g) return g[k];
        if (k in builtins) return builtins[k];
        // only the ECMAScript globals: a name the movie never defines must stay undefined, not
        // turn into a browser global (the volume slider's startDrag(..., top, ...) got window.top)
        if (JS_GLOBALS.has(k)) return globalThis[k];
        return undefined;
      },
      set(t, k, v) { t[k] = v; return true; },
      deleteProperty(t, k) { return delete t[k]; },
    });
    this.scopes.set(target, s);
    return s;
  }

  compile(key, body) {
    let fn = this.compiled.get(key);
    if (fn === undefined) {
      try {
        // __S is the (lexical) scope of the defining timeline: eval() inside nested functions
        // must resolve names there, not in whatever code happens to be running.
        body = body.replace(/\b__eval(\?\.)?\(/g, '__eval(__S,');
        fn = new Function('__S', 'with(__S){\n' + body + '\n}');
      } catch (e) {
        console.error('compile error', key, e);
        fn = null;
      }
      this.compiled.set(key, fn);
    }
    return fn;
  }

  // run compiled code with `this` = thisObj and scope = scopeObj (both clip proxies)
  run(fn, thisObj, scopeObj, key) {
    if (!fn) return;
    const prev = this.currentScope;
    const scope = this.scopeFor(scopeObj);
    this.currentScope = scope;
    try {
      fn.call(thisObj, scope);
    } catch (e) {
      this.errors++;
      console.warn('AS error in ' + key + ': ' + (e && e.stack ? e.stack.split('\n').slice(0, 14).join(' | ') : e));
    } finally {
      this.currentScope = prev;
    }
  }

  runCallback(fn) {
    try {
      fn();
    } catch (e) {
      this.errors++;
      console.warn('AS error in callback: ' + (e && e.stack ? e.stack.split('\n').slice(0, 14).join(' | ') : e));
    }
    this.player.drainActions();
  }

  clearAll() {
    for (const h of this.intervals.values()) { clearInterval(h); clearTimeout(h); }
    this.intervals.clear();
  }
}
