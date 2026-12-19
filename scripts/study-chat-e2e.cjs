// Offline UI acceptance. Build the target checkout first, or supply its unpacked executable.
// node scripts/study-chat-e2e.cjs <checkout> <generated-studies> <reports-dir> [packaged-exe]
// The model server only sees the two synthetic papers in a new profile. The app's Pi worker,
// tool evaluation, IPC, citation receipts, conversation history and notebook are unmodified.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { randomUUID, createHash } = require("node:crypto");

if (process.versions.electron) {
  const { app, dialog } = require("electron");
  const { root, profile } = JSON.parse(process.env.PP_CHAT_TRIAL);
  // Install the test-only exception handler and hidden-window policy BEFORE
  // loading the app. Retain the Windows shell's HOME/USERPROFILE/APPDATA.
  function stop(reason) {
    fs.writeFileSync(path.join(profile, "startup-error.log"), String(reason?.stack || reason).slice(0, 2400));
    app.exit(1);
  }
  dialog.showErrorBox = (title, body) => stop(title + "\n" + body);
  process.on("unhandledRejection", stop);
  app.on("browser-window-created", (_, win) => {
    win.show = win.showInactive = () => {};
    win.webContents.setBackgroundThrottling(false);
  });
  for (const [key, folder] of Object.entries({
    appData: path.join(profile, "app-data"), userData: profile, sessionData: path.join(profile, "session"),
  })) {
    assert(path.isAbsolute(folder));
    fs.mkdirSync(folder, { recursive: true });
    app.setPath(key, folder);
  }
  app.setAppPath(root);
  app.setVersion(require(path.join(root, "package.json")).version);
  Object.defineProperty(app, "isPackaged", { value: true });
  globalThis.fetch = async () => { throw Error("Network disabled before test setup."); };
  try { require(path.join(root, "electron/main.cjs")); } catch (error) { stop(error); }
} else {
  run().catch(error => { console.error(error); process.exitCode = 1; });
}

function examples(folder) {
  const manifest = JSON.parse(fs.readFileSync(path.join(folder, "expected.json"), "utf8"));
  return ["A Daily Signals.pdf", "B Monthly Signals.pdf"].map(name => {
    const file = path.join(folder, name);
    const id = createHash("sha256").update(fs.readFileSync(file)).digest("hex");
    const fixture = manifest[id];
    assert.equal(fixture.name, name);
    for (const block of ["method", "result"]) assert(fixture.blocks.some(b => b.id === block));
    return { id, file, fixture };
  });
}

function mockPi(papers, report) {
  const content = m => Array.isArray(m.content) ? m.content.map(p => p.text || "").join(" ") : String(m.content || "");
  function response(messages) {
    const user = messages.findLastIndex(m => m.role === "user");
    const question = content(messages[user]);
    const turn = ["对照方法", "生成初稿", "修订草稿"].findIndex(prefix => question.includes(prefix));
    assert(turn >= 0, "Unknown synthetic question");
    const outputs = messages.slice(user + 1)
      .filter(m => m.role === "tool" || m.role === "toolResult" || m.tool_call_id)
      .map(m => JSON.parse(content(m).trim().split("\n").at(-1)));
    const call = (name, args) => ({ name, arguments: JSON.stringify(args) });
    const record = (operation, extra = {}) => report.pi.push({ turn: turn + 1, operation, ...extra });
    if (turn === 0 && !outputs.length) {
      record("read_research_skill");
      return call("read_research_skill", { name: "literature-comparison-notes" });
    }
    const search = outputs.find(o => o.papers);
    if (!search) {
      assert.equal(outputs.length, turn === 0 ? 1 : 0);
      record("search_library");
      return call("search_library", { query: "Signals" });
    }
    const reads = outputs.filter(o => o.paper).map(o => o.paper);
    const wanted = turn === 2 ? "result" : "method";
    if (reads.length < papers.length) {
      const paper = search.papers.find(p => p.id === papers[reads.length].id);
      assert(paper, "Missing synthetic library search hit");
      record("read_current_paper", { study: reads.length ? "B" : "A", block: wanted });
      return call("read_current_paper", { paperId: paper.id, query: turn === 2 ? "Out-of-sample slope" : "ordinary least squares" });
    }
    // Two real, same-name blocks from different papers. The other markers point to
    // a real but unread block and to a nonexistent block. Never accept either.
    const valid = reads.map((paper, index) => {
      const expected = papers[index];
      assert.equal(paper.id, expected.id);
      assert.equal(paper.blocks.length, 1);
      const [block] = paper.blocks;
      assert.equal(block.id, wanted);
      assert.equal(block.text, expected.fixture.blocks.find(b => b.id === wanted).text);
      assert.equal(block.referenceId, paper.id + "::" + wanted);
      return "《" + paper.title + "》[引用:" + block.referenceId + "]";
    });
    const refs = valid.join("、") + "。未读块[引用:" + reads[0].id + "::" + (turn === 2 ? "test" : "result") +
      "]，无效块[引用:" + reads[1].id + "::unknown]。";
    if (turn !== 0) {
      const doc = outputs.find(o => o.document);
      if (!doc) {
        record("create_document");
        const markdown = (turn === 1 ? "初稿讨论预测期限。" : "修订稿核对样本外斜率。") + "\n\n" + refs;
        return call("create_document", { title: "信号预测对照", markdown });
      }
      assert.equal(doc.saved, false);
      assert.equal(doc.document.title, "信号预测对照");
    }
    record("reply");
    return turn === 0 ? "预测期限不同。" + refs : "草稿等待预览。";
  }
  return http.createServer(async (req, res) => {
    try {
      assert(req.method === "POST" && req.url === "/v1/chat/completions");
      let raw = "";
      for await (const bytes of req) raw += bytes;
      const answer = response(JSON.parse(raw).messages);
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      const chunk = (delta, finish_reason = null) => res.write("data: " + JSON.stringify({
        id: "local", object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason }],
      }) + "\n\n");
      if (typeof answer === "string") {
        chunk({ content: answer });
        chunk({}, "stop");
      } else {
        chunk({ role: "assistant", tool_calls: [{ index: 0, id: randomUUID(), type: "function", function: answer }] });
        chunk({}, "tool_calls");
      }
      res.end("data: [DONE]\n\n");
    } catch (error) {
      report.serverError = error.stack;
      res.writeHead(400);
      res.end("Unexpected synthetic trial request");
    }
  });
}

