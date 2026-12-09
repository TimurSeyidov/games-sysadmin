// The network schema keeps the IP addresses typed on it.
//
// On the network schema (sprite 1322 on day 1, 2512 on day 3) the workers' ("Гастарбайтеры")
// computers get their addresses in clip 1152, eight input fields t1..t8. On frame 14 the schema
// swaps that clip for the lights-out animation (clip 1321), which only paints the eight boxes,
// empty. In the original the boxes looked like the input fields' own background, so this went
// unnoticed; with the white inputs of this port (see assets.js FIELD_STYLES) the empty boxes stand
// out. The typed addresses are put back into the animation here, as read-only fields at the same
// places.
//
// The secretary (Кристина) gets hers on day 3 in clip 911 ("secr"), field t1 on its frame 22. The
// lights-out animation paints her box empty too, and after the final dialogue the schema plays
// its frames again with a new clip 911 that has no field at all: hers is put back in both.
//
// The addresses are kept in _global.jsGastIPs ("ip|ip|...") and _global.jsSecrIP, so a save
// restores them too. Without them (a debug start) the workers get the right addresses in their
// usual order and the secretary, on day 3, a valid one.

import { mul, invert } from '../runtime/geom.js';

const SCHEMAS = [1322, 2512];
const INPUTS = 1152; // the eight inputs
const ANIM = 1321; // the lights-out animation
const BASE = 1230; // its bottom layer, the painted schema: the fields go in there, under the
// darkening and the effects drawn above it
const KEY = 'jsGastIPs';
const SECR = 911; // the secretary's computer
const SECR_FRAME = 22; // where its input t1 lives
const SECR_KEY = 'jsSecrIP';
const SECR_DEFAULT = '192.168.100.20';
const DAY3_SCHEMA = 2512;
const DEFAULT = ['192.168.0.18', '192.168.0.19', '192.168.0.22', '192.168.0.23',
  '192.168.0.24', '192.168.0.27', '192.168.0.28', '192.168.0.30'];

// placements inside the schema sprite: 1152 on frame 11, 1321 on frame 14 (the same in both)
function placement(movie, parent, child) {
  for (const fr of movie.chars[parent].frames) {
    for (const op of fr) if (op[0] === 'p' && op[1].c === child && op[1].m) return op[1].m;
  }
  return null;
}

// the inputs t1..t8: [edit char id, matrix in clip 1152]
function inputs(movie) {
  const out = [];
  for (const fr of movie.chars[INPUTS].frames) {
    for (const op of fr) {
      const p = op[1];
      if (op[0] === 'p' && p && /^t[1-8]$/.test(p.n || '') && p.c) out[+p.n.slice(1) - 1] = [p.c, p.m];
    }
  }
  return out;
}

export function installSchemaIps(player) {
  const movie = player.movie;
  const fields = inputs(movie);
  if (fields.length !== 8 || fields.some((f) => !f)) return;
  const inSchema = placement(movie, SCHEMAS[0], INPUTS);
  const animIn = placement(movie, SCHEMAS[0], ANIM);
  if (!inSchema || !animIn) return;
  // clip 1152 space -> clip 1321 space
  const toAnim = mul(invert(animIn), inSchema);
  // the secretary's field: edit char and matrix in clip 911, and in clip 1321
  let secr = null;
  movie.chars[SECR].frames[SECR_FRAME - 1].forEach((op) => {
    if (op[0] === 'p' && op[1].n === 't1' && op[1].c) secr = [op[1].c, op[1].m];
  });
  const secrIn = placement(movie, SCHEMAS[0], SECR);
  const secrToAnim = secr && secrIn ? mul(mul(invert(animIn), secrIn), secr[1]) : null;

  const schemas = [];
  const find = (o, depth) => {
    for (const c of o.$children || []) {
      if (SCHEMAS.includes(c.$id)) schemas.push(c);
      else if (depth < 3 && c.$children) find(c, depth + 1);
    }
  };

  const prev = player.hooks.afterTick;
  player.hooks.afterTick = (p) => {
    if (prev) prev(p);
    schemas.length = 0;
    find(p.root.$raw, 0);
    for (const s of schemas) {
      if (!s.$visible) continue;
      for (const c of s.$children) {
        if (c.$id === INPUTS) remember(p, c);
        else if (c.$id === SECR) secretary(p, c);
        else if (c.$id === ANIM) place(p, c, s.$id);
      }
    }
  };

  function remember(p, clip) {
    const self = clip.$self;
    const ips = [];
    for (let i = 1; i <= 8; i++) {
      const t = self['t' + i];
      ips.push(t && typeof t.text === 'string' ? t.text.trim() : '');
    }
    if (ips.every((v) => v)) p.avm.global[KEY] = ips.join('|');
  }

  function secrIp(p, schemaId) {
    const v = String(p.avm.global[SECR_KEY] || '');
    return v || (schemaId === DAY3_SCHEMA ? SECR_DEFAULT : '');
  }

  // clip 911: remember the address once it is accepted (comp1 starts playing); on its other
  // frames, where it has no field, show the remembered one
  function secretary(p, clip) {
    const self = clip.$self;
    if (clip.$frame === SECR_FRAME) {
      const t = self.t1, comp = self.comp1;
      if (t && comp && comp.$raw.$frame > 1 && String(t.text).trim()) p.avm.global[SECR_KEY] = String(t.text).trim();
      if (clip.$secrTf) { clip.$removeChild(clip.$secrTf); clip.$secrTf = null; }
      return;
    }
    const ip = String(p.avm.global[SECR_KEY] || '');
    if (!ip || clip.$secrTf || !secr) return;
    const tf = p.makeTextField({ ...movie.chars[secr[0]], readOnly: true, noSelect: true }, secr[0]);
    clip.$addChild(tf, 20000, 'secrIp');
    tf.$m = secr[1];
    tf.text = ip;
    clip.$secrTf = tf;
  }

  // (re)creates the fields in the animation's bottom layer and keeps them on the boxes
  function place(p, anim, schemaId) {
    const base = anim.$children.find((c) => c.$id === BASE);
    if (!base) return;
    if (base.$ips) {
      if (base.$ipsM === base.$m) return;
    } else {
      const saved = String(p.avm.global[KEY] || '').split('|');
      const ips = saved.length === 8 && saved.every((v) => v) ? saved : DEFAULT;
      base.$ips = fields.map(([id], i) => {
        const tf = p.makeTextField({ ...movie.chars[id], readOnly: true, noSelect: true }, id);
        base.$addChild(tf, 20000 + i, 'ip' + (i + 1));
        tf.text = ips[i];
        return tf;
      });
      const ip = secrToAnim && secrIp(p, schemaId);
      if (ip) {
        const tf = p.makeTextField({ ...movie.chars[secr[0]], readOnly: true, noSelect: true }, secr[0]);
        base.$addChild(tf, 20010, 'secrIp');
        tf.text = ip;
        base.$secrTf = tf;
      }
    }
    base.$ipsM = base.$m;
    const inv = invert(base.$m) || [1, 0, 0, 1, 0, 0];
    fields.forEach(([, m], i) => { base.$ips[i].$m = mul(inv, mul(toAnim, m)); });
    if (base.$secrTf) base.$secrTf.$m = mul(inv, secrToAnim);
  }
}
