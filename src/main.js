import { Player } from './runtime/player.js';
import { clearCache, net } from './runtime/assets.js';
import { BootLog, kernelBanner, size } from './boot.js';
import scripts from './generated/scripts.js';
import { installGame, continueFrom, loadSave, clearSave, describeSave } from './game/index.js';
import { debugStart } from './game/debug.js';
import './style.css';

const canvas = document.getElementById('stage');
const loader = document.getElementById('loader');
const menu = document.getElementById('menu');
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

// ---- loading screen: a Linux boot log -----------------------------------------------------
const boot = new BootLog(loader);
kernelBanner(boot);
let files = 0;
net.onFile = (url, bytes, cached) => {
  files++;
  const path = url.replace(player.base, '').replace(/^\.?\//, '');
  boot.kernel(`fetch: ${path} ${size(bytes)}${cached ? ' (cache)' : ''}`);
};
let stage = '';
let stageT = performance.now();
const took = () => ((performance.now() - stageT) / 1000).toFixed(2) + 's';
function progress(p, info) {
  if (!info) return;
  const { net: n, done, total } = info;
  if (info.stage !== stage) {
    // close the previous stage, with the time it took
    if (stage === 'download') {
      boot.progress('', null);
      boot.ok(`Reached target Game Assets (${files} files, ${size(n.total)}${n.cached ? ', ' + size(n.cached) + ' from cache' : ''}, ${took()}).`);
    } else if (stage === 'shapes') boot.done('shapes', `Started Vector Graphics Renderer (${took()}).`);
    else if (stage === 'video') boot.done('video', `Started Video Frame Decoder (${took()}).`);
    if (stage) console.info('[boot]', stage, took());
    stage = info.stage;
    stageT = performance.now();
    if (stage === 'download') boot.ok('Started Asset Download Service (wget).');
  }
  if (stage === 'download') boot.progress('sysadmin-assets', n.loaded, n.total);
  else if (stage === 'shapes') boot.job('shapes', `A start job is running for Vector Graphics (${done} of ${total} shapes)`);
  else if (stage === 'video') boot.job('video', `A start job is running for Video Frames (${done} of ${total})`);
}

async function login() {
  boot.ok('Reached target Multi-User System.');
  boot.text(' ');
  boot.text('ОАО "Мосглавсветстройрыбэнерго" GNU/Linux tty1', 'white');
  boot.text(' ');
  await boot.drained();
  const last = loader.querySelector('.log').lastElementChild;
  const prompt = document.createElement('div');
  prompt.innerHTML = 'mosglav-srv01 login: <span class="typed"></span><span class="cursor"></span>';
  last.after(prompt);
  // Browsers keep audio off until the user clicks or presses a key, and sounds the game plays
  // before that are lost. So the game starts only after such a gesture: a key or a click "logs in".
  // (test drivers run with autoplay allowed and do not wait here)
  if (!navigator.webdriver && !(player.sound && player.sound.unlocked)) {
    const hint = document.createElement('div');
    hint.className = 'hint';
    hint.textContent = '(нажмите любую клавишу или кликните, чтобы войти)';
    prompt.after(hint);
    await new Promise((resolve) => {
      const go = (e) => {
        if (e.type === 'keydown' && (e.metaKey || e.ctrlKey || e.altKey)) return;
        window.removeEventListener('keydown', go, true);
        window.removeEventListener('pointerdown', go, true);
        resolve();
      };
      window.addEventListener('keydown', go, true);
      window.addEventListener('pointerdown', go, true);
    });
    hint.remove();
  }
  const typed = prompt.querySelector('.typed');
  for (const ch of 'admin') {
    typed.textContent += ch;
    await new Promise((r) => setTimeout(r, 60));
  }
  await new Promise((r) => setTimeout(r, 250));
  boot.stop();
}

const query = new URLSearchParams(location.search);
(query.has('nocache') ? clearCache() : Promise.resolve()).then(() => player.load(progress)).then(async () => {
  await login();
  loader.style.display = 'none';
  const jump = debugStart(location.search);
  const save = jump ? null : loadSave();
  const from = jump || (save ? await askContinue(save) : null);
  player.start();
  document.body.classList.add('playing');
  if (from) continueFrom(player, from);
  canvas.focus();
}).catch((e) => {
  console.error(e);
  boot.progress('', null);
  for (const id of ['shapes', 'video']) if (boot.jobs.has(id)) boot.done(id, 'Failed to start ' + (id === 'shapes' ? 'Vector Graphics Renderer.' : 'Video Frame Decoder.'), true);
  if (stage === 'download' || !stage) boot.fail('Failed to start Asset Download Service.');
  boot.$push([['panic', 'Kernel panic - not syncing: ' + e.message]]);
});
globalThis.__player = player;
