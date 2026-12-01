const { chromium } = require('playwright');
const S = __dirname; const W = +process.argv[2] || 360, H = +process.argv[3] || 760;
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: W, height: H }, locale: 'ko-KR', storageState: S + '/state.json', hasTouch: W < 700, isMobile: W < 700 });
  const p = await ctx.newPage();
  p.on('pageerror', e => console.log('pageerror:', e.message.slice(0, 200)));
  const shot = async (n) => { await p.waitForTimeout(800); await p.screenshot({ path: `${S}/shots/f2-${W}-${n}.png` }); console.log(n, await p.evaluate(() => document.documentElement.scrollWidth + '/' + innerWidth + ' dialogs=' + document.querySelectorAll('.dialog,[role=dialog]').length)); };
  await p.goto('http://localhost:8787/');
  await p.waitForSelector('.composer textarea'); await p.waitForTimeout(1500);
  // palette enter
  await p.keyboard.press('Control+k'); await p.keyboard.type('상태 보드'); await p.waitForTimeout(600); await p.keyboard.press('Enter'); await shot('board-enter');
  if (!(await p.locator('text=승인 대기').count())) { console.log('ENTER did not open board'); await p.keyboard.press('Escape'); await p.keyboard.press('Control+k'); await p.keyboard.type('상태 보드'); await p.waitForTimeout(600); await p.locator('.palette >> text=상태 보드').first().click(); await shot('board-click'); }
  console.log((await p.locator('.dialog,[role=dialog]').last().innerText().catch(() => 'no dialog')).replace(/\n+/g, ' | ').slice(0, 600));
  await p.keyboard.press('Escape'); await p.waitForTimeout(400);
  // thread more menu
  if (W > 700) { await p.locator('.list-thread').first().hover(); const more = p.locator('aside button[aria-label*="더"], .list-thread ~ button, .thread-actions button').first(); }
  await b.close();
})().catch(e => { console.error(e); process.exit(1); });
