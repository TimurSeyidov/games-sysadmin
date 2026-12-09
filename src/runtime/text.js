// AS2 TextField (DefineEditText + createTextField) rendered with canvas text.
import { DisplayObject } from './display.js';

const GUTTER = 2;

export function unescapeInitial(s) {
  if (!s) return '';
  return s.replace(/\\(r|n|t|\\|")/g, (_, c) => ({ r: '\r', n: '\n', t: '\t', '\\': '\\', '"': '"' }[c]));
}

function decodeEntities(s) {
  return s.replace(/&(lt|gt|amp|quot|apos|nbsp|#\d+);/g, (m, e) => {
    if (e[0] === '#') return String.fromCharCode(+e.slice(1));
    return { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'", nbsp: ' ' }[e];
  });
}

// Parse Flash's HTML subset into paragraphs of styled runs.
function parseHtml(html, base) {
  const paras = [];
  let para = { align: base.align, runs: [] };
  const stack = [{ ...base }];
  const re = /<\/?([a-zA-Z]+)([^>]*)>|([^<]+)/g;
  let m;
  const attr = (s, n) => {
    const r = new RegExp(n + '\\s*=\\s*"([^"]*)"', 'i').exec(s) || new RegExp(n + "\\s*=\\s*'([^']*)'", 'i').exec(s);
    return r ? r[1] : null;
  };
  const pushPara = () => { paras.push(para); para = { align: para.align, runs: [] }; };
  while ((m = re.exec(html))) {
    if (m[3] !== undefined) {
      const text = decodeEntities(m[3]);
      const parts = text.split(/\r\n|\r|\n/);
      parts.forEach((t, i) => {
        if (i > 0) pushPara();
        if (t) para.runs.push({ text: t, style: { ...stack[stack.length - 1] } });
      });
      continue;
    }
    const tag = m[1].toLowerCase();
    const closing = m[0][1] === '/';
    const top = stack[stack.length - 1];
    if (tag === 'br') { pushPara(); continue; }
    if (tag === 'p' || tag === 'li') {
      if (!closing) {
        if (para.runs.length) pushPara();
        const al = attr(m[2], 'align');
        if (al) para.align = { left: 0, right: 1, center: 2, justify: 3 }[al.toLowerCase()] ?? 0;
      } else {
        pushPara();
      }
      continue;
    }
    if (closing) { if (stack.length > 1 && ['font', 'b', 'i', 'u', 'a', 'span', 'textformat'].includes(tag)) stack.pop(); continue; }
    const st = { ...top };
    if (tag === 'font') {
      const face = attr(m[2], 'face'); if (face) st.face = face;
      const size = attr(m[2], 'size'); if (size) st.size = +size;
      const color = attr(m[2], 'color'); if (color) st.color = color;
      const ls = attr(m[2], 'letterSpacing'); if (ls) st.letterSpacing = +ls;
    } else if (tag === 'b') st.bold = true;
    else if (tag === 'i') st.italic = true;
    else if (tag === 'u') st.underline = true;
    else if (!['a', 'span', 'textformat'].includes(tag)) continue;
    stack.push(st);
  }
  if (para.runs.length || !paras.length) paras.push(para);
  return paras;
}

function colorCss(c) {
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return `rgba(${c[0]},${c[1]},${c[2]},${(c[3] ?? 255) / 255})`;
  c = (+c || 0) >>> 0;
  return `rgb(${(c >> 16) & 255},${(c >> 8) & 255},${c & 255})`;
}

export class TextField extends DisplayObject {
  constructor(player, def, id) {
    super(player, def || {}, id ?? -1);
    const d = def || {};
    this.$w = d.w ?? 100;
    this.$h = d.h ?? 20;
    this.$ox = d.x ?? 0;
    this.$oy = d.y ?? 0;
    this.html = !!d.html;
    this.multiline = !!d.multiline;
    this.wordWrap = !!d.wrap;
    this.selectable = !d.noSelect;
    this.border = !!d.border;
    this.background = false;
    this.backgroundColor = 0xffffff;
    this.borderColor = 0x000000;
    this.password = !!d.password;
    this.type = d.readOnly === false && d.t ? 'input' : 'dynamic';
    if (d.t === 'edit' && !d.readOnly) this.type = 'input';
    this.$autoSize = d.autoSize ? 'left' : 'none';
    this.variable = d.var || null;
    this.maxChars = null;
    this.restrict = null;
    this.embedFonts = !!d.useOutlines;
    const font = d.font != null ? player.movie.fonts[d.font] : null;
    // fields restyled by their font (assets.fieldStyle): face, size, padding, colours
    const style = d.font != null ? player.assets.fieldStyle(d.font) : null;
    this.$pad = style ? style.pad : GUTTER;
    this.$fit = !!(style && style.fit);
    if (style && style.bg != null) { this.background = true; this.backgroundColor = style.bg; }
    if (style && style.border != null) this.borderColor = style.border;
    if (style && style.grow) {
      // [left, top, right, bottom] px added around the field
      const [l, t, r, b] = style.grow;
      this.$ox -= l; this.$oy -= t; this.$w += l + r; this.$h += t + b;
    }
    this.$fmt = {
      face: font ? player.assets.fontFamily(d.font, font) : 'Arial',
      size: style ? Math.round((d.size ?? 12) * style.scale) : d.size ?? 12,
      color: d.color ? colorCss(d.color) : '#000',
      bold: font ? !!font.bold : false,
      italic: font ? !!font.italic : false,
      align: d.align ?? 0,
      leading: d.leading ?? 0,
      letterSpacing: 0,
    };
    this.$newFmt = null;
    this.$text = '';
    this.$htmlText = '';
    this.$layoutCache = null;
    const init = unescapeInitial(d.text || '');
    if (this.html) this.htmlText = init; else this.text = init;
  }

  get _width() { return this.$layout().w * Math.hypot(this.$m[0], this.$m[1]); }
  set _width(v) { v = +v; if (isFinite(v)) { this.$w = v; this.$layoutCache = null; } }
  get _height() { return this.$layout().h * Math.hypot(this.$m[2], this.$m[3]); }
  set _height(v) { v = +v; if (isFinite(v)) { this.$h = v; this.$layoutCache = null; } }
  get autoSize() { return this.$autoSize; }
  set autoSize(v) {
    if (v === true) v = 'left';
    if (v === false || v === null || v === undefined) v = 'none';
    this.$autoSize = String(v);
    this.$layoutCache = null;
  }
  get textColor() { const c = this.$fmt.color; return c; }
  set textColor(v) { this.$fmt.color = colorCss(v); this.$layoutCache = null; }
  get length() { return this.text.length; }

  // ---- variable binding ---------------------------------------------------------------
  $boundValue() {
    if (!this.variable || !this.$parent) return undefined;
    const path = this.variable.split(/[.:]/);
    let o = this.$parent.$self;
    for (let i = 0; i < path.length - 1 && o; i++) o = o[path[i]];
    if (!o) return undefined;
    const v = o[path[path.length - 1]];
    return v;
  }

  get text() {
    if (this.variable) {
      const v = this.$boundValue();
      if (v !== undefined) return String(v);
    }
    return this.$text;
  }
  set text(v) {
    v = v === undefined ? 'undefined' : String(v);
    if (this.variable && this.$parent) {
      const path = this.variable.split(/[.:]/);
      let o = this.$parent.$self;
      for (let i = 0; i < path.length - 1 && o; i++) o = o[path[i]];
      if (o) o[path[path.length - 1]] = v;
    }
    this.$text = v.replace(/\r\n|\n/g, '\r');
    this.$htmlText = null;
    if (this.$newFmt) Object.assign(this.$fmt, this.$newFmt);
    this.$layoutCache = null;
  }
  get htmlText() {
    if (this.$htmlText != null && this.html) return this.$htmlText;
    return this.text;
  }
  set htmlText(v) {
    v = v === undefined ? '' : String(v);
    if (!this.html) { this.text = v; return; }
    this.$htmlText = v;
    // plain text = html stripped
    this.$text = parseHtml(v, this.$fmt).map((p) => p.runs.map((r) => r.text).join('')).join('\r');
    this.$layoutCache = null;
  }

  setTextFormat(a, b, c) {
    const fmt = [a, b, c].find((x) => x && typeof x === 'object');
    if (fmt) this.$applyFmt(this.$fmt, fmt);
    this.$layoutCache = null;
  }
  setNewTextFormat(fmt) {
    if (!fmt) return;
    this.$newFmt = this.$newFmt || {};
    this.$applyFmt(this.$fmt, fmt);
    this.$layoutCache = null;
  }
  getTextFormat() { return { ...this.$fmt }; }
  getNewTextFormat() { return { ...this.$fmt }; }
  $applyFmt(target, fmt) {
    if (fmt.font != null) target.face = this.$player.assets.deviceFont(fmt.font);
    if (fmt.size != null) target.size = +fmt.size;
    if (fmt.color != null) target.color = colorCss(fmt.color);
    if (fmt.bold != null) target.bold = !!fmt.bold;
    if (fmt.italic != null) target.italic = !!fmt.italic;
    if (fmt.align != null) target.align = { left: 0, right: 1, center: 2, justify: 3 }[fmt.align] ?? 0;
    if (fmt.leading != null) target.leading = +fmt.leading;
    if (fmt.letterSpacing != null) target.letterSpacing = +fmt.letterSpacing;
  }
  removeTextField() { if (this.$parent) this.$parent.$removeChild(this); }
  getDepth() { return this.$depth; }
  swapDepths() {}

  // ---- layout ---------------------------------------------------------------------------
  $font(st) {
    return `${st.italic ? 'italic ' : ''}${st.bold ? 'bold ' : ''}${st.size}px ${st.face}`;
  }
  $paragraphs() {
    if (this.html && this.$htmlText != null && !this.variable) return parseHtml(this.$htmlText, this.$fmt);
    let t = this.text;
    if (this.password) t = '*'.repeat(t.length);
    return t.split(/\r\n|\r|\n/).map((line) => ({ align: this.$fmt.align, runs: line ? [{ text: line, style: { ...this.$fmt } }] : [] }));
  }
  $layout() {
    const key = this.text + '|' + this.$w + '|' + this.$autoSize + '|' + (this.$htmlText || '');
    if (this.$layoutCache && this.$layoutCache.key === key) return this.$layoutCache;
    const ctx = this.$player.assets.measureCtx;
    const paras = this.$paragraphs();
    const maxW = this.$w - this.$pad * 2;
    const lines = [];
    for (const p of paras) {
      // split into words keeping styles
      let line = { align: p.align, items: [], w: 0, size: this.$fmt.size };
      const pushLine = () => { lines.push(line); line = { align: p.align, items: [], w: 0, size: this.$fmt.size }; };
      if (!p.runs.length) { pushLine(); continue; }
      for (const run of p.runs) {
        const st = { ...this.$fmt, ...run.style, face: this.$player.assets.deviceFont(run.style.face || this.$fmt.face) };
        ctx.font = this.$font(st);
        line.size = Math.max(line.size, st.size);
        const tokens = this.wordWrap && this.multiline !== false ? run.text.split(/(\s+)/) : [run.text];
        for (const tok of tokens) {
          if (!tok) continue;
          const w = ctx.measureText(tok).width + (st.letterSpacing || 0) * tok.length;
          if (this.wordWrap && line.w + w > maxW && line.items.length && !/^\s+$/.test(tok)) pushLine();
          if (/^\s+$/.test(tok) && !line.items.length && this.wordWrap) continue;
          line.items.push({ text: tok, st, w });
          line.w += w;
        }
      }
      pushLine();
    }
    let w = this.$w;
    let h = this.$h;
    const lh = (l) => l.size * 1.15 + (this.$fmt.leading || 0);
    const textH = lines.reduce((s, l) => s + lh(l), 0) + this.$pad * 2;
    const textW = lines.reduce((s, l) => Math.max(s, l.w), 0) + this.$pad * 2;
    let ox = 0;
    if (this.$autoSize !== 'none') {
      if (!this.wordWrap) {
        if (this.$autoSize === 'center') ox = (this.$w - textW) / 2;
        else if (this.$autoSize === 'right') ox = this.$w - textW;
        w = textW;
      }
      h = textH;
    }
    this.$layoutCache = { key, lines, w, h, ox, lh };
    return this.$layoutCache;
  }

  $localBounds() {
    const L = this.$layout();
    return { x: this.$ox + L.ox, y: this.$oy, w: L.w, h: L.h };
  }

  $hitPoint(x, y) {
    if (!this.$visible) return false;
    const p = this.globalToLocalPt(x, y);
    const b = this.$localBounds();
    return p[0] >= b.x && p[0] <= b.x + b.w && p[1] >= b.y && p[1] <= b.y + b.h;
  }

  $render(ctx) {
    const L = this.$layout();
    const x0 = this.$ox + L.ox;
    const y0 = this.$oy;
    if (this.background) {
      ctx.fillStyle = colorCss(this.backgroundColor);
      ctx.fillRect(x0, y0, L.w, L.h);
    }
    if (this.border) {
      ctx.strokeStyle = colorCss(this.borderColor);
      ctx.lineWidth = 1;
      ctx.strokeRect(x0 + 0.5, y0 + 0.5, L.w - 1, L.h - 1);
    }
    ctx.save();
    ctx.beginPath();
    ctx.rect(x0, y0, L.w, L.h);
    ctx.clip();
    ctx.textBaseline = 'alphabetic';
    let y = y0 + this.$pad;
    const innerW = L.w - this.$pad * 2;
    for (const line of L.lines) {
      const lh = L.lh(line);
      let x = x0 + this.$pad;
      if (line.align === 1) x += innerW - line.w;
      else if (line.align === 2) x += (innerW - line.w) / 2;
      let base = y + line.size * 0.905;
      // fit: a line wider than the field is drawn smaller, centred on the line, instead of clipped
      const k = this.$fit && line.w > innerW && line.w > 0 ? innerW / line.w : 1;
      if (k < 1) {
        x = x0 + this.$pad;
        ctx.save();
        ctx.translate(x, y + lh / 2 + line.size * k * 0.35);
        ctx.scale(k, k);
        x = 0;
        base = 0;
      }
      for (const it of line.items) {
        ctx.font = this.$font(it.st);
        ctx.fillStyle = it.st.color;
        if (it.st.letterSpacing) {
          let cx = x;
          for (const ch of it.text) { ctx.fillText(ch, cx, base); cx += ctx.measureText(ch).width + it.st.letterSpacing; }
        } else {
          ctx.fillText(it.text, x, base);
        }
        x += it.w;
      }
      if (k < 1) ctx.restore();
      y += lh;
    }
    if (this.$player.focusField === this && this.$player.caretOn) {
      const last = L.lines[L.lines.length - 1];
      const lw = last ? Math.min(last.w, this.$fit ? innerW : last.w) : 0;
      let cx = x0 + this.$pad + lw;
      if (last && last.align === 2) cx = x0 + this.$pad + (innerW + lw) / 2;
      ctx.fillStyle = this.$fmt.color;
      ctx.fillRect(cx, y - (last ? L.lh(last) : this.$fmt.size), 1, this.$fmt.size * 1.1);
    }
    ctx.restore();
  }
}
