const { chromium } = require('playwright');
const S = __dirname;
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 }, locale: 'ko-KR', storageState: S + '/state.json' });
  const p = await ctx.newPage();
  p.on('pageerror', e => console.log('pageerror:', e.message.slice(0, 200)));
  p.on('websocket', ws => { ws.on('framesent', f => { const s = String(f.payload); if (/history|older|page/i.test(s.slice(0, 200))) console.log('sent', s.slice(0, 160)); }); ws.on('framereceived', f => { const s = String(f.payload); if (/"type":"(history|older|page|messages)/i.test(s.slice(0, 80))) console.log('recv', s.length, s.slice(0, 120)); }); });
  await p.goto('http://localhost:8787/');
  await p.waitForSelector('.composer textarea');
  await p.waitForTimeout(2500);
  const info = () => p.evaluate(() => { const c = document.querySelector('main.center'); const q = c.textContent.match(/기록 점검 \d+번 질문/g) || []; const sc = [...c.querySelectorAll('*')].filter(e => e.scrollHeight > e.clientHeight + 50 && /auto|scroll/.test(getComputedStyle(e).overflowY)).map(e => `${e.className}:${e.scrollTop}/${e.scrollHeight}`); return { q: q.length, first: q[0], last: q[q.length - 1], sc }; });
  console.log(JSON.stringify(await info()));
  for (let r = 0; r < 4; r++) {
    await p.evaluate(() => { const c = document.querySelector('main.center'); for (const e of c.querySelectorAll('*')) if (e.scrollHeight > e.clientHeight + 50 && /auto|scroll/.test(getComputedStyle(e).overflowY)) e.scrollTop = 0; });
    await p.waitForTimeout(1500);
    console.log(JSON.stringify(await info()));
  }
  await b.close();
})().catch(e => { console.error(e); process.exit(1); });
