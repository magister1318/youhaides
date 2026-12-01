const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const S = __dirname;
const PC = path.join(S, '..', 'pc1');
function walk(d, out = []) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); e.isDirectory() ? walk(f, out) : out.push(f); } return out; }
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 }, locale: 'ko-KR', storageState: S + '/state.json' });
  const p = await ctx.newPage();
  p.on('console', m => m.type() === 'error' && console.log('console.error:', m.text().slice(0, 300)));
  p.on('pageerror', e => console.log('pageerror:', e.message.slice(0, 300)));
  p.on('websocket', ws => { ws.on('close', () => console.log('ws closed', new Date().toISOString())); });
  await p.goto('http://localhost:8787/');
  await p.waitForSelector('.composer textarea');
  const box = p.locator('main.center .composer textarea');
  const spawn = async (text) => { await box.fill(text); await p.click('main.center button:has-text("새 스레드로")'); await p.waitForTimeout(2500); };
  // T1: long report thread with checklist and markdown
  const md = '## 조사 결과\\n\\n| 항목 | 값 | 비고 |\\n| --- | --- | --- |\\n| 응답 시간 | 120ms | 지난주보다 15% 빠름 |\\n| 오류율 | 0.3% | 기준 이하 |\\n\\n```ts\\nconst veryLongLine = someFunction(argumentNumberOne, argumentNumberTwo, argumentNumberThree, argumentNumberFour);\\n```\\n\\n1. 첫째 항목\\n2. 둘째 항목은 조금 더 길게 적어서 줄바꿈이 어떻게 되는지 봅니다\\n\\n자세한 내용은 [report.md](report.md)를 보세요.';
  await spawn(`주간 성능 보고서 만들기\n/tool update_checklist {"text":"보고서 만들기\\n\\n✓ 자료 조사\\n✱ 초안 작성\\n○ 검토"}\n/say 조사를 마쳤습니다. 결과를 정리해 보고하겠습니다.\n/tool report_to_coordinator {"text":"${md}"}\n/tool set_state {"state":"review"}`);
  // T2: approval pending
  await spawn(`배포 스크립트 실행\n/say 배포를 위해 명령을 실행하려고 합니다.\n/cmd git push origin main --force-with-lease && npm run deploy:production -- --verbose`);
  // T3: decision card
  await spawn(`데이터베이스 선택\n/tool request_decision {"question":"어떤 데이터베이스를 쓸까요?","options":[{"label":"SQLite 유지","consequence":"지금 구조 그대로 가고 비용이 들지 않습니다."},{"label":"Postgres로 이전","consequence":"동시 쓰기가 늘어도 버티지만 매달 비용이 생깁니다."},{"label":"D1 사용","consequence":"Cloudflare 안에서 끝나지만 쿼리 제한이 있습니다."}],"recommended":0,"reason":"혼자 쓰는 앱이라 지금 구조로 충분합니다.","context":"스레드가 많아지면 허브의 쓰기 횟수가 늘어납니다."}\n/hold`);
  // T4: MCP form
  await spawn(`주문 양식 확인\n/ask`);
  // T5: file edit approval with diff
  await spawn(`설정 파일 고치기\n/edit src/config/settings.ts`);
  await p.waitForTimeout(2000);
  // put output files into thread 1's folder and attach them
  const dirs = walk(PC).map(f => path.dirname(f));
  console.log('pc files:', walk(PC).map(f => path.relative(PC, f)).join(' | '));
  await p.screenshot({ path: S + '/shots/10-desktop-seeded.png' });
  await b.close();
})().catch(e => { console.error(e); process.exit(1); });
