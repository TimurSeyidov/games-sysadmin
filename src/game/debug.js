// Debug mode and debug starts, by URL parameters.
//
//   ?debug       debug mode: a link to the current stage at the bottom left (main.js). Needed by
//                every jump below too (?debug&task=4); without it they are ignored. A debug
//                jump never writes or deletes the player's save (save.js stopSaving).
//
//   ?task=4      beginning of task 4 (the phone call that gives it), 1..7
//   ?day=3       first story frame of a day (1: tasks 1-4, 2: tasks 5-7, 3: the morning after)
//   ?frame=41    a story frame of the root timeline (30..55)
//   ?ending      the final screen (root frame 58), from the last checkpoint of day 3
//   ?blackout=1  the lights-out scene of day 1's evening: servers on fire, the HP "angel"
//   ?blackout=2  the lights-out scene of day 3: old servers swapped for HP blades
//   ?lights      day 3, just before the lights go off: the network schema asks for the workers'
//                addresses (schema frame 11); then the second cable game, the secretary's
//                address, and the lights go off
//   ?task=list   prints the available checkpoints in the console
//   ?nocache     drops the cached asset files first (they are downloaded again); works
//                without ?debug too (main.js)
//
// Checkpoints are save snapshots recorded during a full playthrough (src/game/checkpoints.json,
// one per story frame); they are restored exactly like a "continue" from a save.
import checkpoints from './checkpoints.json';
import { describeSave } from './save.js';

// debug mode: the URL carries ?debug (alone or with a value, e.g. ?debug&task=3)
export function isDebug(search = location.search) {
  return new URLSearchParams(search).has('debug');
}

// -> a checkpoint to start from, or null. Works only in debug mode.
export function debugStart(search) {
  const q = new URLSearchParams(search);
  if (!q.has('debug')) return null;
  const task = q.get('task'), day = q.get('day'), frame = q.get('frame');
  const byFrame = (f) => checkpoints.find((c) => c.frame === f);
  // the network schema of day 3 (root frame 50); _global.schFinn in the game's own scripts
  const finalSchema = (player) => player.root.$raw.$children.find((c) => c.$id === 2513);
  if (q.has('ending')) {
    // the game's own way there (script of sprite 1320, frame 176): hide the final network
    // schema, then go to frame 58. Played straight away, the schema's dialogue (the turkmen) is
    // still going: stop everything in it, which a real playthrough has finished by then.
    const from = byFrame(50);
    console.info('debug start: ending, from', from.frame);
    return { ...from, then: (player) => {
      const sch = finalSchema(player);
      if (sch) {
        const stopAll = (o) => {
          if (o.$self && typeof o.$self.stop === 'function') o.$self.stop();
          player.sound.stopStream(o);
          for (const c of o.$children || []) stopAll(c);
        };
        stopAll(sch);
        sch.$visible = false;
      }
      player.root.gotoAndStop(58);
    } };
  }
  if (q.has('lights')) {
    // from the day 3 checkpoint (root frame 50, schema frame 10), done what the game does once
    // the first cable game is over (_global.zzz8, script of sprite 1139) and the designers have
    // finished talking (their clip's "off" label)
    const from = byFrame(50);
    console.info('debug start: lights, from', from.frame);
    return { ...from, then: (player) => {
      let tries = 0;
      const go = () => {
        const g = player.avm.global;
        const s10 = g.schFinn && g.schFinn.schema10;
        if (!s10 || !s10.turkmeny) { if (++tries < 50) setTimeout(go, 100); return; }
        g.zzz8 = true;
        s10.turkmeny.gotoAndPlay('off');
        s10.gotoAndStop(11);
      };
      setTimeout(go, 300);
    } };
  }
  const blackout = q.get('blackout');
  if (blackout === '1' || blackout === '2') {
    // the schema clip opened on the frame that holds the scene, as the game does it
    // (sprite 1322 frame 6 on day 1's evening, sprite 2512 frame 14 on day 3)
    const from = byFrame(blackout === '1' ? 46 : 50);
    console.info('debug start: blackout', blackout, 'from', from.frame);
    return { ...from, then: (player) => {
      if (blackout === '1') {
        // frame 46 is the boss's call ("Что случилось, коллега?"); when it ends the game opens
        // the scene by itself. Run through its lines at once (NextPhrase, as a click would).
        const find = (o) => {
          for (const c of o.$children || []) {
            if (typeof c.NextPhrase === 'function') return c;
            const r = find(c);
            if (r) return r;
          }
          return null;
        };
        setTimeout(() => {
          for (let i = 0; i < 30; i++) {
            const d = find(player.root.$raw);
            if (!d) break;
            d.NextPhrase();
            player.drainActions();
          }
        }, 800);
        return;
      }
      const holder = finalSchema(player) && finalSchema(player).$self;
      if (!holder) return;
      holder._visible = true;
      holder.gotoAndStop(14);
      player.drainActions();
      holder.schema10.gotoAndStop(14);
    } };
  }
  if (task === null && day === null && frame === null) return null;
  const list = checkpoints.map((c) => ({ c, d: describeSave(c) }));
  if (task === 'list' || day === 'list' || frame === 'list') {
    console.table(list.map(({ c, d }) => ({ frame: c.frame, etap: c.driver.etap, info: d })));
    return null;
  }
  let hit;
  if (frame !== null) hit = list.find(({ c }) => c.frame === +frame);
  else if (task !== null) hit = list.find(({ d }) => d.endsWith('задание ' + +task));
  else hit = list.find(({ d }) => d.startsWith('день ' + +day + ','));
  if (!hit) {
    console.warn('debug start: no checkpoint for', search, '— use ?task=list');
    return null;
  }
  console.info('debug start:', hit.c.frame, hit.d);
  return hit.c;
}
