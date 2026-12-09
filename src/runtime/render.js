// Canvas 2D renderer for the display list.
import { mul, scaleOf, cxMul, cxIsAlphaOnly, cxAlpha, CX_IDENTITY, transformRect } from './geom.js';
import { MovieClip, Shape, Button, Video } from './display.js';
import { TextField } from './text.js';

const BLEND = { 3: 'multiply', 4: 'screen', 5: 'lighten', 6: 'darken', 7: 'difference', 8: 'lighter', 9: 'difference', 13: 'overlay', 14: 'hard-light' };
const HAS_CTX_FILTER = (() => {
  try {
    const c = document.createElement('canvas').getContext('2d');
    c.filter = 'blur(2px)';
    return c.filter === 'blur(2px)';
  } catch (e) { return false; }
})();

// Colour-matrix filters as SVG <feColorMatrix> referenced from ctx.filter: drawn by the GPU, so a
// filtered layer is not read back pixel by pixel every frame (getImageData on a GPU canvas stalls
// the pipeline; with a full-screen layer, such as the darkened office of the lights-out scene,
// that is tens of milliseconds a frame). One <filter> per distinct matrix, made on first use.
const cmFilters = new Map();
let cmSvg = null;
function cmFilterUrl(M) {
  const key = M.join(',');
  let id = cmFilters.get(key);
  if (id) return `url(#${id})`;
  if (!cmSvg) {
    const NS = 'http://www.w3.org/2000/svg';
    cmSvg = document.createElementNS(NS, 'svg');
    cmSvg.setAttribute('width', '0');
    cmSvg.setAttribute('height', '0');
    cmSvg.setAttribute('aria-hidden', 'true');
    cmSvg.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden';
    document.body.appendChild(cmSvg);
  }
  id = 'swf-cm-' + cmFilters.size;
  const NS = 'http://www.w3.org/2000/svg';
  const f = document.createElementNS(NS, 'filter');
  f.setAttribute('id', id);
  f.setAttribute('color-interpolation-filters', 'sRGB');
  const fm = document.createElementNS(NS, 'feColorMatrix');
  fm.setAttribute('type', 'matrix');
  // Flash offsets are 0..255, SVG ones 0..1
  fm.setAttribute('values', M.slice(0, 20).map((v, i) => (i % 5 === 4 ? v / 255 : v)).join(' '));
  f.appendChild(fm);
  cmSvg.appendChild(f);
  cmFilters.set(key, id);
  return `url(#${id})`;
}

export class Renderer {
  constructor(player, canvas) {
    this.player = player;
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.pool = [];
    this.tintCache = new Map();
    this.tintMiss = new Map(); // shape@scale -> frame of its last tint cache miss
    this.tintScratch = null; // shared canvas for colour transforms that change every frame
    this.frameNo = 0;
    // ctx.filter (brightness) draws a plain darkening/brightening without a tinted copy
    this.hasFilter = typeof this.ctx.filter === 'string';
    this.gpuColorMatrix = true; // colour-matrix filters through SVG feColorMatrix (see cmFilterUrl)
    this.scale = 1;
  }

  $layer() {
    let c = this.pool.pop();
    if (!c || c.width !== this.canvas.width || c.height !== this.canvas.height) {
      c = document.createElement('canvas');
      c.width = this.canvas.width;
      c.height = this.canvas.height;
    }
    const ctx = c.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.filter = 'none';
    ctx.clearRect(0, 0, c.width, c.height);
    return c;
  }
  $release(c) { if (this.pool.length < 8) this.pool.push(c); }

  render() {
    const { ctx, canvas } = this;
    this.frameNo++;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const s = canvas.width / this.player.width;
    this.scale = s;
    this.drawObject(ctx, this.player.root, [s, 0, 0, s, 0, 0], CX_IDENTITY, true);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }

  // `isRoot`: don't apply root's own matrix twice
  drawObject(ctx, o, parentM, parentCx, isRoot = false) {
    if (!o.$visible || o.$maskOf) return;
    const m = isRoot ? parentM : mul(parentM, o.$m);
    const cx = isRoot ? parentCx : cxMul(parentCx, o.$cx);
    if (cxAlpha(cx) <= 0 && cx[7] <= 0) return;
    const needsLayer = (o.$filters && o.$filters.length) || (o.$blend >= 3 && BLEND[o.$blend]) || o.$mask;
    if (needsLayer && (o instanceof MovieClip || o.$raw instanceof MovieClip || o instanceof Shape || o instanceof Button || o instanceof TextField)) {
      this.drawLayered(ctx, o, m, cx);
      return;
    }
    this.drawContent(ctx, o, m, cx);
  }

