import { compile, draw as drawVector } from './vector.js';
// Asset loading and caching: shape SVGs (rasterized per scale bucket), fonts, video frames.
const MAX_RASTER = 4096;

function makeCanvas(w, h) {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
}

// Bytes loaded so far, for the loading screen. `total` comes from movie.bytes (written by
// tools/pack.py) plus the size of movie.json.z itself; `cached` = bytes taken from the cache.
// onFile(url, bytes, fromCache) is called once per finished file (the boot log of the loader).
export const net = { loaded: 0, total: 0, cached: 0, onChange: null, onFile: null };

// Downloaded files are kept in the Cache Storage of the browser, under the asset version
// (movie.version, a hash written by tools/pack.py): the next visit reads them from disk, and
// a new build gets a new version, so stale files are never used (and are deleted).
const CACHE_NAME = 'sysadmin-js-assets';
let cache = null;
let version = '';
export async function openCache(v) {
  version = v || '';
  cache = null;
  if (!version || typeof caches === 'undefined') return; // e.g. plain http on a non-localhost host
  try {
    cache = await caches.open(CACHE_NAME);
    for (const req of await cache.keys()) if (!req.url.endsWith('v=' + version)) await cache.delete(req);
  } catch (e) {
    cache = null;
  }
}
// throw the cached files away (debug: ?nocache)
export async function clearCache() {
  try { if (typeof caches !== 'undefined') await caches.delete(CACHE_NAME); } catch (e) { /* ignore */ }
}

// fetch a file as an ArrayBuffer, counting the bytes as they arrive
export async function fetchBytes(url, { cacheable = true } = {}) {
  const key = cache && cacheable ? url + (url.includes('?') ? '&' : '?') + 'v=' + version : null;
  if (key) {
    try {
      const hit = await cache.match(key);
      if (hit) {
        const ab = await hit.arrayBuffer();
        net.loaded += ab.byteLength;
        net.cached += ab.byteLength;
        if (net.onChange) net.onChange();
        if (net.onFile) net.onFile(url, ab.byteLength, true);
        return ab;
      }
    } catch (e) { /* fall through to the network */ }
  }
  const ab = await download(url, cacheable ? undefined : 'no-cache');
  if (net.onFile) net.onFile(url, ab.byteLength, false);
  if (key) cache.put(key, new Response(ab.slice(0))).catch(() => {});
  return ab;
}

async function download(url, mode) {
  const res = await fetch(url, mode ? { cache: mode } : undefined);
  if (!res.ok) throw new Error(url + ': HTTP ' + res.status);
  if (!res.body) {
    const ab = await res.arrayBuffer();
    net.loaded += ab.byteLength;
    if (net.onChange) net.onChange();
    return ab;
  }
  const reader = res.body.getReader();
  const chunks = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    n += value.length;
    net.loaded += value.length;
    if (net.onChange) net.onChange();
  }
  const out = new Uint8Array(n);
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out.buffer;
}

// zlib-compressed bytes -> text
export function inflateText(ab) {
  return new Response(new Blob([ab]).stream().pipeThrough(new DecompressionStream('deflate'))).text();
}

export class Assets {
  constructor(base, movie) {
    this.base = base;
    this.movie = movie;
    this.images = new Map(); // shape id -> HTMLImageElement (decoded)
    this.loading = new Map(); // shape id -> Promise
    this.rasters = new Map(); // `${id}@${bucket}` -> canvas
    this.hitMasks = new Map(); // id -> {w,h,data,scale}
    this.videoFrames = new Map();
    this.bitmaps = new Map(); // images.bin index -> Promise<ImageBitmap>
    this.decodedBitmaps = new Map(); // images.bin index -> ImageBitmap
    this.fontFamilies = new Map();
    this.measureCtx = makeCanvas(1, 1).getContext('2d');
    this.rasterBudget = 0;
  }

  url(rel) { return this.base + rel; }

