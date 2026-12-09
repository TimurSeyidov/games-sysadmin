// Debug start: jump straight to a task or a story frame with a URL parameter.
//
//   ?task=4      beginning of task 4 (the phone call that gives it), 1..7
//   ?day=3       first story frame of a day (1: tasks 1-4, 2: tasks 5-7, 3: the morning after)
//   ?frame=41    a story frame of the root timeline (30..55)
//   ?task=list   prints the available checkpoints in the console
//   ?nocache     drops the cached asset files first (they are downloaded again)
//
// Checkpoints are save snapshots recorded during a full playthrough (src/game/checkpoints.json,
// one per story frame); they are restored exactly like a "continue" from a save.
import checkpoints from './checkpoints.json';
import { describeSave } from './save.js';

export function debugStart(search) {
  const q = new URLSearchParams(search);
  const task = q.get('task'), day = q.get('day'), frame = q.get('frame');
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
