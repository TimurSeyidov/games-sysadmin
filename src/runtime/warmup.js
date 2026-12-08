// Background pre-rasterization of shapes that the current scene can show.
// Rasterizing a big SVG the first time it is drawn costs tens of milliseconds, so when a window
// (schema, journal, sticker...) opens for the first time the animation stutters. Here we walk
// everything reachable from the current scene (including hidden clips and all their frames),
// estimate the scale each shape will be drawn at, and rasterize it in idle time.
import { scaleOf } from './geom.js';

const BUDGET_PX = 90e6; // stop warming when the raster cache gets this big (eviction starts at 120e6)

export class Warmup {
  constructor(player) {
    this.player = player;
    this.queue = [];
    this.seen = new Set();
    this.scheduled = false;
    this.lastRootFrame = -1;
  }

  // call once per tick; re-scans when the root timeline moved to another frame
  update() {
    const root = this.player.root && this.player.root.$raw;
    if (!root || root.$frame === this.lastRootFrame) return;
    this.lastRootFrame = root.$frame;
    const stage = this.player.renderer.scale || 1;
    const visited = new Set();
    for (const c of root.$children) {
      const m = c.$raw.$worldMatrix ? c.$raw.$worldMatrix() : [1, 0, 0, 1, 0, 0];
      this.collect(c.$id, scaleOf(m) * stage, visited, 0);
    }
    this.schedule();
  }

  collect(id, scale, visited, depth) {
    if (depth > 40 || !scale) return;
    const def = this.player.movie.chars[id];
    if (!def) return;
    const key = id + '@' + Math.round(Math.log2(scale) * 4);
    if (visited.has(key)) return;
    visited.add(key);
    if (def.t === 'shape' && def.st) return; // drawn as text
    if (def.t === 'shape') {
      if (!this.seen.has(key)) { this.seen.add(key); this.queue.push([+id, scale]); }
      return;
    }
    if (def.t === 'sprite') {
      for (const fr of def.frames) {
        for (const op of fr) {
          if (op[0] !== 'p' || op[1].c === undefined) continue;
          const o = op[1];
          this.collect(o.c, scale * (o.m ? scaleOf(o.m) : 1), visited, depth + 1);
        }
      }
    } else if (def.t === 'button') {
      for (const r of def.recs || []) this.collect(r.c, scale * (r.m ? scaleOf(r.m) : 1), visited, depth + 1);
    }
  }

  schedule() {
    if (this.scheduled || !this.queue.length) return;
    this.scheduled = true;
    const run = (deadline) => {
      this.scheduled = false;
      const assets = this.player.assets;
      const t0 = performance.now();
      const left = () => (deadline && deadline.timeRemaining ? deadline.timeRemaining() : 8 - (performance.now() - t0));
      while (this.queue.length && left() > 2) {
        if (assets.rasterBudget > BUDGET_PX) { this.queue.length = 0; break; }
        const [id, scale] = this.queue.shift();
        assets.raster(id, scale);
      }
      this.schedule();
    };
    if (typeof requestIdleCallback === 'function') requestIdleCallback(run, { timeout: 500 });
    else setTimeout(run, 30);
  }
}
