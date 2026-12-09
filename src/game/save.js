// Progress saving in localStorage.
//
// The original game has no save system: its progress lives in the root timeline frame (one frame
// per story step: 30 = first day, 31..55 = following calls, tasks and mini-games), the static
// fields of gameDriver / Console, and a handful of primitive flags in _global and on _root
// (avir, sixcontrol, zzz8, shet, m, s...).
//
// A checkpoint is taken every time the root timeline enters a new story frame, at the end of the
// tick (so that code like gameDriver.endOfLevel, which changes the frame and then the stage, has
// finished). Restoring replays the setup frames 26, 29 and 30 (they define the root functions and
// create the console), puts the saved values back and jumps to the saved frame, which then plays
// exactly like it did when it was entered.

const KEY = 'sysadmin-js.save.v1';
// off for debug starts: jumping around must not overwrite (or, at the ending, delete) the
// player's own save
let writing = true;
export function stopSaving() { writing = false; }
const FIRST = 30; // first office frame
const LAST = 55; // frames after this are the ending

function primitives(obj, skip) {
  const out = {};
  for (const k of Object.keys(obj)) {
    if (k.startsWith('$') || (skip && skip(k))) continue;
    const v = obj[k];
    const t = typeof v;
    if (t === 'string' || t === 'number' || t === 'boolean') out[k] = v;
  }
  return out;
}

export function loadSave() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const s = JSON.parse(raw);
    return s && s.v === 1 && s.frame >= FIRST && s.frame <= LAST ? s : null;
  } catch (e) {
    return null;
  }
}

export function clearSave() {
  try { localStorage.removeItem(KEY); } catch (e) { /* private mode etc. */ }
}

// Human readable description of a checkpoint for the "continue" button
export function describeSave(s) {
  // three days, split by the transition screens (_root.perehods):
  //   day 1: frames 30-34 and 45-46 (tasks 1-4), ends with "Так неожиданно закончился этот
  //          неспокойный день" (day2Start), then day2Begin jumps to frame 35
  //   day 2: frames 35-42 (tasks 5-6 and the start of task 7), ends with "Это была незабываемая ночь Тысячи Фрагов"
  //          (toDay3), then day4Start jumps to frame 43
  //   day 3: frame 43 on, the boss's "доброе утро" call (the rest of task 7 and the ending)
  const f = s.frame;
  const day = f === 45 || f === 46 || f < 35 ? 1 : f <= 42 ? 2 : 3;
  const level = s.driver && s.driver.nowLevel ? s.driver.nowLevel : 1;
  return `день ${day}, задание ${Math.min(level, 7)}`;
}

function snapshot(player, classes) {
  const raw = player.root.$raw;
  return {
    v: 1,
    time: Date.now(),
    frame: raw.$frame,
    driver: { etap: classes.gameDriver.etap, nowLevel: classes.gameDriver.nowLevel },
    consoleLevel: classes.Console.level,
    global: primitives(player.avm.global),
    root: primitives(raw, (k) => raw.$byName && raw.$byName.has(k)),
  };
}

export function installSave(player, classes) {
  let lastFrame = -1;
  let enabled = true;
  const prevHook = player.hooks.afterTick;
  player.hooks.afterTick = (p) => {
    if (prevHook) prevHook(p);
    const f = p.root.$raw.$frame;
    if (f === lastFrame) return;
    lastFrame = f;
    if (!enabled || !writing || f < FIRST) return;
    if (f > LAST) { clearSave(); return; } // the game is finished
    try {
      localStorage.setItem(KEY, JSON.stringify(snapshot(p, classes)));
    } catch (e) {
      console.warn('save failed', e);
      enabled = false;
    }
  };
}

export function restoreSave(player, classes, s) {
  const root = player.root.$self;
  // frame 26 (the intro before the office) shows the volume panel (_root.so), creates the global
  // volume Sound (mys7) that its slider drives and starts the background music
  root.gotoAndStop(26);
  player.drainActions();
  root.gotoAndStop(29);
  player.drainActions();
  root.gotoAndStop(FIRST);
  player.drainActions();
  Object.assign(player.avm.global, s.global || {});
  const raw = player.root.$raw;
  for (const [k, v] of Object.entries(s.root || {})) {
    if (!raw.$byName.has(k)) raw[k] = v;
  }
  if (s.driver) {
    classes.gameDriver.etap = s.driver.etap;
    classes.gameDriver.nowLevel = s.driver.nowLevel;
  }
  if (s.consoleLevel !== undefined) classes.Console.level = s.consoleLevel;
  if (s.frame !== FIRST) {
    root.gotoAndStop(s.frame);
    player.drainActions();
  }
}
