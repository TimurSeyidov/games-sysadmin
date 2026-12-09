import { installEnding } from './ending.js';
import { installSoundPref } from './sound-pref.js';
import { installSchemaIps } from './schema-ips.js';
// Additions and small fixes on top of the original console logic.
import { readFile, resolve } from './fs.js';

const MAN_CAT = [
  'NAME',
  'cat - concatenate files and print on the standard output',
  '',
  'SYNOPSIS',
  'cat FILE...',
  '',
  'DESCRIPTION',
  'Concatenate FILE(s) to standard output. A FILE is given either with a full path (/home/admin/pass.txt) or relative to the home directory (pass.txt, ./pass.txt, ~/pass.txt).',
  '',
  'EXAMPLES',
  'cat pass.txt',
  '       Output the contents of pass.txt.',
  '',
  'cat /etc/hosts /etc/hostname',
  '       Output the contents of both files, one after the other.',
].join('\r');

const MAN_CLEAR = [
  'NAME',
  'clear - clear the terminal screen',
  '',
  'SYNOPSIS',
  'clear',
  '',
  'DESCRIPTION',
  'clear clears your screen if this is possible. Ctrl+C and Ctrl+L do the same here.',
].join('\r');

const out = (s) => String(s).replace(/\n/g, '\r');

// one argument string may be a file name with spaces, or several files
function filesOf(server, args) {
  const joined = args.join(' ');
  if (args.length > 1 && !readFile(server, joined).error) return [joined];
  return args;
}

function cat(cons, server, args) {
  if (!args.length) {
    cons.setSystemAnswer("Try `man cat' for more information.");
    return;
  }
  const lines = [];
  for (const f of filesOf(server, args)) {
    const r = readFile(server, f);
    lines.push(r.error ? 'cat: ' + f + ': ' + r.error : out(r.text));
  }
  cons.setSystemAnswer(lines.join('\r'));
}

// grep PATTERN FILE... on the files of the machine the console is connected to now;
// returns the absolute paths of the files that had a match
function grep(cons, server, args) {
  const [pattern, ...rest] = args;
  if (!rest.length) {
    cons.setSystemAnswer('Usage: grep PATTERN FILE...\rTry `man grep\' for more information.');
    return [];
  }
  const out = [], hit = [];
  for (const f of filesOf(server, rest)) {
    const r = readFile(server, f);
    if (r.error) { out.push('grep: ' + f + ': ' + r.error); continue; }
    for (const line of r.text.split('\n')) {
      if (line.includes(pattern)) { out.push(line); hit.push(resolve(server, f)); }
    }
  }
  if (out.length) cons.setSystemAnswer(out.join('\r'));
  return hit;
}

