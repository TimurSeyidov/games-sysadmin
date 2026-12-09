// Shapes drawn straight onto a canvas, without decoding them as SVG images.
//
// The shapes come from FFDec as small SVG documents. Decoding ~1900 of them as <img> costs the
// browser seconds of main-thread time (minutes on a slow machine), while the documents use only a
// tiny part of SVG: groups with matrices, paths filled with a colour, a gradient or a bitmap
// pattern, plain strokes, and <use> of a group. compile() turns such a document into a flat list
// of draw operations; draw() replays it with Path2D. Documents with anything else (SMIL
// animation, for one) compile to null and stay with the SVG image path.

const KNOWN = new Set(['svg', 'g', 'path', 'use', 'defs', 'linearGradient', 'radialGradient', 'stop', 'pattern', 'image']);
const IDENTITY = [1, 0, 0, 1, 0, 0];

const num = (t) => t.split(/[\s,]+/).filter(Boolean).map(Number);
const mul = (a, b) => [
  a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1],
  a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3],
  a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5],
];
function matrix(v) {
  if (!v) return null;
  const m = /^\s*matrix\(([^)]*)\)\s*$/.exec(v);
  if (!m) return undefined; // a transform this code does not read
  const n = num(m[1]);
  return n.length === 6 && n.every(isFinite) ? n : undefined;
}
function color(hex, opacity) {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) return null;
  const v = parseInt(m[1], 16);
  return `rgba(${v >> 16},${(v >> 8) & 255},${v & 255},${opacity})`;
}

