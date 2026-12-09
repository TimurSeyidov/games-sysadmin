// Game layer: the original AS2 classes (ported) + small additions on top of the original game.
import classesSrc from '../generated/classes.js';
import { installSave, restoreSave } from './save.js';
import { installFixes } from './fixes.js';
export { loadSave, clearSave, describeSave, stopSaving } from './save.js';

// Close buttons of the overlay windows, so that Esc can close them like a click would.
//   ii             - journal (notebook): open = stopped on frame 30, button 1698 does play()
//   stick          - password sticker:   open = stopped on frame 12, a click does play()
//   schema_perehod - network schema:     open = stopped on frame 14, close = clip 700 on(release)
function findVisible(o, pred) {
  for (let i = (o.$children || []).length - 1; i >= 0; i--) {
    const c = o.$children[i];
    if (c.$visible === false) continue;
    if (pred(c)) return c;
    if (c.$children) { const r = findVisible(c, pred); if (r) return r; }
  }
  return null;
}

function openWindows(root) {
  const out = [];
  const ii = root.ii;
  if (ii && ii._visible && ii._currentframe === 30) out.push({ clip: ii, close: () => ii.play() });
  const st = root.stick;
  if (st && st._visible && st._currentframe === 12) out.push({ clip: st, close: () => st.play() });
  const sp = root.schema_perehod;
  if (sp && sp._visible && sp._currentframe === 14 && sp.schema10 && sp.schema10._visible) {
    const btn = findVisible(sp.schema10.$raw, (c) => c.$id === 700 && c.$clipActions && c.$clipActions.release);
    if (btn) out.push({ clip: sp, close: (player) => player.dispatchClipEvent(btn, 'release', true) });
  }
  return out;
}

function installEscape(player) {
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !player.root) return;
    const wins = openWindows(player.root.$self);
    if (!wins.length) return;
    // close the topmost one
    wins.sort((a, b) => b.clip.getDepth() - a.clip.getDepth());
    wins[0].close(player);
    player.drainActions();
    e.preventDefault();
  });
}

export function installGame(player) {
  const avm = player.avm;
  const scope = avm.scopeFor({});
  let classes;
  try {
    classes = new Function('__s', 'with(__s){\n' + classesSrc + '\n}')(scope);
  } catch (e) {
    console.error('failed to init game classes', e);
    return;
  }
  Object.assign(avm.builtins, classes);
  installFixes(classes, player);
  installEscape(player);
  installSave(player, classes);
  globalThis.__game = { player, classes, avm };
}

// call after player.start()
export function continueFrom(player, save) {
  const g = globalThis.__game;
  if (!g || !save) return;
  restoreSave(player, g.classes, save);
  if (typeof save.then === 'function') save.then(player); // debug starts: a step after the restore
}
