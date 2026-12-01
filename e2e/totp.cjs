// Two-step sign-in against an independent implementation: screenshots the enrolment QR,
// has totp.py decode it with ZXing and compute codes with Python's hmac, then turns two-step
// on, signs in on a fresh browser with a code, and turns it off again.
const { chromium } = require('playwright');
const { execFileSync } = require('child_process');
const S = __dirname;
const py = (...a) => execFileSync('python3', [S + '/totp.py', ...a]).toString().trim();
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 }, locale: 'ko-KR' });
  const p = await ctx.newPage();
  const login = async (page, otp) => {
    await page.goto('http://localhost:8787/');
    await page.waitForSelector('input[type=password]');
    await page.fill('input[type=password]', 'test-password-123');
    await page.click('button[type=submit]');
    if (otp) {
      await page.waitForSelector('input[autocomplete="one-time-code"]');
      await page.fill('input[autocomplete="one-time-code"]', otp());
      await page.click('button[type=submit]');
    }
    await page.waitForSelector('.app', { timeout: 15000 });
  };
  await login(p);
  await p.locator('.side-btn:has-text("설정")').click();
  const row = p.locator('.settings-row:has-text("인증 코드로 보호")');
  await row.scrollIntoViewIfNeeded();
  await row.locator('button:has-text("켜기")').click();
  const qr = p.locator('.two-step .qr');
  await qr.waitFor();
  await qr.scrollIntoViewIfNeeded();
  await qr.screenshot({ path: S + '/shots/totp-qr.png' });
  const shown = (await p.locator('.two-step code').innerText()).replace(/\s/g, '');
  const uri = py('decode', S + '/shots/totp-qr.png');
  console.log('QR says:', uri.replace(/secret=[A-Z2-7]+/, 'secret=…'));
  const secret = py('secret', uri);
  console.log('key: ', secret.length, 'characters; same as the key shown on screen:', secret === shown);
  await p.fill('.two-step .code-input', py('code', secret));
  await p.locator('.two-step button:has-text("켜기")').click();
  await p.locator('text=켜짐. 비밀번호 로그인과').waitFor({ timeout: 5000 });
  console.log('turned on with a code from the independent implementation');
  const ctx2 = await b.newContext({ locale: 'ko-KR' });
  const p2 = await ctx2.newPage();
  await p2.waitForTimeout(31000); // a code is accepted once: wait for the next one
  await login(p2, () => py('code', secret));
  console.log('fresh browser signed in with password + code');
  await p.waitForTimeout(31000);
  await p.locator('.settings-row:has-text("켜짐.") button:has-text("끄기")').click();
  await p.fill('.code-input', py('code', secret));
  await p.locator('button.danger:has-text("끄기")').click();
  await p.locator('text=인증 코드로 보호').waitFor({ timeout: 5000 });
  console.log('turned off again');
  await b.close();
})().catch(e => { console.error(e.message.split('\n')[0]); process.exit(1); });
