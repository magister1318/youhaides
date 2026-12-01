const { chromium } = require('playwright');
const S = __dirname, D = S + '/office/';
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 }, locale: 'ko-KR', storageState: S + '/state.json' });
  const p = await ctx.newPage();
  p.on('pageerror', e => console.log('pageerror:', e.message.slice(0, 300)));
  await p.goto('http://localhost:8787/'); await p.waitForSelector('.composer textarea'); await p.waitForTimeout(900);
  await p.locator('main.center .composer input[type=file]').setInputFiles([D + 'doc.docx', D + 'deck.pptx', D + 'openpyxl.xlsx']);
  await p.waitForTimeout(1500);
  await p.fill('main.center .composer textarea', '/say 문서 미리 보기 확인');
  await p.keyboard.press('Enter'); await p.waitForTimeout(6000);
  for (const f of ['doc.docx', 'deck.pptx', 'openpyxl.xlsx']) {
    try {
      await p.locator(`main.center :text("${f}")`).last().click({ timeout: 5000 }); await p.waitForTimeout(2500);
      const fr = p.frameLocator('.viewer iframe').first();
      console.log(f, '=>', (await fr.locator('body').innerText({ timeout: 5000 })).replace(/\s+/g, ' ').slice(0, 260));
      await p.screenshot({ path: `${S}/shots/office-${f}.png` });
      await p.keyboard.press('Escape'); await p.waitForTimeout(500);
    } catch (e) { console.log(f, 'FAILED', e.message.split('\n')[0]); await p.screenshot({ path: `${S}/shots/office-${f}-fail.png` }); await p.keyboard.press('Escape'); }
  }
  await b.close();
})();
