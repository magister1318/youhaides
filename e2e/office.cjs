const assert = require("node:assert/strict");
const { join } = require("node:path");
const { connect, launchBrowser, projectFor, startMock } = require("./stage0-local.cjs");

async function run() {
  const core = await startMock();
  let client;
  let browser;
  try {
    client = await connect(core.url);
    await projectFor(client, "Office previews");
    browser = await launchBrowser();
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: "ko-KR" });
    await page.goto(core.url);
    const names = ["doc.docx", "deck.pptx", "openpyxl.xlsx"];
    const composer = page.locator("main.center .composer");
    await composer.locator("input[type=file]").setInputFiles(names.map((name) => join(__dirname, "office", name)));
    const input = composer.locator("textarea");
    await input.fill("/say 문서 미리 보기 확인");
    await input.press("Enter");
    for (const name of names) {
      await page.locator("main.center").getByText(name, { exact: true }).last().click();
      const view = page.frameLocator(".viewer iframe").first();
      const text = await view.locator("body").innerText({ timeout: 10_000 });
      assert.ok(text.trim(), `${name} should contain visible text`);
      console.log(`OK ${name}`);
      await page.keyboard.press("Escape");
    }
  } finally {
    await browser?.close();
    client?.socket.close();
    await core.stop();
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
