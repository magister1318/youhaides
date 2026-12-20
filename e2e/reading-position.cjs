// Phone reading position: the message being read stays put (within 4 px) when a row
// above it changes height (an image or code block finishing layout) and when older
// messages load above it. Run after `npm run build -w @youhaness/web`:
//   node e2e/reading-position.cjs
const assert = require("node:assert/strict");
const { startMock, connect, projectFor, launchBrowser } = require("./stage0-local.cjs");

const TOLERANCE = 4;

async function run() {
  const core = await startMock();
  let client, browser;
  try {
    client = await connect(core);
    const project = await projectFor(client, "Reading position");
    // One turn with many replies: more than the project chat's first page, so older
    // messages load when scrolling up.
    const lines = Array.from({ length: 110 }, (_, i) =>
      `/say Reply ${i + 1}. ${"This sentence fills the line so each reply wraps over a few lines on a phone. ".repeat(1 + (i % 3))}`);
    client.send({ type: "send", threadId: project.coordinatorThreadId, text: lines.join("\n") });
    // The mock streams each reply in small pieces, so this takes a while.
    for (let i = 0; ; i++) {
      const done = client.events.findLast(e => e.thread?.id === project.coordinatorThreadId)?.thread.activeTurnId === null
        && client.events.some(e => e.message?.text?.startsWith("Reply 110.") && !e.message.partial);
      if (done) break;
      if (i > 1200) throw new Error("Timed out waiting for the replies");
      await new Promise(r => setTimeout(r, 100));
    }

    browser = await launchBrowser();
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: "en-US" });
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await core.open(page);
    const list = page.locator("main.center .messages");
    await list.locator(".virtual-row").first().waitFor();
    const settle = () => list.evaluate(async el => {
      for (let n = 0, same = 0; n < 60 && same < 3; n++) {
        const h = el.scrollHeight, t = el.scrollTop;
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        same = el.scrollHeight === h && el.scrollTop === t ? same + 1 : 0;
      }
    });
    await settle();
    assert.ok(await list.evaluate(el => !!el.querySelector(".older-hint")), "older messages wait above");

    /** The first row whose top is inside the view, and where it is. */
    const reading = () => list.evaluate(el => {
      const box = el.getBoundingClientRect();
      const row = [...el.querySelectorAll(".virtual-row")].find(r => r.getBoundingClientRect().top >= box.top);
      return row && { id: row.querySelector("[data-message-id]")?.getAttribute("data-message-id") ?? row.textContent.slice(0, 40), top: row.getBoundingClientRect().top };
    });
    const where = (id) => list.evaluate((el, id) => {
      const row = [...el.querySelectorAll(".virtual-row")].find(r =>
        (r.querySelector("[data-message-id]")?.getAttribute("data-message-id") ?? r.textContent.slice(0, 40)) === id);
      return row ? row.getBoundingClientRect().top : null;
    }, id);
    const scrollTo = (top) => list.evaluate((el, top) => { el.scrollTop = top; el.dispatchEvent(new Event("scroll")); }, top);

    // 1. A row above the view grows, as an image does when it loads.
    await scrollTo(await list.evaluate(el => Math.round((el.scrollHeight - el.clientHeight) / 2)));
    await settle();
    const before = await reading();
    assert.ok(before, "a message is in view");
    const grown = await list.evaluate(el => {
      const box = el.getBoundingClientRect();
      const above = [...el.querySelectorAll(".virtual-row")].filter(r => r.getBoundingClientRect().bottom < box.top);
      const row = above.at(-1);
      if (!row) return false;
      const picture = document.createElement("div");
      picture.style.height = "240px";
      row.querySelector(".messages-inner").appendChild(picture);
      return true;
    });
    assert.ok(grown, "a row above the view is mounted");
    await settle();
    const afterGrow = await where(before.id);
    assert.ok(afterGrow !== null && Math.abs(afterGrow - before.top) <= TOLERANCE,
      `reading message moved ${afterGrow === null ? "out of view" : (afterGrow - before.top).toFixed(1) + "px"} after a row above grew`);

    // 2. Older messages load above the message being read.
    await scrollTo(120);
    await settle();
    const top = await reading();
    await list.locator(".older-hint").waitFor({ state: "detached", timeout: 15_000 });
    await settle();
    const afterLoad = await where(top.id);
    assert.ok(afterLoad !== null && Math.abs(afterLoad - top.top) <= TOLERANCE,
      `reading message moved ${afterLoad === null ? "out of view" : (afterLoad - top.top).toFixed(1) + "px"} after older messages loaded`);
    assert.ok(await list.evaluate(el => el.scrollTop > 300), "the view stayed on the same message, below the new ones");
    assert.deepEqual(errors, []);
    console.log("reading position kept:", (afterGrow - before.top).toFixed(1), "px after growth,", (afterLoad - top.top).toFixed(1), "px after loading older");
  } finally {
    await browser?.close();
    client?.socket.close();
    await core.stop();
  }
}

run().catch(e => { console.error(e); process.exitCode = 1; });
