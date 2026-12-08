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

  // Tab on an empty line lists the commands: add cat to the count and to the list
  const Con = classes.Console;
  const origReq = Con.prototype.createRequest;
  Con.prototype.createRequest = function (req) {
    if (typeof req === 'string') req = req.replace(/Display all (\d+) possibilities/, (_, n) => `Display all ${+n + 1} possibilities`);
    return origReq.call(this, req);
  };
  const origAns = Con.prototype.setSystemAnswer;
  Con.prototype.setSystemAnswer = function (str) {
    if (typeof str === 'string' && str.startsWith('ssh            man')) {
      const names = str.split(/\s+/).filter(Boolean);
      names.push('cat');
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

export function installFixes(classes, player) {
  installCommands(classes);
  if (player && player.movie) muteJournalOpening(player.movie);
}
