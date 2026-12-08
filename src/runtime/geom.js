// Affine matrices are [a, b, c, d, tx, ty]:  x' = a*x + c*y + tx,  y' = b*x + d*y + ty  (Flash layout)
export const IDENTITY = Object.freeze([1, 0, 0, 1, 0, 0]);

export function mul(p, l) {
  return [
    p[0] * l[0] + p[2] * l[1],
    p[1] * l[0] + p[3] * l[1],
    p[0] * l[2] + p[2] * l[3],
    p[1] * l[2] + p[3] * l[3],
    p[0] * l[4] + p[2] * l[5] + p[4],
    p[1] * l[4] + p[3] * l[5] + p[5],
  ];
}

export function invert(m) {
  const det = m[0] * m[3] - m[1] * m[2];
  if (!det) return null;
  const id = 1 / det;
  return [
    m[3] * id, -m[1] * id, -m[2] * id, m[0] * id,
    (m[2] * m[5] - m[3] * m[4]) * id,
    (m[1] * m[4] - m[0] * m[5]) * id,
  ];
}

export function apply(m, x, y) {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

export function transformRect(m, r) {
  if (!r) return null;
  const pts = [apply(m, r.x, r.y), apply(m, r.x + r.w, r.y), apply(m, r.x, r.y + r.h), apply(m, r.x + r.w, r.y + r.h)];
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of pts) {
    if (x < x0) x0 = x; if (y < y0) y0 = y; if (x > x1) x1 = x; if (y > y1) y1 = y;
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

export function unionRect(a, b) {
  if (!a) return b;
  if (!b) return a;
  const x0 = Math.min(a.x, b.x), y0 = Math.min(a.y, b.y);
  const x1 = Math.max(a.x + a.w, b.x + b.w), y1 = Math.max(a.y + a.h, b.y + b.h);
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

export function scaleOf(m) {
  return Math.max(Math.hypot(m[0], m[1]), Math.hypot(m[2], m[3]));
}

// Color transforms are [rMul, gMul, bMul, aMul, rAdd, gAdd, bAdd, aAdd]; multipliers 0..1, adds -255..255
export const CX_IDENTITY = Object.freeze([1, 1, 1, 1, 0, 0, 0, 0]);

export function cxMul(p, c) {
  // apply child c first, then parent p
  return [
    p[0] * c[0], p[1] * c[1], p[2] * c[2], p[3] * c[3],
    p[0] * c[4] + p[4], p[1] * c[5] + p[5], p[2] * c[6] + p[6], p[3] * c[7] + p[7],
  ];
}

export function cxIsAlphaOnly(c) {
  return c[0] === 1 && c[1] === 1 && c[2] === 1 && c[4] === 0 && c[5] === 0 && c[6] === 0 && c[7] === 0;
}

export function cxAlpha(c) {
  return Math.max(0, Math.min(1, c[3] + c[7] / 255));
}