function installCommands(classes) {
  const CP = classes.commandProcessor;
  const orig = CP.prototype.doCommand;
  CP.prototype.doCommand = function (com) {
    const D = classes.gameDriver, C = classes.Console;
    const name = com && com.name;
    // arguments split on any run of whitespace (the original parser keeps empty ones)
    const args = ((com && com.args) || []).join(' ').split(/[\s\u00a0]+/).filter(Boolean);
    if (import.meta.env && import.meta.env.DEV) console.debug('[cmd]', JSON.stringify(name), JSON.stringify(com && com.args));
    const server = C.levelNowServer;
    if (name === 'cat') {
      cat(this.console, server, args);
      this.console.closeRow();
      return;
    }
    if (name === 'man' && args[0] === 'cat') {
      this.console.setSystemAnswerMan(MAN_CAT);
      return;
    }
    if (name === 'clear') {
      this.console.clearScreen();
      return;
    }
    if (name === 'man' && args[0] === 'clear') {
      this.console.setSystemAnswerMan(MAN_CLEAR);
      return;
    }
    // grep: the original answers only on the own computer during task 4 and prints nothing
    // anywhere else. Here it always searches the files of the current machine; finding
    // kotenok_mur in /home/admin/pass.txt completes task 4 exactly as the original does
    // (gameDriver.endOfLevel(4) once the task has been given, etap four1).
    if (name === 'grep' && args.length >= 1) {
      const hit = grep(this.console, server, args);
      this.console.closeRow();
      if (args[0] === 'kotenok_mur' && hit.includes('/home/admin/pass.txt') && server === 'admin' && D.nowLevel === 4 && D.etap === 'four1') {
        D.endOfLevel(4);
      }
      return;
    }
    return orig.call(this, com);
  };

  // clear: drop every line of the console and start again with a prompt at the top
  const Con = classes.Console;
  Con.prototype.clearScreen = function () {
    const parent = this.parent && this.parent.$raw;
    const sel = this.selection && this.selection.$raw;
    if (parent) for (const c of [...parent.$children]) if (c !== sel) parent.$removeChild(c);
    this.letterArray = [];
    this.nowAns = undefined;
    this.parent._y = 0;
    this.nowY = this.baseY - 15; // closeRow moves down one line before writing the prompt
    this.closeRow();
  };

  // The original scrolls the console after a new prompt only when the text is taller than the
  // screen. After a short man page it bottom-aligns the text and then puts the prompt one line
  // lower, below the visible area, so the next input is typed blind. Keep the prompt in view.
  const origCloseRow = Con.prototype.closeRow;
  Con.prototype.closeRow = function () {
    const r = origCloseRow.apply(this, arguments);
    const bottom = this._bounds.height - 5;
    if (this.parent._y + this.parent._height > bottom) this.parent._y = bottom - this.parent._height;
    return r;
  };

  // Tab on an empty line lists the commands: add cat and clear to the count and to the list
  const origReq = Con.prototype.createRequest;
  Con.prototype.createRequest = function (req) {
    if (typeof req === 'string') req = req.replace(/Display all (\d+) possibilities/, (_, n) => `Display all ${+n + 2} possibilities`);
    return origReq.call(this, req);
  };
  const origAns = Con.prototype.setSystemAnswer;
  Con.prototype.setSystemAnswer = function (str) {
    if (typeof str === 'string' && str.startsWith('ssh            man')) {
      const names = str.split(/\s+/).filter(Boolean);
      names.push('cat', 'clear');
      const rows = [];
      for (let i = 0; i < names.length; i += 3) rows.push(names.slice(i, i + 3).map((n) => n.padEnd(15)).join('').trimEnd());
      str = rows.join('\r');
    }
    return origAns.call(this, str);
  };
}

// The task journal (clip 1720, `_root.ii`) starts sound 1696 on frame 2, when it opens, and
// again on frame 31, when it closes. The sound on opening is removed (on request); closing
// keeps it.
const JOURNAL = '1720';
const JOURNAL_SOUND = 1696;
function muteJournalOpening(movie) {
  const def = movie.chars[JOURNAL];
  const frame = def && def.frames && def.frames[1];
  if (!frame) return;
  def.frames[1] = frame.filter((op) => !(op[0] === 's' && op[1] === JOURNAL_SOUND));
}

// Ctrl+C / Ctrl+L clear the console. The player passes no key with Ctrl to the game (so that
// browser shortcuts keep working), so these are caught here, only while the console takes input.
function installClearKeys(player, classes) {
  window.addEventListener('keydown', (e) => {
    if (!e.ctrlKey || e.metaKey || e.altKey || (e.code !== 'KeyC' && e.code !== 'KeyL')) return;
    const con = player.root && player.root.MainConsole;
    if (!con || typeof con.clearScreen !== 'function' || player.avm.global.consEnabled === false) return;
    e.preventDefault();
    con.clearScreen();
  }, { capture: true });
}

// Dialog lines are typed by setInterval(this, "LetterByLetter", 1), one letter per call. Timers here
// fire every 15 ms at most (see avm.js), about 65 letters a second, which reads slow: three letters
// per tick make it about 200. A click or Space still shows the whole line at once.
const LETTERS_PER_TICK = 3;
function speedUpTyping(player) {
  player.avm.intervalRepeat = (name) => (name === 'LetterByLetter' ? LETTERS_PER_TICK : 1);
}

// The handwritten "Закрыть" under the network schema (clip 700, used by every schema screen) is a
// movie clip with on(release): Flash takes its clicks only on the thin pen strokes, so it is hard
// to hit. Take them anywhere in the label's box.
const CLOSE_LABEL = 700;