  drawContent(ctx, o, m, cx) {
    if (o instanceof Shape) return this.drawShape(ctx, o, m, cx);
    if (o instanceof TextField) return this.drawText(ctx, o, m, cx);
    if (o instanceof Video) return this.drawVideo(ctx, o, m, cx);
    if (o instanceof Button) {
      for (const c of o.$visibleChildren) this.drawObject(ctx, c, m, cx);
      return;
    }
    if (o.$raw instanceof MovieClip) {
      const mc = o.$raw;
      if (mc.$graphics && mc.$graphics.cmds.length) {
        ctx.setTransform(m[0], m[1], m[2], m[3], m[4], m[5]);
        ctx.globalAlpha = cxAlpha(cx);
        mc.$graphics.render(ctx);
      }
      this.drawChildren(ctx, mc.$children, m, cx);
    }
  }

  drawChildren(ctx, children, m, cx) {
    for (let i = 0; i < children.length; i++) {
      const c = children[i];
      if (c.$clipDepth > 0) {
        // mask group: following siblings with depth <= clipDepth
        const group = [];
        let j = i + 1;
        while (j < children.length && children[j].$depth <= c.$clipDepth + (c.$timeline ? -16384 : 0)) {
          group.push(children[j]);
          j++;
        }
        if (group.length && c.$visible !== false) this.drawMasked(ctx, c, group, m, cx);
        else if (group.length) for (const g of group) this.drawObject(ctx, g, m, cx);
        i = j - 1;
        continue;
      }
      this.drawObject(ctx, c, m, cx);
    }
  }

  drawMasked(ctx, maskObj, group, m, cx) {
    const content = this.$layer();
    const cctx = content.getContext('2d');
    for (const g of group) this.drawObject(cctx, g, m, cx);
    const mask = this.$layer();
    const mctx = mask.getContext('2d');
    this.drawMaskShape(mctx, maskObj, mul(m, maskObj.$m));
    cctx.setTransform(1, 0, 0, 1, 0, 0);
    cctx.globalAlpha = 1;
    cctx.globalCompositeOperation = 'destination-in';
    cctx.drawImage(mask, 0, 0);
    cctx.globalCompositeOperation = 'source-over';
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.drawImage(content, 0, 0);
    ctx.restore();
    this.$release(content);
    this.$release(mask);
  }

  // masks are drawn opaque, ignoring color transforms
  drawMaskShape(ctx, o, m) {
    if (o instanceof Shape) return this.drawShape(ctx, o, m, CX_IDENTITY);
    if (o instanceof TextField) return this.drawText(ctx, o, m, CX_IDENTITY);
    if (o.$raw instanceof MovieClip) {
      const mc = o.$raw;
      if (mc.$graphics) {
        ctx.setTransform(m[0], m[1], m[2], m[3], m[4], m[5]);
        ctx.globalAlpha = 1;
        mc.$graphics.render(ctx);
      }
      for (const c of mc.$children) if (c.$visible !== false || true) this.drawMaskShape(ctx, c, mul(m, c.$m));
    }
    if (o instanceof Button) for (const c of o.$visibleChildren) this.drawMaskShape(ctx, c, mul(m, c.$m));
  }

  drawLayered(ctx, o, m, cx) {
    const layer = this.$layer();
    const lctx = layer.getContext('2d');
    // draw content without alpha; alpha is applied at composition
    const a = cxAlpha(cx);
    const cxNoA = cx.slice(); cxNoA[3] = 1; cxNoA[7] = 0;
    this.drawContent(lctx, o, m, cxNoA);
    let src = layer;
    if (o.$mask) {
      const mask = this.$layer();
      this.drawMaskShape(mask.getContext('2d'), o.$mask, mul([this.scale, 0, 0, this.scale, 0, 0], o.$mask.$worldMatrix()));
      lctx.setTransform(1, 0, 0, 1, 0, 0);
      lctx.globalCompositeOperation = 'destination-in';
      lctx.drawImage(mask, 0, 0);
      lctx.globalCompositeOperation = 'source-over';
      this.$release(mask);
    }
    if (o.$filters && o.$filters.length) src = this.applyFilters(layer, o.$filters, o, m);
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = a;
    const bm = BLEND[o.$blend];
    if (bm) ctx.globalCompositeOperation = bm;
    ctx.drawImage(src, 0, 0);
    ctx.restore();
    if (src !== layer) this.$release(src);
    this.$release(layer);
  }

