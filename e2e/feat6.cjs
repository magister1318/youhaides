const { chromium } = require('playwright');
const S = __dirname; const W = 360, H = 760;
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: W, height: H }, locale: 'ko-KR', storageState: S + '/state.json', hasTouch: true, isMobile: true, acceptDownloads: true });
  const p = await ctx.newPage();
  p.on('pageerror', e => console.log('pageerror:', e.message.slice(0, 200)));
  const tap = (s) => p.locator(s).first().click({ timeout: 5000 });
  await p.goto('http://localhost:8787/'); await p.waitForSelector('.composer textarea'); await p.waitForTimeout(1200);
  await tap('[aria-label="메뉴"], [aria-label*="사이드"], header button >> nth=0'); await p.waitForTimeout(400);
  await tap('text=설정'); await p.waitForTimeout(800);
  const txt = (await p.locator('[role=dialog]').last().innerText()).replace(/\n+/g, ' | ');
  for (const k of ['방해 금지', '하루 요약', '백업', '저장한 프롬프트', '2단계']) { const i = txt.indexOf(k); console.log(k, i < 0 ? 'MISSING' : txt.slice(i, i + 160)); }
  await p.locator('[role=dialog]').last().screenshot({ path: S + '/shots/f6-settings.png' });
  try {
    const [dl] = await Promise.all([p.waitForEvent('download', { timeout: 30000 }), (async () => { await tap('button:has-text("백업 열기")'); await p.waitForTimeout(800); console.log('backup dlg:', (await p.locator('[role=dialog]').last().innerText()).replace(/\n+/g, ' | ').slice(0, 300)); await tap('button:has-text("지금 내보내기")'); })()]);
    await dl.saveAs(S + '/backup.zip'); console.log('downloaded', dl.suggestedFilename());
  } catch (e) { console.log('export FAILED:', e.message.split('\n')[0]); await p.screenshot({ path: S + '/shots/f6-export.png' }); }
  await b.close();
})().catch(e => { console.error(e); process.exit(1); });