// SVG text -> element tree
function parse(s) {
  const root = { tag: '#root', a: {}, kids: [] };
  const stack = [root];
  const re = /<(\/?)([\w:]+)((?:\s+[\w:-]+="[^"]*")*)\s*(\/?)>/g;
  let m;
  let last = 0;
  while ((m = re.exec(s))) {
    if (s.slice(last, m.index).trim()) return null; // text content: not a shape document
    last = re.lastIndex;
    const [, close, tag, attrs, self] = m;
    if (close) {
      if (stack.pop().tag !== tag) return null;
      continue;
    }
    const a = {};
    for (const am of attrs.matchAll(/([\w:-]+)="([^"]*)"/g)) a[am[1]] = am[2];
    const node = { tag, a, kids: [] };
    stack[stack.length - 1].kids.push(node);
    if (!self) stack.push(node);
  }
  return stack.length === 1 && root.kids.length === 1 && root.kids[0].tag === 'svg' ? root.kids[0] : null;
}

function styleOf(a) {
  // FFDec writes the pattern fill as style="fill:url(#...)"
  const out = {};
  if (a.style) for (const decl of a.style.split(';')) {
    const i = decl.indexOf(':');
    if (i > 0) out[decl.slice(0, i).trim()] = decl.slice(i + 1).trim();
  }
  return out;
}

// -> {w, h, ops, images:Set<number>} or null when the document needs the real SVG renderer
export function compile(s, expandPath) {
  const svg = parse(s);
  if (!svg) return null;
  const ids = new Map();
  let ok = true;
  (function index(n) {
    if (!KNOWN.has(n.tag)) ok = false;
    if (n.a.id) ids.set(n.a.id, n);
    n.kids.forEach(index);
  })(svg);
  if (!ok) return null;

  const images = new Set();
  const paints = new Map();
  function paint(v, opacity) {
    if (!v || v === 'none') return null;
    if (v[0] === '#') {
      const c = color(v, opacity);
      if (!c) throw 0;
      return { color: c };
    }
    const r = /^url\(#([^)]+)\)$/.exec(v);
    const n = r && ids.get(r[1]);
    if (!n) throw 0;
    if (paints.has(n)) return paints.get(n);
    let p;
    if (n.tag === 'pattern') {
      const img = n.kids.length === 1 && n.kids[0].tag === 'image' ? n.kids[0] : null;
      const href = img && /^@(\d+)$/.exec(img.a['xlink:href'] || '');
      if (!href || n.a.patternUnits !== 'userSpaceOnUse') throw 0;
      const m = matrix(n.a.patternTransform);
      if (m === undefined) throw 0;
      images.add(+href[1]);
      p = { pattern: { m: m || IDENTITY, img: +href[1], w: +img.a.width, h: +img.a.height } };
    } else if (n.tag === 'linearGradient' || n.tag === 'radialGradient') {
      if (n.a.gradientUnits !== 'userSpaceOnUse' || (n.a.spreadMethod && n.a.spreadMethod !== 'pad')) throw 0;
      const m = matrix(n.a.gradientTransform);
      if (m === undefined) throw 0;
      const stops = [];
      for (const st of n.kids) {
        if (st.tag !== 'stop') throw 0;
        const c = color(st.a['stop-color'] || '#000000', st.a['stop-opacity'] != null ? +st.a['stop-opacity'] : 1);
        if (!c) throw 0;
        stops.push([Math.min(1, Math.max(0, +st.a.offset || 0)), c]);
      }
      const f = (k, d) => (n.a[k] != null ? +n.a[k] : d);
      p = { grad: n.tag === 'linearGradient'
        ? { linear: [f('x1', 0), f('y1', 0), f('x2', 1), f('y2', 0)], m: m || IDENTITY, stops }
        : { radial: [f('fx', f('cx', 0.5)), f('fy', f('cy', 0.5)), f('cx', 0.5), f('cy', 0.5), f('r', 0.5)], m: m || IDENTITY, stops } };
    } else throw 0;
    paints.set(n, p);
    return p;
  }

  const ops = [];
  const INHERIT = ['fill', 'fill-opacity', 'fill-rule', 'stroke', 'stroke-width', 'stroke-opacity', 'stroke-linecap', 'stroke-linejoin'];
  function walk(n, M, inh, depth) {
    if (depth > 16) throw 0;
    const st = styleOf(n.a);
    const own = { ...inh };
    for (const k of INHERIT) {
      const v = st[k] != null ? st[k] : n.a[k];
      if (v != null) own[k] = v;
    }
    const t = matrix(n.a.transform);
    if (t === undefined) throw 0;
    const m = t ? mul(M, t) : M;
    switch (n.tag) {
      case 'svg':
      case 'g':
        for (const k of n.kids) walk(k, m, own, depth + 1);
        break;
      case 'use': {
        const r = /^#(.+)$/.exec(n.a['xlink:href'] || '');
        const ref = r && ids.get(r[1]);
        if (!ref || (n.a.x && +n.a.x) || (n.a.y && +n.a.y)) throw 0;
        walk(ref, m, own, depth + 1);
        break;
      }
      case 'path': {
        // packed path data is expanded only when the shape is first drawn: expanding all 18 MB
        // of it up front was most of the loading time
        const D = n.a.D, d = n.a.d;
        if (!D && !d) break;
        const fo = own['fill-opacity'] != null ? +own['fill-opacity'] : 1;
        const so = own['stroke-opacity'] != null ? +own['stroke-opacity'] : 1;
        const fill = paint(own.fill == null ? '#000000' : own.fill, fo);
        const sw = own['stroke-width'] != null ? +own['stroke-width'] : 1;
        const stroke = sw > 0 ? paint(own.stroke, so) : null;
        if (stroke && !stroke.color) throw 0;
        if (!fill && !stroke) break;
        ops.push({
          m, D, d, rule: own['fill-rule'] === 'evenodd' ? 'evenodd' : 'nonzero',
          fill, fo, stroke, sw, cap: own['stroke-linecap'] || 'butt', join: own['stroke-linejoin'] || 'miter',
        });
        break;
      }
      // defs, gradients and patterns draw nothing by themselves
    }
  }
  try {
    walk(svg, IDENTITY, {}, 0);
  } catch {
    return null;
  }
  return { w: parseFloat(svg.a.width), h: parseFloat(svg.a.height), ops, images, expandPath };
}

function invert(m) {
  const det = m[0] * m[3] - m[1] * m[2];
  if (!det || !isFinite(det)) return null;
  return [m[3] / det, -m[1] / det, -m[2] / det, m[0] / det, (m[2] * m[5] - m[3] * m[4]) / det, (m[1] * m[4] - m[0] * m[5]) / det];
}

// sx, sy: from the document's own size to the raster; bitmap(i) -> a decoded ImageBitmap
export function draw(ctx, plan, sx, sy, bitmap) {
  for (const op of plan.ops) {
    const path = op.path || (op.path = new Path2D(op.D != null ? plan.expandPath(op.D) : op.d));
    ctx.setTransform(sx, 0, 0, sy, 0, 0);
    ctx.transform(op.m[0], op.m[1], op.m[2], op.m[3], op.m[4], op.m[5]);
    const f = op.fill;
    if (f && f.color) {
      ctx.fillStyle = f.color;
      ctx.fill(path, op.rule);
    } else if (f && f.grad) {
      const g = f.grad;
      // canvas gradients take no transform: fill in the gradient's own space, with the path
      // carried there by the inverse matrix
      const inv = invert(g.m);
      ctx.globalAlpha = op.fo;
      if (inv) {
        ctx.save();
        ctx.transform(g.m[0], g.m[1], g.m[2], g.m[3], g.m[4], g.m[5]);
        const cg = g.linear ? ctx.createLinearGradient(...g.linear) : ctx.createRadialGradient(g.radial[0], g.radial[1], 0, g.radial[2], g.radial[3], g.radial[4]);
        for (const [o, c] of g.stops) cg.addColorStop(o, c);
        const p2 = new Path2D();
        p2.addPath(path, new DOMMatrix(inv));
        ctx.fillStyle = cg;
        ctx.fill(p2, op.rule);
        ctx.restore();
      } else if (g.stops.length) {
        ctx.fillStyle = g.stops[g.stops.length - 1][1];
        ctx.fill(path, op.rule);
      }
      ctx.globalAlpha = 1;
    } else if (f && f.pattern) {
      const p = f.pattern;
      const bmp = bitmap(p.img);
      if (bmp) {
        const pat = ctx.createPattern(bmp, 'repeat');
        // the bitmap is laid out at the image element's size inside the pattern tile
        pat.setTransform(new DOMMatrix(p.m).scale(p.w / bmp.width, p.h / bmp.height));
        // smoothed even where FFDec marks the bitmap "pixelated": Chrome smooths those in SVG
        // too, and that is the look the port has always had
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.globalAlpha = op.fo;
        ctx.fillStyle = pat;
        ctx.fill(path, op.rule);
        ctx.globalAlpha = 1;
      }
    }
    if (op.stroke) {
      ctx.strokeStyle = op.stroke.color;
      ctx.lineWidth = op.sw;
      ctx.lineCap = op.cap;
      ctx.lineJoin = op.join;
      ctx.miterLimit = 4; // the SVG default; canvas defaults to 10
      ctx.stroke(path);
    }
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
}
