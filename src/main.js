import { Player } from './runtime/player.js';
import { clearCache } from './runtime/assets.js';
import scripts from './generated/scripts.js';
import { installGame, continueFrom, loadSave, clearSave, describeSave } from './game/index.js';
import { debugStart } from './game/debug.js';
import './style.css';

const canvas = document.getElementById('stage');
const loader = document.getElementById('loader');
const bar = document.getElementById('bar');
const menu = document.getElementById('menu');
const mb = document.getElementById('mb');
const credit = document.getElementById('credit');

function fit() {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const W = window.innerWidth, H = window.innerHeight;
  const s = Math.min(W / 800, H / 600);
  canvas.style.width = Math.floor(800 * s) + 'px';
  canvas.style.height = Math.floor(600 * s) + 'px';
  canvas.width = Math.round(800 * s * dpr);
  canvas.height = Math.round(600 * s * dpr);
  // the small copyright line goes under the stage, only if there is room for it there
  credit.style.display = H - Math.floor(600 * s) >= 32 ? 'block' : 'none';
}
fit();

const player = new Player(canvas, {
  base: import.meta.env.BASE_URL,
  scripts,
  hooks: { onStart: (p) => installGame(p) },
});

// any gesture on the page (including the start menu) unlocks audio
for (const ev of ['pointerdown', 'keydown']) {
  window.addEventListener(ev, () => { if (player.sound) player.sound.unlock(); }, { capture: true });
}

window.addEventListener('resize', () => { fit(); if (player.running) player.renderer.render(); });

// returns the save to continue from, or null for a new game
function askContinue(save) {
  return new Promise((resolve) => {
    menu.querySelector('.info').textContent = describeSave(save);
    menu.style.display = 'flex';
    menu.querySelector('.continue').onclick = () => { menu.style.display = 'none'; resolve(save); };
    menu.querySelector('.new').onclick = () => { menu.style.display = 'none'; clearSave(); resolve(null); };
  });
}

const MB = (n) => (n / 1048576).toFixed(1).replace('.', ',');
const N = (n) => n.toLocaleString('ru-RU');
function progress(p, info) {
  bar.style.width = Math.round(p * 100) + '%';
  if (!info) return;
  const { stage, net, done, total } = info;
  const fromCache = net.cached ? ` (из кэша ${MB(net.cached)} МБ)` : '';
  if (stage === 'download') mb.textContent = `Скачивание: ${MB(net.loaded)} из ${MB(net.total)} МБ${fromCache}`;
  else if (stage === 'shapes') mb.textContent = `Подготовка графики: ${N(done)} из ${N(total)}`;
  else if (stage === 'video') mb.textContent = `Кадры видео: ${N(done)} из ${N(total)}`;
}
const query = new URLSearchParams(location.search);
(query.has('nocache') ? clearCache() : Promise.resolve()).then(() => player.load(progress)).then(async () => {
  loader.style.display = 'none';
  const jump = debugStart(location.search);
  const save = jump ? null : loadSave();
  const from = jump || (save ? await askContinue(save) : null);
  player.start();
  if (from) continueFrom(player, from);
  canvas.focus();
}).catch((e) => {
  loader.textContent = 'Ошибка загрузки: ' + e.message;
  console.error(e);
});
globalThis.__player = player;
