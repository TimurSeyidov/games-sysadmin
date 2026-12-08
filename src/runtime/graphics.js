// AS2 MovieClip drawing API (beginFill / moveTo / lineTo / curveTo / endFill / lineStyle).
export class Graphics {
  constructor() { this.clear(); }
  clear() {
    this.cmds = []; // {fill, stroke, path:[...]}
    this.cur = null;
    this.fill = null;
    this.stroke = null;
    this.x = 0; this.y = 0;
    this.$bounds = null;
  }
  $color(c, a) {
    c = (+c || 0) >>> 0;
    const al = a === undefined ? 1 : Math.max(0, Math.min(100, +a)) / 100;
    return `rgba(${(c >> 16) & 255},${(c >> 8) & 255},${c & 255},${al})`;
  }
  $start() {
    if (!this.cur) {
      this.cur = { fill: this.fill, stroke: this.stroke, path: [['M', this.x, this.y]] };
      this.cmds.push(this.cur);
    }
  }
  beginFill(c, a) { this.endFill(); this.fill = this.$color(c, a); }
  endFill() { this.cur = null; this.fill = null; }
  lineStyle(w, c, a) {
    this.cur = null;
    this.stroke = w === undefined || w === null ? null : { w: Math.max(+w || 0, 1), c: this.$color(c, a) };
  }
  moveTo(x, y) { this.x = +x || 0; this.y = +y || 0; this.cur = null; this.$grow(this.x, this.y); }
  lineTo(x, y) {
    this.$start();
    this.x = +x || 0; this.y = +y || 0;
    this.cur.path.push(['L', this.x, this.y]);
    this.$grow(this.x, this.y);
  }
  curveTo(cx, cy, x, y) {
    this.$start();
    this.x = +x || 0; this.y = +y || 0;
    this.cur.path.push(['Q', +cx || 0, +cy || 0, this.x, this.y]);
    this.$grow(+cx || 0, +cy || 0);
    this.$grow(this.x, this.y);
  }
  $grow(x, y) {
    const b = this.$bounds;
    if (!b) { this.$bounds = { x0: x, y0: y, x1: x, y1: y }; return; }
    if (x < b.x0) b.x0 = x; if (y < b.y0) b.y0 = y; if (x > b.x1) b.x1 = x; if (y > b.y1) b.y1 = y;
  }
  bounds() {
    const b = this.$bounds;
    return b ? { x: b.x0, y: b.y0, w: b.x1 - b.x0, h: b.y1 - b.y0 } : null;
  }
  $path(cmd) {
    const p = new Path2D();
    for (const s of cmd.path) {
      if (s[0] === 'M') p.moveTo(s[1], s[2]);
      else if (s[0] === 'L') p.lineTo(s[1], s[2]);
      else p.quadraticCurveTo(s[1], s[2], s[3], s[4]);
    }
    return p;
  }
  render(ctx) {
    for (const cmd of this.cmds) {
      const p = this.$path(cmd);
      if (cmd.fill) { ctx.fillStyle = cmd.fill; ctx.fill(p); }
      if (cmd.stroke) { ctx.strokeStyle = cmd.stroke.c; ctx.lineWidth = cmd.stroke.w; ctx.stroke(p); }
    }
  }
  hit(pt) {
    const b = this.$bounds;
    if (!b) return false;
    const [x, y] = pt;
    if (x < b.x0 || y < b.y0 || x > b.x1 || y > b.y1) return false;
    const ctx = Graphics.$hitCtx || (Graphics.$hitCtx = new OffscreenCanvas(1, 1).getContext('2d'));
    for (const cmd of this.cmds) if (cmd.fill && ctx.isPointInPath(this.$path(cmd), x, y)) return true;
    return false;
  }
}
