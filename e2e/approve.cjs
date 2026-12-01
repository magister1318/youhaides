const { chromium } = require('playwright');
const S = __dirname;
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 }, locale: 'ko-KR', storageState: S + '/state.json' });
  const p = await ctx.newPage();
  p.on('pageerror', e => console.log('pageerror:', e.message.slice(0, 200)));
  await p.goto('http://localhost:8787/');
  await p.waitForSelector('.composer textarea');
  const box = p.locator('main.center .composer textarea');
  await box.fill('승인 흐름 확인 ' + Date.now() + '\n/say 명령을 실행하려고 합니다.\n/cmd echo hello');
  await p.click('main.center button:has-text("새 스레드로")');
  await p.waitForTimeout(4000);
  const before = await p.locator('button:has-text("허용")').count();
  console.log('approve buttons:', before);
  if (before) { await p.locator('button:has-text("허용")').first().click(); await p.waitForTimeout(3000); }
  console.log('approve buttons after:', await p.locator('button:has-text("허용")').count());
  console.log('threads:', (await p.$$eval('.list-thread', els => els.slice(0, 3).map(e => e.textContent.slice(0, 60)))).join(' | '));
  await p.screenshot({ path: S + '/shots/20-approve.png' });
  await b.close();
})().catch(e => { console.error(e); process.exit(1); });