// Playwright runs this in the launched Electron main process. Only change the
// model endpoint inside the Pi worker init message, never the return values.
function routePi({ app, BrowserWindow }, { port, profile, source }) {
  if (app.getPath("userData") !== profile) throw Error("Expected a freshly created test profile.");
  if (source && !app.getPath("appData").startsWith(profile)) throw Error("appData was not isolated.");
  for (const win of BrowserWindow.getAllWindows()) {
    if (source && win.isVisible()) throw Error("Unexpected visible test window.");
    win.hide();
    win.webContents.setBackgroundThrottling(false);
  }
  const { Worker } = process.getBuiltinModule("node:worker_threads");
  const send = Worker.prototype.postMessage;
  globalThis.studyWorkerStarts = 0;
  Worker.prototype.postMessage = function (message, ...rest) {
    if (message?.type === "init" && message.service) {
      if (message.service.apiKey !== "synthetic-pi") throw Error("Test settings missing.");
      globalThis.studyWorkerStarts++;
      message = { ...message, service: { ...message.service, baseUrl: "http://127.0.0.1:" + port + "/v1" } };
    }
    return send.call(this, message, ...rest);
  };
}

async function run() {
  const { _electron } = require("playwright");
  const { installTransport, readStats } = require("./study-transport.cjs");
  const [root, studies, out, packaged] = process.argv.slice(2).map(arg => path.resolve(arg));
  assert(root && studies && out, "Specify checkout, generated studies, reports directory and optionally packaged exe");
  if (packaged) assert.equal(path.basename(packaged),"Pianpian.exe");
  const papers = examples(studies);
  fs.mkdirSync(out, { recursive: true });
  const dir = fs.mkdtempSync(path.join(out, "trial-"));
  const profile = path.join(dir, "profile");
  fs.mkdirSync(profile);
  const report = { ok: false, mode: packaged ? "packaged" : "source+dist", simulation: "MinerU ZIP and loopback Pi SSE", pi: [], checks: [], errors: [] };
  const mark = text => { report.checks.push(text); console.log(text); };
  const server = mockPi(papers, report);
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  let electron, page;
  try {
    electron = await _electron.launch({
      ...(packaged ? {executablePath: packaged} : {executablePath: require("electron")}),
      args: [...(packaged ? [] : [__filename]), "--force-device-scale-factor=1", "--disable-background-networking", "--disable-backgrounding-occluded-windows",
        "--disable-renderer-backgrounding", "--disable-component-update", "--user-data-dir=" + profile],
      cwd: root,
      env: { ...process.env, PP_CHAT_TRIAL: JSON.stringify({ root, profile }),
        PI_CODING_AGENT_DIR: path.join(profile, "pi"), NO_PROXY: "127.0.0.1,localhost" },
    });
    page = await electron.firstWindow({ timeout: 12000 });
    await electron.evaluate(routePi, { port: server.address().port, profile, source: !packaged });
    await installTransport(electron, Object.fromEntries(papers.map(p => [p.id, p.fixture])));
    report.version = await electron.evaluate(({ app }) => app.getVersion());
    page.setDefaultTimeout(20000);
    page.on("pageerror", e => report.errors.push(e.message));
    const capture = async name => {
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const image = await electron.evaluate(async ({ BrowserWindow }) => {
        const contents = BrowserWindow.getAllWindows()[0].webContents;
        // A permanently hidden window can still have its previous compositor frame.
        await contents.capturePage(undefined, { stayHidden: true });
        contents.invalidate();
        await new Promise(resolve => setTimeout(resolve, 200));
        return (await contents.capturePage(undefined, { stayHidden: true })).toPNG().toString("base64");
      });
      fs.writeFileSync(path.join(dir, name + ".png"), Buffer.from(image, "base64"));
    };
    const button = name => page.getByRole("button", { name, exact: true });
    const click = name => button(name).click();
    const notebook = page.locator(".pp-notebook");
    const items = notebook.locator(".pp-note-item");
    const proposal = notebook.locator(".pp-note-proposal");
    const entries = () => page.evaluate(() => {
      const data = JSON.parse(localStorage.getItem("zhiyan-workbench.notebooks.v1"));
      return data.books.find(book => book.id === data.active).entries;
    });
    async function send(prompt, number) {
      await page.getByLabel("向篇篇提问").fill(prompt);
      await click("发送给篇篇");
      await page.waitForFunction(count => document.querySelector(".research-agent-error")
        || (!document.querySelector('[aria-label="停止回答"]') && document.querySelectorAll(".research-message.is-assistant").length >= count),
      number, { timeout: 45000 });
      assert.equal(await page.locator(".research-agent-error").count(), 0, "Pi returned a UI error");
      assert.equal(report.pi.filter(step => step.operation === "reply").length, number);
    }
    async function evidence(container, block) {
      const refs = container.locator(".pp-note-origin");
      assert.equal(await refs.count(), 4);
      for (const [i, { fixture }] of papers.entries()) {
        const expected = fixture.blocks.find(b => b.id === block);
        const ref = refs.nth(i);
        assert(await ref.locator("button").isEnabled());
        assert((await ref.locator("button").innerText()).includes(fixture.title + "，第 " + expected.pageNumber + " 页"));
        assert.equal(await ref.locator("blockquote").innerText(), expected.text);
        assert((await ref.innerText()).includes("已定位原文，待核对"));
      }
      for (const i of [2, 3]) {
        const ref = refs.nth(i);
        assert(await ref.locator("button").isDisabled());
        assert.equal(await ref.locator("blockquote, input").count(), 0);
        assert((await ref.innerText()).includes("未能核实出处"));
      }
      // Revision review also shows the old paragraphs. Only inspect the newest
      // proposed text here; its two bad markers must survive independently.
      const visible = await container.locator(".markdown-content").last().innerText();
      assert.equal(visible.split("〔引用待核对〕").length - 1, 2);
      assert(!visible.includes("[引用:") && !papers.some(p => visible.includes(p.id)));
      (report.evidence ??= []).push({ block, located: 2, unverified: 2, verified: 0 });
    }
    await page.waitForSelector(".workspace-shell");
    assert.equal(await page.locator(".paper-row").count(), 0);
    await page.evaluate(() => window.zhiyan.invoke("zhiyan:settings:save", {
      aiProvider: "deepseek", deepseek: { apiKey: "synthetic-pi" }, mineru: { apiKey: "synthetic-parser" },
    }));
    await page.reload();
    for (const paper of papers) {
      await page.locator(".import-button input").setInputFiles(paper.file);
      await page.waitForFunction(id => JSON.parse(localStorage.getItem("zhiyan-workbench.papers.v1") || "[]")
        .some(p => p.id === id && p.parseStatus === "ready"), paper.id, { timeout: 45000 });
    }
    mark("Imported A and B through the desktop file input.");
    await click("问问篇篇");
    await send("对照方法，分别引用 Daily Signals 与 Monthly Signals 的方法。", 1);
    assert.equal(await page.locator(".research-inline-citation").count(), 2);
    const answer = await page.locator(".research-message.is-assistant .research-message-content").last().innerText();
    report.rawChatMarker = papers.some(paper => answer.includes(paper.id));
    assert.equal(report.rawChatMarker,false);
    assert(answer.includes("引用待核对"));
    await button("加入笔记").scrollIntoViewIfNeeded();
    await capture("01-chat");
    await click("加入笔记");
    await items.first().waitFor();
    await evidence(items.first(), "method");
    const manual = "我先检查预测期与样本定义，再判断能否合并。";
    await click("写备注");
    await page.getByLabel("第 2 段正文").fill(manual);
    await click("完成编辑");
    const initial = await entries();
    assert.equal(initial[1].kind, "personal");
    assert.equal(initial[1].text, manual);
    await capture("02-answer-notes");
    await click("关闭研究笔记");
    mark("Two valid method citations with separate source pages, one unread and one fabricated ID; invalid references stayed disabled.");
    await send("生成初稿，整理两篇研究的方法与期限。", 2);
    const preview = async () => {
      await button("预览研究笔记").last().click();
      await proposal.waitFor();
      assert((await proposal.innerText()).includes("尚未写入"));
    };
    await preview();
    await evidence(proposal, "method");
    assert.deepEqual(await entries(), initial);
    await capture("03-proposal");
    await click("追加到当前笔记");
    await click("编辑第 3 段");
    const edited = "手改稿，保留预测时点这项判断。";
    await page.getByLabel("第 3 段正文").fill(edited);
    await click("完成编辑");
    await click("关闭研究笔记");
    // Keep both a handwritten revision and an unedited copy of the same draft.
    await preview();
    assert.equal(await button("替换未编辑的模型段落").count(), 0);
    await click("追加到当前笔记");
    const before = await entries();
    assert.equal(before[2].text, edited);
    assert(before[2].edited && before[3].text.includes("初稿讨论预测期限"));
    await click("关闭研究笔记");
    mark("create_document remained a proposal until explicitly appended. Hand-edited inference protected.");
    await send("修订草稿，改成核对两篇研究的样本外斜率。", 3);
    await preview();
    assert((await proposal.innerText()).includes("可替换的 1 段"));
    assert((await proposal.innerText()).includes("初稿讨论预测期限"));
    assert((await proposal.innerText()).includes("修订稿核对样本外斜率"));
    await evidence(proposal, "result");
    assert.deepEqual(await entries(), before);
    await capture("04-revision-review");
    await click("替换未编辑的模型段落");
    const final = await entries();
    assert.equal(final.length, 4);
    assert.deepEqual(final.slice(0, 3), before.slice(0, 3));
    assert(final[3].text.includes("修订稿核对样本外斜率"));
    assert.equal(await proposal.count(), 0);
    await evidence(items.last(), "result");
    await click("关闭研究笔记");
    await click("返回文献库");
    await page.reload();
    await click("研究笔记");
    await items.last().waitFor();
    assert.deepEqual(await entries(), final);
    assert((await items.nth(1).innerText()).includes(manual));
    assert((await items.nth(2).innerText()).includes(edited));
    await evidence(items.last(), "result");
    await capture("05-persisted");
    mark("Only the untouched same-title draft changed. Answer, personal remark, edited draft and revised citations persisted after reload.");
    await items.last().locator(".pp-note-link").first().click();
    const highlighted = '.pdf-page-stage[data-page-number="2"] #pdf-block-result.is-active';
    await page.waitForFunction(selector => {
      const block = document.querySelector(selector);
      const rect = block?.getBoundingClientRect();
      return rect && rect.width > 0 && rect.bottom > 0 && rect.top < innerHeight
        && block.closest(".pdf-page-stage").querySelector("canvas")?.width > 1;
    }, highlighted);
    assert.equal(await page.locator(".reader-title strong").innerText(), papers[0].fixture.title);
    await capture("06-source");
    mark("The result reference opened Daily Signals, PDF p.2, with a visible active result block.");
    report.stats = await readStats(electron);
    report.workers = await electron.evaluate(() => globalThis.studyWorkerStarts);
    assert(report.workers > 0);
    assert.equal(report.stats.blocked, 0);
    assert.equal(report.stats.mineru.parsed, 2);
    assert.equal(report.pi.filter(s => s.operation === "create_document").length, 2);
    assert.deepEqual(report.errors, []);
    assert(!report.serverError);
    report.ok = true;
  } catch (error) {
    report.failure = error.stack;
    if (page) {
      report.lastView = await page.locator("body").innerText({ timeout: 1500 }).then(t => t.slice(-1200)).catch(() => null);
      await page.screenshot({ path: path.join(dir, "failure.png"), timeout: 3000 }).catch(() => {});
    }
    if (electron) {
      report.stats = await readStats(electron).catch(() => null);
      report.workers = await electron.evaluate(() => globalThis.studyWorkerStarts).catch(() => null);
    }
    throw error;
  } finally {
    fs.writeFileSync(path.join(dir, "report.json"), JSON.stringify(report, null, 2));
    console.log("Report", path.join(dir, "report.json"));
    try { await electron?.close(); }
    finally {
      server.close();
      server.closeAllConnections();
    }
  }
}
