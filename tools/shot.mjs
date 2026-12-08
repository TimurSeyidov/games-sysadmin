// Headless test driver: node tools/shot.mjs <outdir> [steps.json]
// steps: [{wait:ms}|{click:[x,y]}|{key:"Enter"}|{type:"text"}|{shot:"name"}|{eval:"js"}|{goto:frame}]
import puppeteer from 'puppeteer-core';
import fs from 'fs';

const out = process.argv[2] || '/tmp/shots';
const steps = process.argv[3] ? JSON.parse(fs.readFileSync(process.argv[3], 'utf8')) : [{ wait: 4000 }, { shot: 'start' }];
fs.mkdirSync(out, { recursive: true });
const browser = await puppeteer.launch({
  executablePath: process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: 'new',
  args: ['--autoplay-policy=no-user-gesture-required', '--window-size=820,640'],
});
const page = await browser.newPage();
await page.setViewport({ width: 800, height: 600, deviceScaleFactor: 1 });
const logs = [];
page.on('console', (m) => logs.push(`[${m.type()}] ${m.text()}`));
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
page.on('requestfailed', (r) => logs.push('[error] reqfail ' + r.url()));
page.on('response', (r) => { if (r.status() >= 400) logs.push('[error] ' + r.status() + ' ' + r.url()); });
await page.goto(process.env.URL || 'http://localhost:5178/', { waitUntil: 'load' });
await page.waitForFunction(() => globalThis.__player && globalThis.__player.running, { timeout: 120000 });
const canvasPos = async (x, y) => {
  const r = await page.evaluate(() => { const b = document.getElementById('stage').getBoundingClientRect(); return { l: b.left, t: b.top, w: b.width, h: b.height }; });
  return [r.l + (x / 800) * r.w, r.t + (y / 600) * r.h];
};
for (const s of steps) {
  if (s.wait) await new Promise((r) => setTimeout(r, s.wait));
  if (s.click) { const [x, y] = await canvasPos(...s.click); await page.mouse.click(x, y); }
  if (s.move) { const [x, y] = await canvasPos(...s.move); await page.mouse.move(x, y); }
  if (s.key) await page.keyboard.press(s.key);
  if (s.clickOrder) {
    const pos = await page.evaluate(fs.readFileSync(s.clickOrder.file, 'utf8'));
    logs.push('[eval] positions ' + JSON.stringify(pos));
    for (const k of s.clickOrder.order) {
      if (!pos[k]) { logs.push('[error] no position for ' + k); continue; }
      const [x, y] = await canvasPos(...pos[k]);
      await page.mouse.move(x, y);
      await new Promise((r) => setTimeout(r, 120));
      await page.mouse.click(x, y);
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  if (s.type) await page.keyboard.type(s.type, { delay: 30 });
  if (s.evalFile) { const r = await page.evaluate(fs.readFileSync(s.evalFile, "utf8")); logs.push("[eval] " + JSON.stringify(r)); }
  if (s.eval) { const r = await page.evaluate(s.eval); if (r !== undefined) logs.push('[eval] ' + JSON.stringify(r)); }
  if (s.shot) await page.screenshot({ path: `${out}/${s.shot}.png` });
}
fs.writeFileSync(`${out}/console.log`, logs.join('\n'));
const errs = logs.filter((l) => /error|warn/i.test(l));
console.log('console lines:', logs.length, 'errors/warnings:', errs.length);
console.log(errs.slice(0, 40).join('\n'));
await browser.close();
