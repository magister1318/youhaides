const { chromium } = require('playwright');
const S = __dirname; const W = +process.argv[2] || 360, H = +process.argv[3] || 760;
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: W, height: H }, locale: 'ko-KR', storageState: S + '/state.json', hasTouch: W < 700, isMobile: W < 700 });
  const p = await ctx.newPage();
  p.on('pageerror', e => console.log('pageerror:', e.message.slice(0, 200)));
  const shot = async (n) => { await p.waitForTimeout(700); await p.screenshot({ path: `${S}/shots/f1-${W}-${n}.png` }); const o = await p.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: innerWidth, small: [...document.querySelectorAll('.dialog button, .board button, .queued button, .status-board button')].filter(e => { const r = e.getBoundingClientRect(); return r.width && (r.width < 36 || r.height < 36); }).map(e => (e.textContent || e.getAttribute('aria-label') || '?').slice(0, 12) + ' ' + Math.round(e.getBoundingClientRect().width) + 'x' + Math.round(e.getBoundingClientRect().height)).slice(0, 8) })); console.log(n, JSON.stringify(o)); };
  await p.goto('http://localhost:8787/');
  await p.waitForSelector('.composer textarea');
  await p.waitForTimeout(1500);
  // slash prompts
  await p.locator('.composer textarea').first().fill('/'); await shot('slash');
  await p.keyboard.press('Escape'); await p.locator('.composer textarea').first().fill('');
  // palette -> board
  await p.keyboard.press('Control+k'); await p.keyboard.type('상태'); await p.waitForTimeout(600); await shot('palette-board'); await p.keyboard.press('Enter'); await shot('board');
  console.log('board text:', (await p.locator('body').innerText()).replace(/\n+/g, ' | ').slice(0, 500));
  await b.close();
})().catch(e => { console.error(e); process.exit(1); });
