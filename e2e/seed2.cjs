const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const S = __dirname;
const PC = path.join(S, '..', 'pc1');
(async () => {
  // output files in every thread folder
  const root = path.join(PC, 'projects');
  for (const prj of fs.readdirSync(root)) {
    const td = path.join(root, prj, 'threads');
    for (const t of fs.readdirSync(td)) {
      const d = path.join(td, t);
      fs.writeFileSync(path.join(d, 'report.md'), '# 주간 성능 보고서\n\n## 요약\n\n응답 시간이 지난주보다 **15%** 빨라졌습니다.\n\n| 항목 | 이번 주 | 지난주 | 변화 |\n| --- | --- | --- | --- |\n| 평균 응답 시간 | 120ms | 141ms | -15% |\n| 오류율 | 0.3% | 0.5% | -0.2%p |\n| 처리량 | 1,240 rps | 1,100 rps | +13% |\n\n![세로로 긴 그림](chart-tall.png)\n\n```ts\nexport const config = { retries: 3, timeoutMs: 120_000, endpoint: "https://example.com/api/v1/very/long/path/that/keeps/going" };\n```\n\n' + '본문 문단입니다. '.repeat(80) + '\n');
      fs.copyFileSync(path.join(S, 'tall.png'), path.join(d, 'chart-tall.png'));
      fs.copyFileSync(path.join(S, 'wide.png'), path.join(d, 'timeline-wide.png'));
      fs.writeFileSync(path.join(d, 'data.csv'), 'date,requests,errors,latency_ms,region,notes\n' + Array.from({ length: 40 }, (_, i) => `2026-11-${String(i % 28 + 1).padStart(2, '0')},${1000 + i * 13},${i % 5},${120 + i},ap-northeast-2,"메모 ${i}, 쉼표 포함"`).join('\n'));
    }
  }
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 }, locale: 'ko-KR', storageState: S + '/state.json' });
  const p = await ctx.newPage();
  p.on('console', m => m.type() === 'error' && console.log('console.error:', m.text().slice(0, 300)));
  p.on('pageerror', e => console.log('pageerror:', e.message.slice(0, 300)));
  p.on('websocket', ws => { console.log('ws open'); ws.on('close', () => console.log('ws closed')); });
  await p.goto('http://localhost:8787/');
  await p.waitForSelector('.composer textarea');
  // open T1 and ask it to attach files
  await p.click('.list-thread:has-text("주간 성능")');
  await p.waitForTimeout(800);
  const tbox = p.locator('.thread-pane .composer textarea');
  await tbox.fill('/tool attach_files {"files":["report.md","chart-tall.png","timeline-wide.png","data.csv"]}\n/say 보고서와 그림, 데이터를 첨부했습니다. 세로로 긴 그림은 `chart-tall.png`, 가로로 긴 그림은 `timeline-wide.png` 입니다.');
  await tbox.press('Enter');
  await p.waitForTimeout(3000);
  await p.screenshot({ path: S + '/shots/11-thread-outputs.png' });
  // coordinator: small images inline
  const cbox = p.locator('main.center .composer textarea');
  const pick = p.locator('main.center .composer input[type=file]');
  await pick.setInputFiles([S + '/tall.png', S + '/wide.png', S + '/normal.png']);
  await p.waitForTimeout(500);
  await cbox.fill('/say 이미지 세 장을 받았습니다.');
  await p.screenshot({ path: S + '/shots/12-composer-attached.png' });
  await cbox.press('Enter');
  await p.waitForTimeout(3000);
  // mid photo 1.7MB inline over the websocket
  await pick.setInputFiles([S + '/photo-mid.jpg']);
  await p.waitForTimeout(800);
  await cbox.fill('/say 1.7MB 사진을 받았습니다.');
  await cbox.press('Enter');
  await p.waitForTimeout(5000);
  // big photo 16MB, chunked
  await pick.setInputFiles([S + '/photo-big.jpg']);
  await p.waitForTimeout(800);
  await cbox.fill('/say 16MB 사진을 받았습니다.');
  await cbox.press('Enter');
  await p.waitForTimeout(12000);
  await p.screenshot({ path: S + '/shots/13-chat-images.png' });
  const imgs = await p.$$eval('.msg-attachments img', els => els.map(e => ({ src: e.getAttribute('src'), ok: e.complete && e.naturalWidth > 0, w: e.naturalWidth, h: e.naturalHeight, cw: e.clientWidth, ch: e.clientHeight })));
  console.log(JSON.stringify(imgs, null, 1));
  console.log('outgoing rows:', await p.$$eval('.msg.outgoing', els => els.map(e => e.textContent)));
  await b.close();
})().catch(e => { console.error(e); process.exit(1); });
