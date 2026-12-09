// The sound panel (_root.so) kept between visits: the volume slider position and the sound
// on/off checkbox are saved to localStorage and put back when the game starts.
//
// In the original the slider (so.alpha_mow.alphas.slider) drives the volume from its _x every
// frame (volume = _x * 3), and the checkbox (so.sol: frame 1 = on, frame 2 = off) sets
// _global.sndcheck. _global.xvol_g is the position a newly loaded slider takes; the original never
// updates it after a drag, so the slider also jumped back on every scene change. It is kept in
// step with the slider here.

const KEY = 'sysadmin-js.sound.v1';

function load() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY));
    return s && typeof s === 'object' ? s : null;
  } catch {
    return null;
  }
}

function store(s) {
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* private mode etc. */ }
}

export function installSoundPref(player) {
  let saved = load();
  let restored = false;
  let last = saved ? JSON.stringify(saved) : '';
  const prev = player.hooks.afterTick;
  player.hooks.afterTick = (p) => {
    if (prev) prev(p);
    const g = p.avm.global;
    const so = p.root.so;
    const slider = so && so.alpha_mow && so.alpha_mow.alphas && so.alpha_mow.alphas.slider;
    if (!slider || g.ist !== true) {
      // before the panel exists (title and intro screens) nothing controls the volume yet:
      // use the saved one, as the slider would (volume = _x * 3 %, 0 when switched off)
      if (saved && !restored) {
        const v = saved.on === false ? 0 : typeof saved.x === 'number' ? (saved.x * 3) / 100 : 1;
        if (p.sound && p.sound.globalVolume !== v) { p.sound.globalVolume = v; p.sound.refreshVolumes(); }
      }
      return; // the slider sets up its bounds on its first load
    }
    const sol = so.sol;
    if (!restored) {
      restored = true;
      if (saved) {
        if (typeof saved.x === 'number' && isFinite(saved.x)) {
          const x = Math.max(+g.left_g || 0, Math.min(+g.right_g || saved.x, saved.x));
          slider._x = x;
          g.xvol_g = x;
        }
        if (typeof saved.on === 'boolean') {
          g.sndcheck = saved.on;
          if (sol) sol.gotoAndStop(saved.on ? 1 : 2);
        }
      }
    }
    const x = Math.round(slider._x * 100) / 100;
    if (!isFinite(x)) return;
    // until frame 26 creates the global Sound (_root.mys7) the slider moves nothing: do it here
    if (!p.root.mys7 && p.sound) {
      const v = g.sndcheck === false ? 0 : (x * 3) / 100;
      if (p.sound.globalVolume !== v) { p.sound.globalVolume = v; p.sound.refreshVolumes(); }
    }
    g.xvol_g = x; // a slider loaded in the next scene starts here
    const now = { x, on: g.sndcheck !== false };
    const json = JSON.stringify(now);
    if (json !== last) {
      last = json;
      saved = now;
      store(now);
    }
  };
}
