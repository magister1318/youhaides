const { chromium } = require('playwright');
const S = __dirname;
const step = process.argv[2];
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, locale: 'ko-KR', storageState: S + '/state.json', hasTouch: true, isMobile: true });
  const p = await ctx.newPage();
  p.on('pageerror', e => console.log('pageerror:', e.message.slice(0, 200)));
  await p.goto('http://localhost:8787/'); await p.waitForSelector('.composer textarea'); await p.waitForTimeout(1500);
  if (step === 'send') {
    await p.locator('main.center .composer input[type=file]').setInputFiles([S + '/photo-big.jpg', S + '/normal.png']);
    await p.waitForTimeout(6000);
    await p.locator('main.center .composer textarea').fill('/say PC 꺼진 상태 첨부 OFFLINE-CHECK');
    await p.locator('main.center .round-btn.send').click();
    await p.waitForTimeout(8000);
  }
  await p.locator('.messages').first().evaluate(el => el.scrollTop = el.scrollHeight); await p.waitForTimeout(800);
  console.log(step, 'last msgs:', JSON.stringify(await p.$$eval('.msg', els => els.slice(-4).map(e => e.textContent.replace(/\s+/g, ' ').slice(0, 90)))));
  console.log(step, 'imgs:', JSON.stringify(await p.$$eval('.msg-attachments img', els => els.slice(-2).map(e => ({ src: e.getAttribute('src').slice(-34), ok: e.complete && e.naturalWidth > 0 })))));
  await p.screenshot({ path: S + `/shots/off-${step}.png` });
  await p.locator('[aria-label="메뉴"]').click(); await p.waitForTimeout(300);
  await p.locator('.side-btn:has-text("설정")').click(); await p.waitForTimeout(800);
  const t = await p.locator('[role=dialog]').innerText();
  const i = t.indexOf('저장'); console.log(step, 'settings storage text:', t.slice(Math.max(0, t.search(/허브 저장|저장 공간|저장 한도/)), Math.max(0, t.search(/허브 저장|저장 공간|저장 한도/)) + 220).replace(/\s+/g, ' '));
  await b.close();
})().catch(e => { console.error(e.message.split('\n')[0]); process.exit(1); });
