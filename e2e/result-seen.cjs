// A finished thread's result counts as seen only once it is really shown: opened on
// purpose and visible at the bottom of an active window. Run after
// `npm run build -w @youhaness/web`:  node e2e/result-seen.cjs
const assert = require("node:assert/strict");
const { startMock, connect, projectFor, launchBrowser } = require("./stage0-local.cjs");

async function run() {
  const core = await startMock();
  let client, browser;
  try {
    client = await connect(core);
    const project = await projectFor(client, "Seen results");
    const job = { title: "Cover review", task: "/say The cover draft is ready." };
    client.send({ type: "send", threadId: project.coordinatorThreadId, text: "/tool spawn_thread " + JSON.stringify(job) });
    const worker = await client.wait("worker", es => es.find(e => e.thread?.title === job.title)?.thread);
    await client.wait("reply", es => es.some(e => e.message?.threadId === worker.id && e.message.author === "agent" && !e.message.partial));
    await client.wait("idle", es => es.findLast(e => e.thread?.id === worker.id)?.thread.state === "idle");
    client.send({ type: "setThreadState", threadId: worker.id, state: "done" });
    const latest = () => client.events.findLast(e => e.thread?.id === worker.id)?.thread;
    await client.wait("done", () => latest()?.completion && !latest().completion.seen && latest());

    browser = await launchBrowser();
    const page = await browser.newPage({ viewport: { width: 1366, height: 768 }, locale: "en-US" });
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await core.open(page);
    await page.locator("main.center .composer textarea").waitFor();
    // Showing the project is not seeing the result.
    await page.waitForTimeout(800);
    assert.equal(latest().completion.seen, undefined, "not seen before it is opened");
    // Opening the finished thread shows its result: now it is seen.
    await page.locator(".list-thread").filter({ hasText: job.title }).click();
    await page.locator(".thread-pane .messages .virtual-row").last().waitFor();
    await client.wait("seen", () => latest()?.completion?.seen === true);
    assert.deepEqual(errors, []);
    console.log("result seen after opening the thread");
  } finally {
    await browser?.close();
    client?.socket.close();
    await core.stop();
  }
}

run().catch(e => { console.error(e); process.exitCode = 1; });
