// The final screen (root frame 58, sprite 2671) advertised HP and Intel seminars, prizes and a
// "blade server" page, with buttons opening links that no longer work. Here the advert text is
// wiped from the background picture (shape 2664: a flattened bitmap, the text is in its pixels),
// a congratulation is written in its place, and the link buttons are hidden.

const END_FRAME = 58;
const END_SPRITE = 2671;
const BACKGROUND = 2664;
const LINK_BUTTON = 2670; // "УЗНАТЬ ПОДРОБНЕЕ", unnamed; bled_btn and priz_btn are named

// areas in stage pixels: wiped row by row with a blend of the colours just outside them
const CARD = { x0: 166, x1: 634, y0: 206, y1: 380 }; // inside the rounded card
const STRIP = { x0: 30, x1: 770, y0: 478, y1: 540 }; // the brown strip with buttons and captions

const TITLE = 'Поздравляем!';
const BODY = [
  'Ты прошёл «Симулятор системного администратора» до конца.',
  'Сеть настроена, серверы работают, пользователи довольны — а значит, доволен и босс.',
];
const SIGN = 'Отличная работа, админ!';

function wipe(ctx, k, a) {
  const x0 = Math.round(a.x0 * k), x1 = Math.round(a.x1 * k);
  const y0 = Math.round(a.y0 * k), y1 = Math.round(a.y1 * k);
  const w = x1 - x0 + 1, h = y1 - y0 + 1;
  const img = ctx.getImageData(x0, y0, w, h);
  const d = img.data;
  for (let y = 0; y < h; y++) {
    const L = (y * w) * 4, R = (y * w + w - 1) * 4;
    for (let x = 1; x < w - 1; x++) {
      const t = x / (w - 1), i = (y * w + x) * 4;
      for (let ch = 0; ch < 4; ch++) d[i + ch] = d[L + ch] * (1 - t) + d[R + ch] * t;
    }
  }
  ctx.putImageData(img, x0, y0);
}

function wrap(ctx, text, maxW) {
  const lines = [];
  let line = '';
  for (const word of text.split(' ')) {
    const next = line ? line + ' ' + word : word;
    if (line && ctx.measureText(next).width > maxW) { lines.push(line); line = word; } else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

function retouch(ctx, k) {
  wipe(ctx, k, CARD);
  wipe(ctx, k, STRIP);
  ctx.save();
  ctx.setTransform(k, 0, 0, k, 0, 0);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  const cx = 400;
  ctx.font = '600 20px "ui-inter", Arial, sans-serif';
  const body = [];
  ctx.font = '400 14px "ui-inter", Arial, sans-serif';
  for (const p of BODY) body.push(...wrap(ctx, p, 450));
  // title, body, signature: centred as a block in the card
  const lh = 21;
  const blockH = 26 + body.length * lh + 12 + lh;
  let y = (CARD.y0 + CARD.y1) / 2 - blockH / 2 + 18;
  ctx.fillStyle = '#1c1c1c';
  ctx.font = '600 20px "ui-inter", Arial, sans-serif';
  ctx.fillText(TITLE, cx, y);
  y += 26 + 4;
  ctx.fillStyle = '#8c1010';
  ctx.font = '400 14px "ui-inter", Arial, sans-serif';
  for (const l of body) { ctx.fillText(l, cx, y); y += lh; }
  y += 12;
  ctx.fillStyle = '#1c1c1c';
  ctx.font = '600 15px "ui-inter", Arial, sans-serif';
  ctx.fillText(SIGN, cx, y);
  ctx.restore();
}

export function installEnding(player) {
  player.assets.rasterHooks.set(BACKGROUND, retouch);
  // hide the link buttons whenever the final screen is shown
  const prev = player.hooks.afterTick;
  player.hooks.afterTick = (p) => {
    if (prev) prev(p);
    if (p.root.$raw.$frame !== END_FRAME) return;
    for (const c of p.root.$raw.$children) {
      if (c.$id !== END_SPRITE) continue;
      for (const b of c.$children || []) {
        if ((b.$name === 'bled_btn' || b.$name === 'priz_btn' || b.$id === LINK_BUTTON) && b.$visible) b.$visible = false;
      }
    }
  };
}
