const { chromium } = require('playwright');
const S = __dirname;
const W = Number(process.argv[2] || 390), H = Number(process.argv[3] || 844), TAG = process.argv[4] || 'm';
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: W, height: H }, locale: 'ko-KR', storageState: S + '/state.json', hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  const p = await ctx.newPage();
  p.on('pageerror', e => console.log('pageerror:', e.message.slice(0, 300)));
  let n = 0;
  const shot = async (name) => {
    const file = `${S}/shots/${TAG}-${String(++n).padStart(2, '0')}-${name}.png`;
    await p.screenshot({ path: file });
    // layout checks: horizontal overflow of the page, and elements sticking out of the viewport
    const info = await p.evaluate(() => {
      const vw = window.innerWidth, vh = window.innerHeight;
      const out = [];
      const dlg = [...document.querySelectorAll('[role=dialog], .viewer, .menu, .palette')].filter(e => e.getBoundingClientRect().width > 0);
      for (const d of dlg) {
        const r = d.getBoundingClientRect();
        const info = { cls: d.className.slice(0, 40), x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height), scrollW: d.scrollWidth, clientW: d.clientWidth };
        const off = [];
        for (const el of d.querySelectorAll('button, input, select, textarea, a, h2, label')) {
          const q = el.getBoundingClientRect();
          if (q.width === 0) continue;
          if (q.right > vw + 1 || q.left < -1) off.push(`${el.tagName}:${(el.textContent || el.getAttribute('aria-label') || el.getAttribute('placeholder') || '').trim().slice(0, 16)} [${Math.round(q.left)}..${Math.round(q.right)}]`);
        }
        const small = [...d.querySelectorAll('button, a, input[type=checkbox], select')].filter(el => { const q = el.getBoundingClientRect(); return q.width > 0 && (q.height < 32 || q.width < 32); }).length;
        out.push({ ...info, offscreen: off.slice(0, 8), smallTargets: small, hOverflow: d.scrollWidth > d.clientWidth + 1 });
      }
      return { docOverflow: document.documentElement.scrollWidth > vw, dialogs: out };
    });
    console.log(name, JSON.stringify(info));
  };
  const esc = async () => { await p.keyboard.press('Escape'); await p.waitForTimeout(350); };
  const tap = async (sel) => { await p.locator(sel).first().click({ timeout: 5000 }); await p.waitForTimeout(600); };
  await p.goto('http://localhost:8787/');
  await p.waitForSelector('.composer textarea');
  await p.waitForTimeout(800);
  await shot('chat');
  // collapse the inbox to see the chat
  await tap('[aria-label="메뉴"]'); await shot('menu');
  await tap('.side-btn:has-text("설정")'); await shot('app-settings');
  await p.locator('[role=dialog]').evaluate(el => el.scrollTop = el.scrollHeight); await p.waitForTimeout(300); await shot('app-settings-bottom'); await esc();
  await tap('.side-btn:has-text("MCP 서버")'); await shot('mcp');
  try { await tap('[role=dialog] button:has-text("추가")'); await shot('mcp-add'); } catch (e) { console.log('mcp add:', e.message.split('\n')[0]); }
  await esc(); await esc();
  await tap('.side-btn:has-text("찾기")'); await p.keyboard.type('보고'); await p.waitForTimeout(900); await shot('palette'); await esc();
  await tap('.side-btn:has-text("새 프로젝트")'); await shot('new-project');
  try { await tap('[role=dialog] button[role=radio]:has-text("PC")'); await shot('new-project-folder'); await tap('[role=dialog] button[title*="폴더 목록"]'); await p.waitForTimeout(800); await shot('new-project-browse'); } catch (e) { console.log('np folder:', e.message.split('\n')[0]); }
  await esc();
  await tap('.runner-chip'); await shot('pcs');
  try { await tap('[role=dialog] button[title^="진단"]'); await p.waitForTimeout(1200); await shot('diagnostics'); } catch (e) { console.log('diag:', e.message.split('\n')[0]); }
  await esc(); await esc();
  // back to chat
  await p.goto('http://localhost:8787/'); await p.waitForSelector('.composer textarea'); await p.waitForTimeout(600);
  await tap('[aria-label^="라이브러리"]'); await p.waitForTimeout(800); await shot('library'); await esc();
  await tap('main.center [aria-label="더 보기"]'); await tap('text=프로젝트 메모리'); await p.waitForTimeout(500); await shot('memory'); await esc();
  await tap('main.center [aria-label="더 보기"]'); await tap('text=프로젝트 설정'); await p.waitForTimeout(500); await shot('project-settings');
  await p.locator('[role=dialog]').evaluate(el => el.scrollTop = el.scrollHeight); await p.waitForTimeout(300); await shot('project-settings-bottom');
  try { await tap('[role=dialog] button:has-text("반복 작업 추가")'); await p.locator('[role=dialog]').evaluate(el => el.scrollTop = el.scrollHeight); await shot('routine-form'); } catch (e) { console.log('routine:', e.message.split('\n')[0]); }
  await esc();
  // model menu
  await tap('main.center .model-trigger'); await shot('model-menu'); await esc();
  // thread list and a thread
  await tap('[aria-label="스레드 목록"]'); await shot('thread-list');
  await tap('.list-thread:has-text("주간 성능")'); await p.waitForTimeout(900); await shot('thread');
  await tap('.tabs button:nth-child(2)'); await p.waitForTimeout(1200); await shot('thread-review');
  await tap('.tabs button:nth-child(1)');
  // open output: markdown
  await tap('.output-card:has-text("report.md")'); await p.waitForTimeout(1200); await shot('viewer-md');
  await p.locator('.viewer [aria-label="닫기"]').first().click(); await p.waitForTimeout(500);
  await tap('.output-card:has-text("chart-tall.png")'); await p.waitForTimeout(1200); await shot('viewer-tall');
  await p.locator('.viewer [aria-label="닫기"]').first().click(); await p.waitForTimeout(500);
  await tap('.output-card:has-text("timeline-wide.png")'); await p.waitForTimeout(1200); await shot('viewer-wide');
  await p.locator('.viewer [aria-label="닫기"]').first().click(); await p.waitForTimeout(500);
  await tap('.output-card:has-text("data.csv")'); await p.waitForTimeout(1200); await shot('viewer-csv');
  await p.locator('.viewer [aria-label="닫기"]').first().click(); await p.waitForTimeout(500);
  // delete confirm
  try { await tap('.thread-pane [aria-label="더 보기"]'); await shot('thread-more'); await esc(); } catch (e) { console.log('thread more:', e.message.split('\n')[0]); }
  // approval thread
  await tap('[aria-label^="스레드 닫기"]');
  await tap('.list-thread:has-text("설정 파일")'); await p.waitForTimeout(900); await shot('thread-approval-diff');
  await tap('[aria-label^="스레드 닫기"]');
  await tap('.list-thread:has-text("주문 양식")'); await p.waitForTimeout(900); await shot('thread-form');
  await b.close();
})().catch(e => { console.error(e); process.exit(1); });