  applyFilters(layer, filters, o, m) {
    let cur = layer;
    const s = this.scale;
    for (const f of filters) {
      if (f.t === 'blur') {
        const r = ((f.bx + f.by) / 2) * s * 0.5 * Math.sqrt(Math.max(1, f.q || 1));
        if (r < 0.5) continue;
        const out = this.$layer();
        const octx = out.getContext('2d');
        this.$blurDraw(octx, cur, r);
        if (cur !== layer) this.$release(cur);
        cur = out;
      } else if (f.t === 'glow' || f.t === 'shadow') {
        if (f.inner) continue; // inner glow/shadow: not used visibly in this movie
        const out = this.$layer();
        const octx = out.getContext('2d');
        const c = f.c || [0, 0, 0, 255];
        const blur = ((f.bx + f.by) / 2) * s;
        let dx = 0, dy = 0;
        if (f.t === 'shadow') { dx = Math.cos(f.ang) * f.dist * s; dy = Math.sin(f.ang) * f.dist * s; }
        octx.shadowColor = `rgba(${c[0]},${c[1]},${c[2]},${Math.min(1, (c[3] / 255))})`;
        octx.shadowBlur = blur;
        octx.shadowOffsetX = dx + 10000;
        octx.shadowOffsetY = dy;
        const times = Math.max(1, Math.min(4, Math.round(f.str || 1)));
        for (let k = 0; k < times; k++) octx.drawImage(cur, -10000, 0);
        octx.shadowColor = 'transparent';
        if (!f.ko) octx.drawImage(cur, 0, 0);
        if (cur !== layer) this.$release(cur);
        cur = out;
      } else if (f.t === 'cmatrix' && f.m && f.m.length >= 20 && HAS_CTX_FILTER && this.gpuColorMatrix &&
          f.m[15] === 0 && f.m[16] === 0 && f.m[17] === 0 && f.m[18] === 1 && f.m[19] === 0) {
        // alpha untouched (so transparent pixels stay transparent): the GPU path
        const out = this.$layer();
        const octx = out.getContext('2d');
        octx.filter = cmFilterUrl(f.m);
        octx.drawImage(cur, 0, 0);
        octx.filter = 'none';
        if (cur !== layer) this.$release(cur);
        cur = out;
      } else if (f.t === 'cmatrix' && f.m && f.m.length >= 20) {
        const b = o.$localBounds ? transformRect(m, o.$localBounds()) : null;
        const x0 = Math.max(0, Math.floor(b ? b.x : 0)), y0 = Math.max(0, Math.floor(b ? b.y : 0));
        const x1 = Math.min(cur.width, Math.ceil(b ? b.x + b.w : cur.width)), y1 = Math.min(cur.height, Math.ceil(b ? b.y + b.h : cur.height));
        if (x1 <= x0 || y1 <= y0) continue;
        const cctx = cur.getContext('2d');
        const img = cctx.getImageData(x0, y0, x1 - x0, y1 - y0);
        const d = img.data, M = f.m;
        for (let i = 0; i < d.length; i += 4) {
          const r = d[i], g = d[i + 1], bb = d[i + 2], a = d[i + 3];
          if (!a) continue;
          // un-premultiply is not needed: getImageData returns straight alpha
          d[i] = M[0] * r + M[1] * g + M[2] * bb + M[3] * a + M[4];
          d[i + 1] = M[5] * r + M[6] * g + M[7] * bb + M[8] * a + M[9];
          d[i + 2] = M[10] * r + M[11] * g + M[12] * bb + M[13] * a + M[14];
          d[i + 3] = M[15] * r + M[16] * g + M[17] * bb + M[18] * a + M[19];
        }
        cctx.putImageData(img, x0, y0);
      }
    }
    return cur;
  }