// The girls test (root frame 27): the number badges s0..s7 are timeline clips of frame 27 only,
// so the right answer (frame 29, "Да! Ты настоящий сисадмин") wipes them while the girls (attached
// clips) stay, which looks like the order was reset. Detach the badges from the timeline on frame
// 27 so that they stay on frame 29, and remove them with the girls.
const GIRLS_FRAME = 27, GIRLS_OK_FRAME = 29, BADGES = 8, BADGE_DEPTH = 500;
function keepGirlBadges(player) {
  let kept = [];
  let detachedKeys = [];
  const prev = player.hooks.afterTick;
  player.hooks.afterTick = (p) => {
    if (prev) prev(p);
    const root = p.root.$self;
    const f = p.root.$raw.$frame;
    if (f === GIRLS_FRAME) {
      // un-marking splits the answer string m_gas, cuts the girl out and stores the Array back;
      // a second un-mark in a row then calls split on that Array (it has none, in Flash too),
      // so the girl stays in the answer and a right order fails. Keep it a string.
      if (Array.isArray(root.m_gas)) root.m_gas = root.m_gas.join(',');
      for (let i = 0; i < BADGES; i++) {
        const b = root['s' + i];
        // un-marking a girl sets her badge's n to "": the click handler then tests
        // !(nom - 1 > s.n), where Flash 7+ makes "" NaN (false: the girl can be marked again)
        // and JS makes it 0 (true as soon as one girl is marked: she can't). undefined
        // compares like Flash's NaN.
        if (b && b.n === '') b.n = undefined;
        if (b && b.$raw.$timeline) {
          // swapDepths marks the badge's timeline slot as detached, so that the timeline leaves
          // it alone; remember the mark to clear it on removal, or a second try (after
          // "Задание провалено", back on frame 27) would get no badges at all
          const det = p.root.$raw.$detached;
          const had = new Set(det);
          b.swapDepths(BADGE_DEPTH + i);
          for (const k of det) if (!had.has(k)) detachedKeys.push(k);
          kept.push(b);
        }
      }
    } else if (kept.length && (f !== GIRLS_OK_FRAME || (root.perehods && root.perehods._visible))) {
      // gone with the girls: on leaving, or when "Продолжить" (button 635: delChick, then the
      // "День первый" transition in perehods) is pressed on frame 29
      for (const b of kept) if (b.$raw.$parent) b.$raw.$parent.$removeChild(b.$raw);
      for (const k of detachedKeys) p.root.$raw.$detached.delete(k);
      detachedKeys = [];
      kept = [];
    }
  };
}

// Root frame 1 is the original preloader ("100%, обожди немного, друг"): it waits for the SWF to
// download and plays a short animation. Here every file is already loaded behind our own loader,
// so it is only a pause showing 100%: go straight on to the title screen.
function skipPreloader(player) {
  const prev = player.hooks.afterTick;
  let done = false;
  player.hooks.afterTick = (p) => {
    if (prev) prev(p);
    if (done) return;
    done = true;
    if (p.root.$raw.$frame === 1) p.root.$self.gotoAndStop(2);
  };
}

// "New task" notice: the game sets _global.newTask and plays the notebook's clip ko (_global.tsk)
// to its frame 2, a blinking glow with a looping sound (sprite 1349). Only the notebook's
// roll-over animation removes it, and that one is skipped while newTask is set and while the
// console is off (calls), so the glow and the sound go on until the notebook is opened, closed
// and hovered again. Stop them as soon as the task has been seen: once newTask is cleared (a
// click on the notebook) or the journal (_root.ii) is open.
function stopTaskNotice(player) {
  const prev = player.hooks.afterTick;
  player.hooks.afterTick = (p) => {
    if (prev) prev(p);
    const g = p.avm.global;
    const tsk = g.tsk;
    if (!tsk || !tsk.$raw || tsk.$raw.$frame !== 2) return;
    const ii = p.root.ii;
    const journalOpen = ii && ii.$raw && ii.$raw.$frame > 1;
    if (g.newTask !== true || journalOpen) {
      g.newTask = false;
      tsk.gotoAndStop(1);
    }
  };
}

export function installFixes(classes, player) {
  installCommands(classes);
  if (player && player.assets) installEnding(player);
  if (player && player.hooks) installSoundPref(player);
  if (player && player.avm) speedUpTyping(player);
  if (player) installClearKeys(player, classes);
  if (player && player.movie) muteJournalOpening(player.movie);
  if (player && player.hitByBounds) player.hitByBounds.add(CLOSE_LABEL);
  if (player && player.hooks) { keepGirlBadges(player); skipPreloader(player); installSchemaIps(player); stopTaskNotice(player); }
}
