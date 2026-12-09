// Loading screen styled as a Linux boot log: dmesg lines with timestamps, systemd-style
// [  OK  ] statuses and a wget-like progress line. The lines report what really happens
// (every downloaded file, decoding of the shapes and video frames).

const SPIN = ['*     ', '**    ', '***   ', ' ***  ', '  *** ', '   ***', '    **', '     *'];

export class BootLog {
  constructor(root) {
    this.root = root;
    this.log = root.querySelector('.log');
    this.bar = root.querySelector('.wget');
    this.t0 = performance.now();
    this.queue = [];
    this.waiters = [];
    this.jobs = new Map();
    this.spin = 0;
    this.lastSpin = 0;
    this.$tick = this.$tick.bind(this);
    requestAnimationFrame(this.$tick);
  }

  stamp() {
    return '[' + ((performance.now() - this.t0) / 1000).toFixed(6).padStart(12) + '] ';
  }

  // parts: strings or [className, text]
  $push(parts) { this.queue.push(parts); }
  kernel(text) { this.$push([['dim', this.stamp()], text]); }
  ok(text) { this.$push(['[', ['ok', '  OK  '], '] ', text]); }
  fail(text) { this.$push(['[', ['fail', 'FAILED'], '] ', text]); }
  text(text, cls) { this.$push([cls ? [cls, text] : text]); }

  // a systemd "A start job is running" line, updated in place until done(id)
  job(id, text) {
    let j = this.jobs.get(id);
    if (!j) {
      j = { el: this.$line([]), text };
      this.jobs.set(id, j);
    }
    j.text = text;
    this.$renderJob(j);
  }
  done(id, text, failed) {
    const j = this.jobs.get(id);
    if (j) { j.el.remove(); this.jobs.delete(id); }
    if (failed) this.fail(text); else this.ok(text);
  }
  $renderJob(j) {
    this.$fill(j.el, ['[', ['busy', SPIN[this.spin]], '] ', j.text]);
  }

  // wget-like progress: name  45%[=====>      ]  5.10M  4.20MB/s  eta 1s
  progress(name, loaded, total) {
    if (!this.bar) return;
    if (loaded === null) { this.bar.textContent = ''; return; }
    const now = performance.now();
    if (!this.dlStart) { this.dlStart = now; this.dlFrom = loaded; }
    const p = total ? Math.min(1, loaded / total) : 0;
    const W = 30;
    const fill = Math.round(p * W);
    const arrow = fill >= W ? '='.repeat(W) : '='.repeat(Math.max(0, fill - 1)) + (fill ? '>' : '') + ' '.repeat(W - fill);
    const secs = Math.max(0.001, (now - this.dlStart) / 1000);
    const rate = (loaded - this.dlFrom) / secs;
    const eta = rate > 0 && total > loaded ? Math.ceil((total - loaded) / rate) + 's' : '0s';
    this.bar.textContent = `${name.padEnd(16)} ${String(Math.round(p * 100)).padStart(3)}%[${arrow}] ${size(loaded).padStart(7)}  ${size(rate)}/s  eta ${eta}`;
  }

  // resolves once every queued line is on screen
  drained() {
    return this.queue.length ? new Promise((r) => this.waiters.push(r)) : Promise.resolve();
  }

  $line(parts) {
    const el = document.createElement('div');
    this.$fill(el, parts);
    // running jobs stay at the bottom, like systemd's status lines
    const firstJob = this.jobs.size ? [...this.jobs.values()][0].el : null;
    this.log.insertBefore(el, firstJob && firstJob.parentNode === this.log ? firstJob : null);
    while (this.log.childElementCount > 300) this.log.firstElementChild.remove();
    return el;
  }
  $fill(el, parts) {
    el.textContent = '';
    for (const p of parts) {
      if (typeof p === 'string') el.append(p);
      else {
        const s = document.createElement('span');
        s.className = p[0];
        s.textContent = p[1];
        el.append(s);
      }
    }
  }
  $tick(t) {
    // print several lines per frame when many are waiting, so the log never holds the game back
    const n = Math.max(1, Math.ceil(this.queue.length / 6));
    for (let i = 0; i < n && this.queue.length; i++) this.$line(this.queue.shift());
    if (!this.queue.length && this.waiters.length) this.waiters.splice(0).forEach((r) => r());
    if (t - this.lastSpin > 90) {
      this.lastSpin = t;
      this.spin = (this.spin + 1) % SPIN.length;
      for (const j of this.jobs.values()) this.$renderJob(j);
    }
    if (!this.stopped) requestAnimationFrame(this.$tick);
  }
  stop() { this.stopped = true; }
}

// wget-style sizes: 512, 23K, 1.61M
export function size(n) {
  if (n < 1024) return Math.round(n) + '';
  if (n < 1024 * 1024) return Math.round(n / 1024) + 'K';
  return (n / 1048576).toFixed(2) + 'M';
}

// the fake-but-plausible part of the boot, with real values where the browser has them
export function kernelBanner(log) {
  const cpus = navigator.hardwareConcurrency || 2;
  const mem = (navigator.deviceMemory || 2) * 1024 * 1024;
  const conn = navigator.connection && navigator.connection.downlink;
  log.kernel('Linux version 2.6.24-23-server (buildd@mosglav) (gcc version 4.2.4) #1 SMP Wed Apr 15 2009');
  log.kernel('Command line: root=/dev/sda1 ro quiet game=sysadmin');
  log.kernel('BIOS-provided physical RAM map:');
  log.kernel(' BIOS-e820: 0000000000000000 - 000000000009fc00 (usable)');
  log.kernel(`Memory: ${mem}k/${mem}k available`);
  log.kernel('CPU0: Intel(R) Xeon(R) CPU E5440 @ 2.83GHz stepping 0a');
  log.kernel(`Brought up ${cpus} CPU${cpus > 1 ? 's' : ''}`);
  log.kernel(`Console: colour VGA+ ${window.innerWidth}x${window.innerHeight}`);
  log.kernel('NET: Registered protocol family 2');
  log.kernel(`eth0: link up, ${conn ? Math.round(conn * 1000) / 1000 + ' Mbps' : '100 Mbps'}, full-duplex`);
  log.kernel('EXT3-fs: mounted filesystem with ordered data mode.');
  log.ok('Started udev Kernel Device Manager.');
  log.ok('Reached target Network.');
  log.ok(`Mounted /assets (${location.host || 'localhost'}).`);
}