  // ---- packed files (see tools/pack.py) -----------------------------------------------------
  async loadPack() {
    const [pack, bin] = await Promise.all([
      fetchBytes(this.url('assets/shapes.pack')).then(inflateText).then((t) => JSON.parse(t)),
      fetchBytes(this.url('assets/images.bin')),
    ]);
    this.pack = pack.shapes;
    this.packImages = pack.images;
    this.imageBin = new Uint8Array(bin);
    this.imageUris = new Map();
  }
  // data: URI of a bitmap from images.bin (an svg drawn as an image cannot load other files)
  imageUri(i) {
    let u = this.imageUris.get(i);
    if (!u) {
      const [off, len] = this.packImages[i];
      const bytes = this.imageBin.subarray(off, off + len);
      let bin = '';
      for (let k = 0; k < bytes.length; k += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(k, k + 0x8000));
      u = 'data:image/webp;base64,' + btoa(bin);
      this.imageUris.set(i, u);
    }
    return u;
  }
  // packed path data: integer twips, relative after the first point -> pixels
  static expandPath(d) {
    return d.replace(/ ?(-?\d+)/g, (_, n) => ' ' + n / 20).replace(/([Mlq]) /g, '$1');
  }
  shapeSvg(id) {
    const s = this.pack[id];
    if (!s) return null;
    return s
      .replace(/ D="([^"]*)"/g, (_, d) => ' d="' + Assets.expandPath(d) + '"')
      .replace(/"@(\d+)"/g, (_, i) => '"' + this.imageUri(+i) + '"');
  }

  // ---- fonts ------------------------------------------------------------------------------
  async loadFonts() {
    const jobs = [];
    for (const [id, f] of Object.entries(this.movie.fonts)) {
      if (!f.file) continue;
      const fam = 'swf-font-' + id;
      jobs.push(fetchBytes(this.url(f.file)).then((ab) => new FontFace(fam, ab).load()).then((ff) => { document.fonts.add(ff); this.fontFamilies.set(+id, fam); }).catch((e) => console.warn('font', id, e)));
    }
    await Promise.all(jobs);
  }
  fontFamily(id, font) {
    const fam = this.fontFamilies.get(+id);
    const dev = this.deviceFont(font && font.name);
    return fam ? `"${fam}", ${dev}` : dev;
  }
  deviceFont(name) {
    if (!name) return 'Arial, sans-serif';
    if (name.includes('swf-font-') || name.includes(',')) return name;
    const n = name.replace(/_\d+pt_st$/i, '').replace(/^_/, '');
    const map = {
      sans: 'Arial, Helvetica, sans-serif', serif: '"Times New Roman", Times, serif', typewriter: '"Courier New", Courier, monospace',
      courier: '"Courier New", Courier, monospace', 'courier new': '"Courier New", Courier, monospace',
    };
    return map[n.toLowerCase()] || `"${n}", Arial, sans-serif`;
  }

  // ---- shapes ----------------------------------------------------------------------------
  shapeDef(id) { return this.movie.chars[id]; }

  // ---- shapes drawn without SVG (see vector.js) -----------------------------------------------
  // the bitmaps of pattern fills: decoded by createImageBitmap, off the main thread
  bitmap(i) {
    let p = this.bitmaps.get(i);
    if (!p) {
      const [off, len] = this.packImages[i];
      p = createImageBitmap(new Blob([this.imageBin.subarray(off, off + len)], { type: 'image/webp' }));
      this.bitmaps.set(i, p);
      p.then((bmp) => this.decodedBitmaps.set(i, bmp));
    }
    return p;
  }

  loadShape(id) {
    if (this.images.has(id)) return Promise.resolve(this.images.get(id));
    if (this.loading.has(id)) return this.loading.get(id);
    const def = this.shapeDef(id);
    const plan = def && def.pk && this.pack[id] ? compile(this.pack[id], Assets.expandPath) : null;
    if (plan) {
      plan.native = true;
      if (!plan.images.size) {
        this.images.set(id, plan);
        return Promise.resolve(plan);
      }
      const p = Promise.all([...plan.images].map((i) => this.bitmap(i)))
        .then(() => plan, (e) => { console.warn('shape bitmaps failed', id, e); return null; })
        .then((r) => { this.images.set(id, r); this.loading.delete(id); return r; });
      this.loading.set(id, p);
      return p;
    }
    const svg = def && def.pk ? this.shapeSvg(id) : null;
    if (!svg) return Promise.resolve(null);
    const img = new Image();
    img.decoding = 'async';
    // a data: URL decodes several times faster than a blob: URL (no trip through the loader)
    const src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    const p = new Promise((resolve) => {
      img.onload = () => {
        const done = () => { this.images.set(id, img); this.loading.delete(id); resolve(img); };
        if (img.decode) img.decode().then(done, done); else done();
      };
      img.onerror = () => { console.warn('shape load failed', id); this.images.set(id, null); this.loading.delete(id); resolve(null); };
    });
    img.src = src;
    this.loading.set(id, p);
    return p;
  }

  async preloadShapes(ids, onProgress) {
    let done = 0;
    const list = [...ids];
    const total = list.length;
    const queue = list.slice();
    let slice = performance.now();
    const worker = async () => {
      while (queue.length) {
        const id = queue.shift();
        await this.loadShape(id);
        done++;
        if (onProgress) onProgress(done / total, done, total);
        // most shapes now compile synchronously: let the page repaint the boot log now and then
        if (performance.now() - slice > 30) {
          await new Promise((r) => setTimeout(r, 0));
          slice = performance.now();
        }
      }
    };
    await Promise.all(Array.from({ length: 12 }, worker));
  }

  // returns {canvas, scale} or null if not loaded yet
  raster(id, scale) {
    const img = this.images.get(id);
    if (!img) {
      if (!this.images.has(id)) this.loadShape(id);
      return null;
    }
    const def = this.shapeDef(id);
    let bucket = Math.pow(2, Math.ceil(Math.log2(Math.max(scale, 0.0625)) * 2) / 2);
    const maxDim = Math.max(def.w, def.h, 1);
    if (maxDim * bucket > MAX_RASTER) bucket = MAX_RASTER / maxDim;
    const key = id + '@' + bucket.toFixed(4);
    let c = this.rasters.get(key);
    if (c) return { canvas: c, scale: bucket };
    const w = Math.max(1, Math.ceil(def.w * bucket));
    const h = Math.max(1, Math.ceil(def.h * bucket));
    c = makeCanvas(w, h);
    const ctx = c.getContext('2d');
    try {
      if (img.native) drawVector(ctx, img, (def.w * bucket) / img.w, (def.h * bucket) / img.h, (i) => this.decodedBitmaps.get(i));
      else ctx.drawImage(img, 0, 0, def.w * bucket, def.h * bucket);
    } catch (e) {
      console.warn('raster failed', id, e);
    }
    this.rasters.set(key, c);
    this.rasterBudget += w * h;
    if (this.rasterBudget > 120e6) this.$evict();
    return { canvas: c, scale: bucket };
  }
  $evict() {
    // drop half of the cache (Map iteration order = insertion order -> oldest first)
    let n = Math.floor(this.rasters.size / 2);
    for (const [k, c] of this.rasters) {
      if (n-- <= 0) break;
      this.rasterBudget -= c.width * c.height;
      this.rasters.delete(k);
    }
  }

  shapeHit(id, lx, ly) {
    let hm = this.hitMasks.get(id);
    if (!hm) {
      const r = this.raster(id, 1);
      if (!r) return true; // not loaded: fall back to bounds
      // read back through a CPU-side canvas: the raster itself stays GPU-friendly
      const rc = makeCanvas(r.canvas.width, r.canvas.height);
      const ctx = rc.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(r.canvas, 0, 0);
      const data = ctx.getImageData(0, 0, r.canvas.width, r.canvas.height).data;
      const a = new Uint8Array(r.canvas.width * r.canvas.height);
      for (let i = 0; i < a.length; i++) a[i] = data[i * 4 + 3];
      hm = { w: r.canvas.width, h: r.canvas.height, a, scale: r.scale };
      this.hitMasks.set(id, hm);
    }
    const x = Math.floor(lx * hm.scale), y = Math.floor(ly * hm.scale);
    if (x < 0 || y < 0 || x >= hm.w || y >= hm.h) return false;
    return hm.a[y * hm.w + x] > 8;
  }

  // ---- video --------------------------------------------------------------------------------
  // every frame is decoded up front: decoding an 800x600 frame on demand stalls the animation
  // download the video files (decoded later by decodeVideos)
  async loadVideos() {
    const vids = Object.entries(this.movie.chars).filter(([, d]) => d.t === 'video' && d.bin);
    this.videoBins = new Map(await Promise.all(vids.map(async ([id, def]) => [id, await fetchBytes(this.url(def.bin))])));
  }
  async decodeVideos(onProgress) {
    const jobs = [];
    for (const [id, bin] of this.videoBins) this.movie.chars[id].fr.forEach((f, i) => { if (f) jobs.push([id, i, bin, f]); });
    let done = 0;
    const queue = jobs.slice();
    const worker = async () => {
      while (queue.length) {
        const [id, i, bin, f] = queue.shift();
        try {
          this.videoFrames.set(id + ':' + i, await createImageBitmap(new Blob([new Uint8Array(bin, f[0], f[1])], { type: 'image/webp' })));
        } catch (e) { console.warn('video frame', id, i, e); }
        done++;
        if (onProgress) onProgress(done / jobs.length, done, jobs.length);
      }
    };
    await Promise.all(Array.from({ length: 4 }, worker));
    this.videoBins = null;
  }

  videoFrame(id, idx) {
    const def = this.movie.chars[id];
    if (!def || !def.fr) return null;
    idx = Math.max(0, Math.min(def.fr.length - 1, idx | 0));
    return this.videoFrames.get(id + ':' + idx) || null;
  }
}
