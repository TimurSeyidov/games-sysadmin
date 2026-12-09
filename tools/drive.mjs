// Long-lived headless browser for interactive testing.
//   node tools/drive.mjs <shotdir> [port]
// POST /steps  body: JSON array of steps (same format as tools/shot.mjs), returns new console lines.
// Steps: {wait}|{click:[x,y]}|{move:[x,y],steps?}|{down:[x,y]}|{up:true}|{key}|{type}|{eval}|{evalFile}|{shot}|{reload:true}
import puppeteer from 'puppeteer-core';
import http from 'http';
import fs from 'fs';

const out = process.argv[2] || '/tmp/shots';
const port = +(process.argv[3] || 5199);
fs.mkdirSync(out, { recursive: true });
const browser = await puppeteer.launch({
  executablePath: process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: 'new',
  args: ['--autoplay-policy=no-user-gesture-required'],
});
const page = await browser.newPage();
await page.setViewport({ width: 800, height: 600, deviceScaleFactor: 1 });
let logs = [];
page.on('console', (m) => { if (m.type() !== 'debug') logs.push(`[${m.type()}] ${m.text()}`); });
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
const URL = process.env.URL || 'http://localhost:5178/';
async function open() {
  await page.goto(URL, { waitUntil: 'load' });
  await page.waitForFunction(() => (globalThis.__player && globalThis.__player.running) || document.getElementById('menu').style.display === 'flex', { timeout: 180000 });
}
await open();
const canvasPos = async (x, y) => {
  const r = await page.evaluate(() => { const b = document.getElementById('stage').getBoundingClientRect(); return { l: b.left, t: b.top, w: b.width, h: b.height }; });
  return [r.l + (x / 800) * r.w, r.t + (y / 600) * r.h];
};
async function run(steps) {
  for (const s of steps) {
    if (s.reload) await open();
    if (s.menu) {
      if (await page.evaluate(() => document.getElementById('menu').style.display === 'flex')) await page.click('#menu .' + s.menu);
      await page.waitForFunction(() => globalThis.__player && globalThis.__player.running, { timeout: 60000 });
    }
    if (s.wait) await new Promise((r) => setTimeout(r, s.wait));
    if (s.move) { const [x, y] = await canvasPos(...s.move); await page.mouse.move(x, y, { steps: s.steps || 1 }); }
    if (s.down) { const [x, y] = await canvasPos(...s.down); await page.mouse.move(x, y); await page.mouse.down(); }
    if (s.up) await page.mouse.up();
    if (s.click) {
      const [x, y] = await canvasPos(...s.click);
      await page.mouse.move(x, y); await new Promise((r) => setTimeout(r, 60));
      await page.mouse.click(x, y);
    }
    if (s.key) await page.keyboard.press(s.key);
    if (s.drag) {
      const [a, b] = s.drag;
      const [x1, y1] = await canvasPos(...a); const [x2, y2] = await canvasPos(...b);
      await page.mouse.move(x1, y1); await new Promise((r) => setTimeout(r, 100));
      await page.mouse.down(); await new Promise((r) => setTimeout(r, 120));
      for (let i = 1; i <= 12; i++) { await page.mouse.move(x1 + (x2 - x1) * i / 12, y1 + (y2 - y1) * i / 12); await new Promise((r) => setTimeout(r, 40)); }
      await new Promise((r) => setTimeout(r, 150));
      await page.mouse.up(); await new Promise((r) => setTimeout(r, 300));
    }
    if (s.clickOrder) {
      const pos = await page.evaluate(fs.readFileSync(s.clickOrder.file, 'utf8'));
      for (const k of s.clickOrder.order) {
        const [x, y] = await canvasPos(...pos[k]);
        await page.mouse.move(x, y); await new Promise((r) => setTimeout(r, 120));
        await page.mouse.click(x, y); await new Promise((r) => setTimeout(r, 250));
      }
    }
    if (s.type) await page.keyboard.type(s.type, { delay: 25 });
    if (s.evalFile) { const r = await page.evaluate(fs.readFileSync(s.evalFile, 'utf8')); logs.push('[eval] ' + JSON.stringify(r)); }
    if (s.eval) { const r = await page.evaluate(s.eval); logs.push('[eval] ' + JSON.stringify(r)); }
    if (s.shot) await page.screenshot({ path: `${out}/${s.shot}.png` });
  }
}
http.createServer(async (req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', async () => {
    try {
      if (req.url === '/quit') { res.end('bye'); await browser.close(); process.exit(0); }
      await run(JSON.parse(body || '[]'));
      const l = logs; logs = [];
      res.end(l.filter((x) => !/favicon|status of 404/.test(x)).join('\n') + '\n');
    } catch (e) { res.end('DRIVER ERROR ' + e.message + '\n'); }
  });
}).listen(port, () => console.log('driver on', port));
