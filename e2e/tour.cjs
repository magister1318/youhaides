// Tour of every screen at a given size. node tour.cjs <w> <h> <tag> [mobile]
const { chromium } = require('playwright');
const S = __dirname;
const W = Number(process.argv[2] || 1440), H = Number(process.argv[3] || 900), TAG = process.argv[4] || 'd', MOBILE = process.argv[5] === 'mobile';
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: W, height: H }, locale: 'ko-KR', timezoneId: 'Asia/Seoul', storageState: S + '/state.json', ...(MOBILE ? { hasTouch: true, isMobile: true, deviceScaleFactor: 2 } : {}) });
  const p = await ctx.newPage();
  p.on('pageerror', e => console.log('pageerror:', e.message.slice(0, 300)));
  let n = 0;
  const shot = async (name) => {
    await p.screenshot({ path: `${S}/shots/${TAG}-${String(++n).padStart(2, '0')}-${name}.png` });
    const info = await p.evaluate(() => {
      const vw = innerWidth, bad = [];
      for (const el of document.querySelectorAll('button, input, select, textarea, a, h1, h2, h3, label, [role=dialog], .menu')) {
        const q = el.getBoundingClientRect();
        if (!q.width || !q.height) continue;
        const cs = getComputedStyle(el); if (cs.visibility === 'hidden') continue;
        const name = `${el.tagName.toLowerCase()}.${String(el.className).split(' ')[0]}:${(el.textContent || el.getAttribute('aria-label') || '').trim().slice(0, 14)}`;
        if (q.right > vw + 1 || q.left < -1) { let a = el, clipped = false; while ((a = a.parentElement)) { const o = getComputedStyle(a); if (/(auto|scroll)/.test(o.overflowX)) { clipped = true; break; } } bad.push(`${clipped ? 'scrolls' : 'OFF'} ${name} [${Math.round(q.left)}..${Math.round(q.right)}]`); }
        if (el.matches('button, a, label') && el.scrollWidth > el.clientWidth + 2 && cs.overflow !== 'visible' && cs.textOverflow !== 'ellipsis') bad.push(`CLIPTEXT ${name}`);
      }
      return { hOverflow: document.documentElement.scrollWidth > vw, bad: bad.slice(0, 10) };
    });
    console.log(name, info.hOverflow ? 'PAGE-H-OVERFLOW' : '', info.bad.join(' | '));
  };
  const esc = async () => { await p.keyboard.press('Escape'); await p.waitForTimeout(350); };
  const tap = async (sel) => { await p.locator(sel).first().click({ timeout: 4000 }); await p.waitForTimeout(700); };
  const step = async (name, fn) => { try { await fn(); } catch (e) { console.log(`STEP FAILED ${name}:`, e.message.split('\n')[0]); await esc(); await esc(); } };
  const home = async () => { await p.goto('http://localhost:8787/'); await p.waitForSelector('.composer textarea'); await p.waitForTimeout(900); };
  const menu = async () => { const s = p.locator('.side-btn:has-text("설정")'); if (!(await s.isVisible()) || !(await s.evaluate(el => { const r = el.getBoundingClientRect(); return r.left >= 0 && document.elementFromPoint(r.left + 5, r.top + 5)?.closest('.side-btn') === el; }))) await tap('[aria-label="메뉴"]'); };
  const bottom = async (name) => { await p.evaluate(() => { for (const el of document.querySelectorAll('[role=dialog], [role=dialog] *')) if (el.scrollHeight > el.clientHeight + 4 && /(auto|scroll)/.test(getComputedStyle(el).overflowY)) el.scrollTop = el.scrollHeight; }); await p.waitForTimeout(300); await shot(name); };
  await home(); await shot('chat');
  await step('type', async () => { await p.fill('.composer textarea', '긴 지시를 입력해 봅니다. 줄이 넘어가면 입력 칸이 어떻게 보이는지 확인합니다. 한 줄 더 적어 봅니다.'); await shot('chat-typed'); await p.fill('.composer textarea', '/'); await p.waitForTimeout(400); await shot('slash'); await p.fill('.composer textarea', ''); });
  await step('effort', async () => { await tap('main.center .composer button:has-text("기본")'); await shot('effort-menu'); await esc(); });
  await step('more', async () => { await tap('main.center [aria-label="더 보기"]'); await shot('project-more'); await esc(); });
  await step('settings', async () => { await menu(); await tap('.side-btn:has-text("설정")'); await shot('settings'); await bottom('settings-bottom'); await esc(); });
  await step('2step', async () => { await menu(); await tap('.side-btn:has-text("설정")'); await tap('.settings-row:has-text("인증 코드로 보호") button'); await p.locator('.two-step').scrollIntoViewIfNeeded(); await shot('two-step-qr'); await tap('.two-step button:has-text("취소")'); await esc(); });
  await step('prompts', async () => { await menu(); await tap('.side-btn:has-text("설정")'); await tap('[role=dialog] button:has-text("추가")'); await shot('prompt-add'); await esc(); await esc(); });
  await step('board', async () => { await menu(); await tap('.side-btn:has-text("상태 보드")'); await shot('status-board'); await esc(); });
  await step('palette', async () => { await menu(); await tap('.side-btn:has-text("찾기")'); await p.keyboard.type('보고'); await p.waitForTimeout(900); await shot('palette'); await esc(); });
  await step('mcp', async () => { await menu(); await tap('.side-btn:has-text("MCP 서버")'); await shot('mcp'); await tap('[role=dialog] button:has-text("추가")'); await shot('mcp-add'); await esc(); await esc(); });
  await step('newproj', async () => { await menu(); await tap('.side-btn:has-text("새 프로젝트")'); await tap('[role=dialog] button:has-text("PC 폴더")'); await shot('new-project-folder'); await esc(); });
  await step('pcs', async () => { await menu(); await tap('.runner-chip'); await shot('pcs'); await tap('[role=dialog] button[title^="진단"]'); await p.waitForTimeout(1200); await shot('diagnostics'); await bottom('diagnostics-bottom'); await esc(); await esc(); });
  await home();
  await step('library', async () => { await tap('[aria-label^="라이브러리"]'); await p.waitForTimeout(800); await shot('library'); await tap('[role=dialog] button:has-text("결과물")'); await shot('library-outputs'); await esc(); });
  await step('memory', async () => { await tap('main.center [aria-label="더 보기"]'); await tap('text=프로젝트 메모리'); await shot('memory'); await tap('[role=dialog] button:has-text("새 메모")'); await shot('memory-new'); await esc(); await esc(); });
  await step('psettings', async () => { await tap('main.center [aria-label="더 보기"]'); await tap('text=프로젝트 설정'); await shot('project-settings'); await bottom('project-settings-bottom'); await esc(); });
  await step('threads', async () => { if (MOBILE || W < 900) await tap('[aria-label="스레드 목록"]'); await shot('thread-list'); await tap('.thread-context-button'); await shot('thread-row-menu'); await esc(); });
  await step('thread', async () => { await tap('.list-thread:has-text("주간 성능")'); await p.waitForTimeout(900); await shot('thread'); await tap('.thread-pane [aria-label="더 보기"]'); await shot('thread-more'); await esc(); await tap('.tabs button:nth-child(2)'); await p.waitForTimeout(900); await shot('thread-outputs'); });
  for (const f of ['report.md', 'chart-tall.png', 'timeline-wide.png', 'data.csv']) await step('viewer ' + f, async () => { await tap(`.thread-pane :text("${f}")`); await p.waitForTimeout(1300); await shot('viewer-' + f.split('.')[0]); await p.locator('.viewer [aria-label="닫기"]').first().click(); await p.waitForTimeout(500); });
  await step('markup', async () => { await tap('.thread-pane :text("chart-tall.png")'); await p.waitForTimeout(900); await tap('.viewer button:has-text("표시하기")'); await p.waitForTimeout(900); await shot('markup'); await esc(); await esc(); await esc(); });
  for (const [t, name] of [['설정 파일', 'approval'], ['주문 양식', 'form'], ['승인 흐름', 'waiting']]) await step(name, async () => { await home(); if (MOBILE || W < 900) await tap('[aria-label="스레드 목록"]'); await tap(`.list-thread:has-text("${t}")`); await p.waitForTimeout(1000); await shot('thread-' + name); });
  await step('gate', async () => { const c2 = await b.newContext({ viewport: { width: W, height: H }, locale: 'ko-KR', ...(MOBILE ? { isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : {}) }); const q = await c2.newPage(); await q.goto('http://localhost:8787/'); await q.waitForSelector('input[type=password]'); await q.screenshot({ path: `${S}/shots/${TAG}-${String(++n).padStart(2, '0')}-gate.png` }); await c2.close(); });
  await b.close();
})().catch(e => { console.error(e); process.exit(1); });
