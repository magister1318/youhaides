const { chromium } = require('playwright');
const S = __dirname;
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 }, locale: 'ko-KR', storageState: S + '/state.json' });
  const p = await ctx.newPage();
  p.on('pageerror', e => console.log('pageerror:', e.message.slice(0, 200)));
  await p.goto('http://localhost:8787/');
  await p.waitForSelector('.composer textarea');
  await p.waitForTimeout(2000);
  await p.keyboard.press('Control+k');
  await p.waitForTimeout(500);
  await p.keyboard.type('zebra7');
  await p.waitForTimeout(2500);
  console.log('palette:', (await p.locator('.palette').innerText()).replace(/\n+/g, ' | ').slice(0, 400));
  await p.keyboard.press('Escape');
  await p.keyboard.press('Control+k'); await p.keyboard.type('100% _x'); await p.waitForTimeout(1500);
  console.log('palette2:', (await p.locator('.palette').innerText()).replace(/\n+/g, ' | ').slice(0, 200));
  await p.keyboard.press('Escape');
  // usage screen
  await p.click('text=설정'); await p.waitForTimeout(800);
  const d = p.locator('button:has-text("허브 상태"), button:has-text("진단")'); console.log('diag buttons', await d.count());
  if (await d.count()) { await d.first().click(); await p.waitForTimeout(1500); console.log((await p.locator('.dialog').last().innerText()).replace(/\n+/g, ' | ').slice(0, 900)); await p.screenshot({ path: S + '/shots/p4-usage.png' }); }
  await b.close();
})().catch(e => { console.error(e); process.exit(1); });
