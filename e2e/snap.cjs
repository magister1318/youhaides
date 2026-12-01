const { chromium } = require('playwright');
const S = __dirname;
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, locale: 'ko-KR', storageState: S + '/state.json', hasTouch: true, isMobile: true });
  const p = await ctx.newPage();
  p.on('pageerror', e => console.log('pageerror:', e.message.slice(0, 200)));
  await p.goto('http://localhost:8787/'); await p.waitForSelector('.composer textarea'); await p.waitForTimeout(800);
  console.log('header buttons:', await p.$$eval('main.center header button, main.center .topbar button', els => els.map(e => e.getAttribute('aria-label') || e.textContent.trim().slice(0, 12))));
  await p.screenshot({ path: S + '/shots/p2x-home.png' });
  const more = p.locator('[aria-label="더 보기"]').first();
  if (await more.count()) { await more.click(); await p.waitForTimeout(400); await p.screenshot({ path: S + '/shots/p2x-more.png' }); console.log('menu:', await p.$$eval('[role=menu] [role=menuitem], .menu button', els => els.map(e => e.textContent.trim().slice(0, 14)))); }
  await b.close();
})().catch(e => { console.error(e.message.split('\n')[0]); process.exit(1); });
