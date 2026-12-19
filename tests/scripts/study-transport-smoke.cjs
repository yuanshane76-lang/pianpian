// Stand-alone Electron IPC smoke check. Run after npm run build.
// node tests/scripts/study-transport-smoke.cjs <synthetic studies folder>
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const assert = require("node:assert/strict");

if (process.versions.electron) {
  const { app } = require("electron");
  const root = process.env.PP_TRANSPORT_ROOT;
  app.setAppPath(root);
  app.setPath("userData", process.env.PP_TRANSPORT_PROFILE);
  app.setPath("sessionData", path.join(process.env.PP_TRANSPORT_PROFILE, "session"));
  Object.defineProperty(app, "isPackaged", { value: true });
  globalThis.fetch = async () => { throw Error("Network disabled during startup."); };
  app.on("browser-window-created", (_, win) => win.once("show", () => win.hide()));
  require(path.join(root, "electron/main.cjs"));
} else {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}

async function main() {
  const { _electron } = require("playwright");
  const { installTransport, readStats } = require("../../scripts/study-transport.cjs");
  const root = path.resolve(process.argv[3] || path.join(__dirname, "../.."));
  const folder = path.resolve(process.argv[2]);
  const corpus = JSON.parse(fs.readFileSync(path.join(folder, "expected.json"), "utf8"));
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "pp-study-smoke-"));
  const examples = Object.values(corpus).map(item => item.name);
  assert(examples.length >= 16 && examples.every(name => name === path.basename(name)));
  async function launch() {
    const app = await _electron.launch({
      executablePath: require(require.resolve("electron", { paths: [root] })),
      args: [__filename, "--disable-background-networking", `--user-data-dir=${profile}`],
      env: { ...process.env, PP_TRANSPORT_ROOT: root, PP_TRANSPORT_PROFILE: profile },
    });
    try {
      assert.equal(await app.evaluate(({ app }) => app.getPath("userData")), profile);
      await installTransport(app, corpus);
      return app;
    } catch (error) { await app.close(); throw error; }
  }

  const first = await launch();
  const ids = [];
  try {
    const page = await first.firstWindow();
    await page.waitForSelector(".workspace-shell", { timeout: 15000 });
    await page.evaluate(() => window.zhiyan.invoke("zhiyan:settings:save", {
      aiProvider: "deepseek", deepseek: { apiKey: "synthetic-model" }, mineru: { apiKey: "synthetic-parser" },
    }));
    for (const name of examples) {
      const data = fs.readFileSync(path.join(folder, name));
      const hash = require("node:crypto").createHash("sha256").update(data).digest("hex");
      assert.equal(corpus[hash].name, name);
      const result = await page.evaluate(async ({ name, bytes }) => {
        const invoke = (channel, value) => window.zhiyan.invoke(`zhiyan:${channel}`, value);
        const { id } = await invoke("documents:save", {
          name, data: Uint8Array.from(atob(bytes), char => char.charCodeAt(0)),
        });
        await invoke("mineru:start", id);
        let status = await invoke("mineru:status", id);
        for (let i = 0; i < 3 && status.state !== "done"; i++) status = await invoke("mineru:status", id);
        if (!status.result) throw Error("No stored result for synthetic fixture.");
        const { title, blocks, layoutStatus } = status.result;
        const paper = { id, title, blockData: blocks };
        const stream = (operation, options = {}) => window.zhiyan.stream("zhiyan:ai:run", {
          operation, paper, ...options,
        }, () => {});
        if (name === "Appendix.pdf") {
          const evidence = JSON.parse(await stream("comparison", {
            dimensions: ["样本外验证", "测试期"], question: "样本外测试期是什么时间？",
            paper: { ...paper, blockData: blocks.slice(-1) },
          }));
          return { id, appendix: evidence.facts };
        }
        if (!/^[ABDE] /.test(name) && name !== "Seminar-2.pptx") return { id };
        const wiki = JSON.parse(await stream("wiki-knowledge"));
        let facts;
        if (name.endsWith(".pdf")) {
          const options = { dimensions: ["方法", "结论", "预测目标与期限", "方法来源"], question: "研究结论是否可以比较？" };
          facts = JSON.parse(await stream("comparison", options)).facts;
          if (name.startsWith("A ")) {
            const partial = JSON.parse(await stream("comparison", { ...options, paper: { ...paper, blockData: blocks.slice(0, 1) } }));
            if (partial.facts.some(row => row.dimension === "结论")) throw Error("Model replied with an unseen fact.");
            for (const operation of ["explain", "translate", "insight", "vocabulary"]) {
              const text = await stream(operation, { block: blocks[0] });
              if (!text) throw Error("Empty completion.");
              if (operation === "insight" || operation === "vocabulary") JSON.parse(text);
            }
          }
        }
        return { id, title, facts, layoutStatus, concept: wiki.entries[0].title };
      }, { name, bytes: data.toString("base64") });
      assert.equal(result.id, hash);
      ids.push(hash);
      if (name === "Appendix.pdf") {
        assert.equal(result.appendix.length, 2);
        assert(result.appendix.every(fact => fact.blockId === "test" && fact.quote === corpus[hash].blocks.at(-1).text));
        continue;
      }
      if (!/^[ABDE] /.test(name) && name !== "Seminar-2.pptx") continue;
      assert.equal(result.concept, "News sentiment");
      if (name.endsWith(".pptx")) assert.equal(result.layoutStatus, "partial");
      else {
        assert.equal(result.facts.find(row => row.dimension === "方法").blockId, "method");
        assert.equal(result.facts.find(row => row.dimension === "结论").blockId, "result");
        for (const fact of result.facts) {
          assert.equal(fact.paperId, hash);
          assert(corpus[hash].blocks.some(block => block.id === fact.blockId && block.text === fact.quote));
        }
        if (name.startsWith("E ")) assert.deepEqual(result.facts.find(row => row.dimension === "方法来源").lineage,
          { title: "Daily Signals", relation: "extends" });
      }
    }
    const stats = await readStats(first);
    assert.equal(stats.mineru.parsed, examples.length);
    assert.equal(stats.modelCalls, 15);
    assert.equal(stats.model.filter(m => m.operation === "comparison" && m.hasQuestion).length, 6);
    assert.equal(stats.blocked, 0);
    console.log(JSON.stringify(stats));
    const blocked = await first.evaluate(async () => {
      try { await globalThis.fetch("https://outbound.invalid/"); }
      catch (e) { return e.message === "Unexpected outbound request in isolated acceptance."; }
      return false;
    });
    assert(blocked && (await readStats(first)).blocked === 1);
    console.log("Unknown outbound request denied by test transport.");
  } finally { await first.close(); }
  const next = await launch();
  try {
    const page = await next.firstWindow();
    await page.waitForSelector(".workspace-shell", { timeout: 15000 });
    const restored = await page.evaluate(async ids => Promise.all(ids.map(async id => {
      const snap = await window.zhiyan.invoke("zhiyan:documents:state", id);
      return { status: snap.task.state, blocks: snap.result.blocks.map(b => b.id) };
    })), ids);
    ids.forEach((id, index) => assert.deepEqual(restored[index], { status: "done", blocks: corpus[id].blocks.map(b => b.id) }));
    const stats = await readStats(next);
    assert.equal(stats.mineru.starts + stats.modelCalls + stats.blocked, 0);
    console.log(JSON.stringify({ restored: restored.length, stats }));
  } finally { await next.close(); }
  fs.rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
}
