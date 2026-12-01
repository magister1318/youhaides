const { chromium } = require('playwright');
const S = __dirname; const W = 360, H = 760;
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: W, height: H }, locale: 'ko-KR', storageState: S + '/state.json', hasTouch: true, isMobile: true });
  const p = await ctx.newPage();
  p.on('pageerror', e => console.log('pageerror:', e.message.slice(0, 200)));
  const shot = async (n) => { await p.waitForTimeout(800); await p.screenshot({ path: `${S}/shots/f3-${n}.png` }); console.log(n, await p.evaluate(() => document.documentElement.scrollWidth + '/' + innerWidth)); };
  const tap = (s) => p.locator(s).first().click({ timeout: 5000 });
  const step = async (n, f) => { try { await f(); } catch (e) { console.log(n, 'FAILED:', e.message.split('\n')[0]); } };
  await p.goto('http://localhost:8787/'); await p.waitForSelector('.composer textarea'); await p.waitForTimeout(1200);
  await tap('[aria-label="스레드 목록"]'); await shot('list');
  await tap('.list-thread:has-text("주간 성능")'); await p.waitForTimeout(900);
  await step('more', async () => { await tap('.thread-pane [aria-label="더 보기"]'); await shot('more'); console.log('menu:', (await p.locator('[role=menu], .menu').last().innerText()).replace(/\n+/g, ' | ')); });
  await step('pin', async () => { await tap('text=고정'); await shot('pinned'); });
  await step('queue', async () => {
    const box = p.locator('.thread-pane .composer textarea');
    await box.fill('오래 걸리는 작업\n/hold 20'); await box.press('Enter'); await p.waitForTimeout(1500);
    await box.fill('대기 지시 하나'); await box.press('Enter'); await p.waitForTimeout(500);
    await box.fill('대기 지시 둘'); await box.press('Enter'); await shot('queue');
    console.log('queued:', (await p.locator('.queued, .queued-inputs, [class*=queue]').first().innerText()).replace(/\n+/g, ' | ').slice(0, 300));
  });
  await step('gallery', async () => { await tap('.output-card:has-text("chart-tall.png")'); await p.waitForTimeout(1200); await shot('gallery'); console.log('viewer:', (await p.locator('.viewer').innerText()).replace(/\n+/g, ' | ').slice(0, 200)); await tap('[aria-label*="다음"]'); await shot('gallery-next'); });
  await b.close();
})().catch(e => { console.error(e); process.exit(1); });