  $blurDraw(octx, src, r) {
    if (HAS_CTX_FILTER) {
      octx.filter = `blur(${r.toFixed(2)}px)`;
      octx.drawImage(src, 0, 0);
      octx.filter = 'none';
      return;
    }
    // fallback: downsample / upsample approximation
    const k = Math.max(1, Math.min(16, r / 1.5));
    const w = Math.max(1, Math.round(src.width / k)), h = Math.max(1, Math.round(src.height / k));
    const tmp = document.createElement('canvas');
    tmp.width = w; tmp.height = h;
    const t = tmp.getContext('2d');
    t.imageSmoothingQuality = 'high';
    t.drawImage(src, 0, 0, w, h);
    octx.imageSmoothingQuality = 'high';
    octx.drawImage(tmp, 0, 0, src.width, src.height);
  }

  // static text (DefineText) drawn with the embedded font, glyph by glyph at the original
  // positions; returns false when a font is missing so that the SVG version is used instead
  drawStaticText(ctx, o, m, cx) {
    const st = o.$def.st;
    const fonts = this.player.movie.fonts;
    const fams = this.player.assets.fontFamilies;
    for (const rec of st.recs) if (!fams.get(rec.f) || !fonts[rec.f] || !fonts[rec.f].codes) return false;
    const tm = st.m ? mul(m, st.m) : m;
    ctx.setTransform(tm[0], tm[1], tm[2], tm[3], tm[4], tm[5]);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    for (const rec of st.recs) {
      const codes = fonts[rec.f].codes;
      const c = rec.c;
      const ch = (i) => Math.max(0, Math.min(255, Math.round(c[i] * cx[i] + cx[i + 4])));
      ctx.fillStyle = `rgb(${ch(0)},${ch(1)},${ch(2)})`;
      ctx.globalAlpha = Math.max(0, Math.min(1, (c[3] / 255) * cx[3] + cx[7] / 255));
      const restyle = this.player.assets.staticStyle(rec.f);
      if (restyle) {
        // the whole run in a modern face, centred on the span the original glyphs took
        let text = rec.g.map(([gi]) => String.fromCharCode(codes[gi] ?? 32)).join('');
        if (restyle.titleCase) text = text.toLowerCase().replace(/(^|[\s-])(\S)/g, (_, a, b) => a + b.toUpperCase());
        const span = rec.g.reduce((w, [, adv]) => w + adv, 0);
        ctx.font = `${restyle.weight || 400} ${rec.s * (restyle.scale || 1)}px "${restyle.face}"`;
        const w = ctx.measureText(text).width;
        ctx.fillText(text, rec.x + (span - w) / 2, rec.y - (rec.s * (1 - (restyle.scale || 1))) * 0.35);
        continue;
      }
      ctx.font = `${rec.s}px "${fams.get(rec.f)}"`;
      let x = rec.x;
      for (const [gi, adv] of rec.g) {
        const code = codes[gi];
        if (code !== undefined && code !== 32) ctx.fillText(String.fromCharCode(code), x, rec.y);
        x += adv;
      }
    }
    return true;
  }

  drawShape(ctx, o, m, cx) {
    const def = o.$def;
    if (def.st && this.drawStaticText(ctx, o, m, cx)) return;
    const sc = scaleOf(m);
    if (!sc) return;
    // cull
    const b = transformRect(m, { x: def.x, y: def.y, w: def.w, h: def.h });
    if (b.x > this.canvas.width || b.y > this.canvas.height || b.x + b.w < 0 || b.y + b.h < 0) return;
    const r = this.player.assets.raster(o.$id, sc);
    if (!r) return;
    let img = r.canvas;
    let filter = null;
    if (!cxIsAlphaOnly(cx)) {
      // a uniform multiplier with no offset is CSS brightness(): no tinted copy needed
      if (this.hasFilter && cx[0] === cx[1] && cx[1] === cx[2] && !cx[4] && !cx[5] && !cx[6]) filter = `brightness(${Math.max(0, cx[0])})`;
      else img = this.$tinted(o.$id, r, cx);
    }
    const k = 1 / r.scale;
    const mm = mul(m, [k, 0, 0, k, def.x, def.y].map((v, i) => (i < 4 ? v : v)));
    // translate(def.x,def.y) then scale(k): matrix = [k,0,0,k,def.x,def.y]
    ctx.setTransform(mm[0], mm[1], mm[2], mm[3], mm[4], mm[5]);
    ctx.globalAlpha = cxAlpha(cx);
    if (filter) {
      ctx.filter = filter;
      ctx.drawImage(img, 0, 0);
      ctx.filter = 'none';
    } else if (img === this.tintScratch) {
      ctx.drawImage(img, 0, 0, r.canvas.width, r.canvas.height, 0, 0, r.canvas.width, r.canvas.height);
    } else {
      ctx.drawImage(img, 0, 0);
    }
  }

