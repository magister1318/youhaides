const { chromium } = require('playwright');
const S = __dirname; const W = 360, H = 760;
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: W, height: H }, locale: 'ko-KR', storageState: S + '/state.json', hasTouch: true, isMobile: true, acceptDownloads: true });
  const p = await ctx.newPage();
  p.on('pageerror', e => console.log('pageerror:', e.message.slice(0, 200)));
  const shot = async (n) => { await p.waitForTimeout(800); await p.screenshot({ path: `${S}/shots/f4-${n}.png` }); console.log(n, await p.evaluate(() => document.documentElement.scrollWidth + '/' + innerWidth)); };
  const tap = (s) => p.locator(s).first().click({ timeout: 5000 });
  const step = async (n, f) => { try { await f(); } catch (e) { console.log(n, 'FAILED:', e.message.split('\n')[0]); } };
  const dlg = async () => (await p.locator('[role=dialog]').last().innerText()).replace(/\n+/g, ' | ').slice(0, 500);
  await p.goto('http://localhost:8787/'); await p.waitForSelector('.composer textarea'); await p.waitForTimeout(1200);
  await tap('[aria-label="스레드 목록"]');
  await tap('.list-thread:has-text("주간 성능")'); await p.waitForTimeout(900);
  await step('move', async () => { await tap('.thread-pane [aria-label="더 보기"]'); await tap('text=다른 PC로 옮기기'); await shot('move'); console.log('move:', await dlg()); await p.keyboard.press('Escape'); });
  await step('gallery', async () => {
    await tap('text=결과물'); await p.waitForTimeout(600); await shot('outputs');
    await tap('text=chart-tall.png'); await p.waitForTimeout(1200);
    console.log('viewer:', (await p.locator('.viewer').innerText()).replace(/\n+/g, ' | ').slice(0, 200));
    await tap('[aria-label*="다음"]'); await p.waitForTimeout(1000); console.log('next:', (await p.locator('.viewer').innerText()).replace(/\n+/g, ' | ').slice(0, 200)); await shot('gallery-next');
    await tap('text=표시하기'); await shot('markup');
    const box = await p.locator('canvas, svg.markup, .markup-stage').first().boundingBox();
    await p.mouse.move(box.x + 60, box.y + 80); await p.mouse.down(); await p.mouse.move(box.x + 200, box.y + 220, { steps: 8 }); await p.mouse.up();
    await shot('markup-drawn');
    await tap('button:has-text("보내기")'); await p.waitForTimeout(2500); await shot('markup-sent');
    console.log('composer attachments:', await p.locator('.thread-pane .composer img, .thread-pane .composer .attachment, .thread-pane .composer [class*=attach]').count());
  });
  await b.close();
})().catch(e => { console.error(e); process.exit(1); });
