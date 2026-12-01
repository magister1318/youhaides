const { chromium } = require('playwright');
const S = __dirname;
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, locale: 'ko-KR', storageState: S + '/state.json', hasTouch: true, isMobile: true });
  const p = await ctx.newPage();
  await p.goto('http://localhost:8787/'); await p.waitForSelector('.composer textarea'); await p.waitForTimeout(1200);
  await p.locator('[aria-label="메뉴"]').click(); await p.waitForTimeout(300);
  await p.locator('.side-btn:has-text("설정")').click(); await p.waitForTimeout(1000);
  const t = (await p.locator('[role=dialog]').innerText()).replace(/\s+/g, ' ');
  const i = t.search(/GB|MB/); console.log(t.slice(Math.max(0, i - 160), i + 260));
  const el = p.locator('[role=dialog] :text-matches("GB")').first();
  if (await el.count()) await el.scrollIntoViewIfNeeded();
  await p.waitForTimeout(300); await p.screenshot({ path: S + '/shots/off-storage.png' });
  await b.close();
})().catch(e => { console.error(e.message.split('\n')[0]); process.exit(1); });