  // A copy of a shape's raster with a colour transform applied. Static transforms are cached;
  // when a shape's transform changes every frame (a fade), the copy is made in one shared canvas
  // instead: a new canvas per shape per frame stalled the browser (canvas + GPU upload each time).
  $tinted(id, r, cx) {
    const shapeKey = id + '@' + r.scale;
    const key = shapeKey + ':' + cx.map((v) => Math.round(v * 100) / 100).join(',');
    let c = this.tintCache.get(key);
    if (c) return c;
    const src = r.canvas;
    const lastMiss = this.tintMiss.get(shapeKey);
    this.tintMiss.set(shapeKey, this.frameNo);
    const animating = lastMiss !== undefined && this.frameNo - lastMiss < 30;
    let t;
    if (animating) {
      c = this.tintScratch;
      if (!c || c.width < src.width || c.height < src.height) {
        c = this.tintScratch = document.createElement('canvas');
        c.width = Math.max(src.width, c ? c.width : 0, 256);
        c.height = Math.max(src.height, c ? c.height : 0, 256);
      }
      t = c.getContext('2d');
      t.globalCompositeOperation = 'source-over';
      t.clearRect(0, 0, src.width, src.height);
    } else {
      c = document.createElement('canvas');
      c.width = src.width; c.height = src.height;
      t = c.getContext('2d');
    }
    t.save();
    t.beginPath();
    t.rect(0, 0, src.width, src.height);
    t.clip();
    t.drawImage(src, 0, 0);
    const clamp = (v) => Math.max(0, Math.min(255, Math.round(v)));
    if (cx[0] !== 1 || cx[1] !== 1 || cx[2] !== 1) {
      t.globalCompositeOperation = 'multiply';
      t.fillStyle = `rgb(${clamp(cx[0] * 255)},${clamp(cx[1] * 255)},${clamp(cx[2] * 255)})`;
      t.fillRect(0, 0, c.width, c.height);
    }
    const add = [cx[4], cx[5], cx[6]];
    if (add.some((v) => v > 0)) {
      t.globalCompositeOperation = 'lighter';
      t.fillStyle = `rgb(${clamp(add[0])},${clamp(add[1])},${clamp(add[2])})`;
      t.fillRect(0, 0, c.width, c.height);
    }
    if (add.some((v) => v < 0)) {
      t.globalCompositeOperation = 'multiply';
      t.fillStyle = `rgb(${clamp(255 + Math.min(0, add[0]))},${clamp(255 + Math.min(0, add[1]))},${clamp(255 + Math.min(0, add[2]))})`;
      t.fillRect(0, 0, c.width, c.height);
    }
    t.globalCompositeOperation = 'destination-in';
    t.drawImage(src, 0, 0);
    t.restore();
    if (animating) return c;
    if (this.tintCache.size > 300) this.tintCache.clear();
    this.tintCache.set(key, c);
    return c;
  }

  drawText(ctx, o, m, cx) {
    ctx.setTransform(m[0], m[1], m[2], m[3], m[4], m[5]);
    ctx.globalAlpha = cxAlpha(cx);
    o.$render(ctx);
  }

  drawVideo(ctx, o, m, cx) {
    const img = this.player.assets.videoFrame(o.$id, o.$ratio);
    if (!img) return;
    ctx.setTransform(m[0], m[1], m[2], m[3], m[4], m[5]);
    ctx.globalAlpha = cxAlpha(cx);
    ctx.drawImage(img, 0, 0, o.$def.w, o.$def.h);
  }
}
