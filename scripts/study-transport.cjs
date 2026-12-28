// Acceptance only. This module runs in the test process and is not packaged.
// No bridge replacement: real uploads, ZIP parsing, state transitions, storage,
// prompt construction, SSE decoding and rendering still belong to the app.
const { createHash } = require("node:crypto");
const { crc32, deflateRawSync } = require("node:zlib");

// One synthetic MinerU content_list.json per uploaded specimen.
function parserArchive(blocks) {
  const name = Buffer.from("content_list.json");
  const raw = Buffer.from(JSON.stringify(blocks.map(block => ({
    type: block.kind === "paragraph" ? "text" : block.kind,
    page_idx: block.pageNumber - 1, text: block.text,
    bbox: block.bbox?.map(value => value * 1000),
  }))));
  const data = deflateRawSync(raw);
  const header = Buffer.alloc(30);
  header.writeUInt32LE(0x04034b50);
  header.writeUInt16LE(20, 4);
  header.writeUInt16LE(8, 8);
  header.writeUInt16LE(33, 12);
  header.writeUInt32LE(crc32(raw), 14);
  header.writeUInt32LE(data.length, 18);
  header.writeUInt32LE(raw.length, 22);
  header.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50);
  central.writeUInt16LE(20, 4);
  header.copy(central, 6, 4);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + name.length, 12);
  end.writeUInt32LE(header.length + name.length + data.length, 16);
  return Buffer.concat([header, name, data, central, name, end]);
}

// Playwright serializes this function into the already launched Electron main
// process. Keep every dependency in its argument or inside the function.
async function attach({ app, session }, fixtures) {
  if (globalThis.studyTransportStats) throw Error("Study transport already installed.");
  const stats = globalThis.studyTransportStats = {
    mineru: { starts: 0, uploads: 0, polls: 0, downloads: 0, parsed: 0 },
    counts: {}, model: [], modelCalls: 0, blocked: 0,
  };
  const reject = () => {
    stats.blocked++;
    throw Error("Unexpected outbound request in isolated acceptance.");
  };
  globalThis.fetch = reject;
  for (const builtin of ["node:http", "node:https"]) {
    const network = process.getBuiltinModule(builtin);
    network.request = network.get = reject;
  }
  await app.whenReady();
  session.defaultSession.webRequest.onBeforeRequest({
    urls: ["http://*/*", "https://*/*", "ws://*/*", "wss://*/*"],
  }, (_details, callback) => { stats.blocked++; callback({ cancel: true }); });

  const crypto = process.getBuiltinModule("node:crypto");
  const hash = data => crypto.createHash("sha256").update(data).digest("hex");
  const path = process.getBuiltinModule("node:path");
  const load = process.getBuiltinModule("node:module").createRequire(path.join(app.getAppPath(), "package.json"));
  const cached = Object.values(load.cache).filter(m => /[\\/]electron[\\/]mineru\.cjs$/.test(m.filename));
  const mineru = cached.length === 1 ? cached[0].exports : load("./electron/mineru.cjs");
  const extract = mineru.extractResultZip;
  // The production parser hashes block contents. For the deliberate cross-paper
  // collision test, substitute only logical labels after real ZIP decoding.
  mineru.extractResultZip = bytes => {
    const fixture = fixtures.find(f => f.zipHash === hash(bytes));
    if (!fixture) return reject();
    const output = extract(bytes);
    if (output.result.blocks.length !== fixture.ids.length) throw Error("Unexpected study block count.");
    output.result.blocks.forEach((block, i) => { block.id = fixture.ids[i]; });
    output.result.title = fixture.title;
    stats.mineru.parsed++;
    return output;
  };

  function parser(url, method, init) {
    const response = data => Response.json({ code: 0, data });
    if (method === "POST" && url.pathname === "/api/v4/file-urls/batch") {
      const file = JSON.parse(init.body).files[0].name;
      const fixture = fixtures.find(f => file.split(".")[0] === f.hash.slice(0, 12));
      if (!fixture) return reject();
      stats.mineru.starts++;
      return response({ batch_id: fixture.hash, file_urls: [`https://mineru.net/fixture/${fixture.hash}`] });
    }
    const id = url.pathname.split("/").pop();
    const f = fixtures.find(item => item.hash === id);
    if (!f) return reject();
    if (method === "PUT" && url.pathname === `/fixture/${id}` && hash(init.body) === id) {
      stats.mineru.uploads++;
      return new Response(null, { status: 200 });
    }
    if (method === "GET" && url.pathname === `/api/v4/extract-results/batch/${id}`) {
      stats.mineru.polls++;
      return response({ batch_id: id, extract_result: [
        { state: "done", full_zip_url: `https://mineru.net/zip/${id}` },
      ] });
    }
    if (method === "GET" && url.pathname === `/zip/${id}`) {
      stats.mineru.downloads++;
      return new Response(Buffer.from(f.bytes, "base64"));
    }
    return reject();
  }

  // Only quote text received in the current prompt. The corpus is used for
  // upload identification, not to fill omitted dimensions or missing blocks.
  function compare({ blocks, dimensions, paperId, question }) {
    const facts = [];
    for (const { id, sourceId, text } of blocks) {
      const add = (dimension, statement, value, extra) => {
        if (dimensions.includes(dimension)) facts.push({
          paperId, dimension, ...(sourceId ? {sourceId} : {blockId:id,quote:text}), statement, value, ...extra,
        });
      };
      if (/US equities/.test(text)) add("研究对象", "考察美国股票。", "美国股票");
      if (/Japanese equities/.test(text)) add("研究对象", "考察日本股票。", "日本股票");
      if (/2010 to 2019/.test(text)) add("样本与时间", "样本期为 2010 至 2019 年。", "2010–2019");
      if (/ordinary least squares/i.test(text)) add("方法", "采用普通最小二乘法估计。", "OLS");
      if (/news sentiment/i.test(text)) add("数据来源", "新闻情感信号。", "新闻情感");
      if (/next-(day|month) returns/.test(text)) {
        const horizon = text.includes("next-day") ? "次日收益" : "次月收益";
        add("研究问题", `研究新闻情感与${horizon}之间的关联。`, horizon);
        add("预测目标与期限", `预测${horizon}。`, horizon);
      }
      if (/before the close/.test(text)) add("信息可用时间", "收盘前信号已可得。", "收盘前");
      if (/at month end/.test(text)) add("信息可用时间", "月末得到聚合信号。", "月末");
      if (/slope with a two-sided t-test at 5%/.test(text)) {
        add("指标", "比较估计斜率。", "斜率");
        add("检验条件", "使用 5% 水平的双侧 t 检验。", "双侧 t 检验 5%");
      }
      if (/test sample: 2018 to 2019/.test(text)) {
        add("样本外验证", "附录将 2018 至 2019 年列为测试样本。", "2018–2019");
      } else if (/2018 and 2019 as a held-out/.test(text)) {
        add("样本外验证", "2018 至 2019 年为留出测试期。", "2018–2019");
      } else if (/a held-out sample/.test(text)) add("样本外验证", "使用留出样本。", "留出样本");
      if (/significantly (positive|negative)/.test(text)) {
        const positive = text.includes("significantly positive");
        const result = positive ? "显著正相关" : "显著负相关";
        add("结论", `样本外${result}。`, result, { direction: positive ? "positive" : "negative" });
      }
      if (/positive but statistically inconclusive/.test(text)) {
        add("结论", "方向为正，证据不足以确定显著性。", "不确定", { direction: "uncertain" });
      }
      if (/excludes delisted stocks/.test(text)) add("局限", "排除退市股票，存在幸存者偏差的可能。", "幸存者偏差");
      if (/extend the method of Daily Signals/.test(text)) {
        add("方法来源", "将 Daily Signals 的方法拓展至日本股票。", "方法扩展",
          { lineage: { title: "Daily Signals", relation: "extends" } });
      }
      if (/abstract reviews news sentiment in emerging markets/.test(text)) {
        add("研究对象", "摘要讨论新兴市场的新闻情感。", "新兴市场");
      }
      if (typeof question === "string" && /样本外|留出/.test(question) && /test sample: 2018 to 2019/.test(text)) {
        for (const field of dimensions.filter(k => /测试期|留出期/.test(k))) add(field, "测试期为 2018 至 2019 年。", "2018–2019");
      }
    }
    return { facts, missing: [] };
  }

  function reply(body) {
    const system = body.messages?.[0]?.content;
    const prompt = body.messages?.[1]?.content;
    if (!body.stream || typeof system !== "string" || typeof prompt !== "string") return reject();
    const log = (operation, data = {}) => {
      stats.modelCalls++;
      stats.counts[operation] = (stats.counts[operation] ?? 0) + 1;
      stats.model.push({ operation, ...data });
    };
    const identify = title => fixtures.find(f => f.title === title)?.label ?? "other";
    if (system.includes("科研证据摘录员")) {
      const request = JSON.parse(prompt);
      const output = compare(request);
      log("comparison", { study: identify(request.title), hasQuestion: Boolean(request.question?.trim()),
        blockCount: request.blocks.length, facts: output.facts.length });
      return JSON.stringify(output);
    }
    if (system.includes("论文知识库助手")) {
      const blocks = [...prompt.matchAll(/^\[([^|]+?) \| 第.+?页 \| .+?\] (.+)$/gm)];
      const topic = blocks.find(row => /news sentiment/i.test(row[2]));
      const anchor = topic ?? blocks[0];
      const title = prompt.match(/^论文标题：(.+)$/m)?.[1];
      log("wiki-knowledge", { study: identify(title), blockCount: blocks.length });
      return JSON.stringify({ entries: anchor ? [{
        kind: "concept", title: topic ? "News sentiment" : "Research design",
        statement: topic ? "研究中的新闻情感信号。" : "研究设计与衡量方法。",
        anchorBlockIds: [anchor[1]],
      }] : [] });
    }
    if (system.includes('"terms"') && prompt.startsWith("当前段落：")) {
      log("vocabulary");
      const term = prompt.match(/news sentiment/i)?.[0] ?? prompt.match(/\b[A-Za-z]{4,}/)?.[0];
      return JSON.stringify({ overview: "关注变量的测量。", terms: term ? [{ term, translation: /news/i.test(term) ? "新闻情感" : "文中术语" }] : [] });
    }
    if (system.includes("理解选中的段落")) {
      log("insight");
      return JSON.stringify({ summary: "本段交代分析口径。", role: "为核对研究方法提供原文。" });
    }
    if (system.includes("待翻译内容")) {
      log("translate");
      const text = prompt.split("待翻译内容：").pop();
      if (/next-day returns/.test(text)) return "收盘前可得的新闻情感用于预测次日收益。";
      if (/next-month returns/.test(text)) return "月末可得的新闻情感用于预测次月收益。";
      return "请对照当前段落的研究条件。";
    }
    if (system.includes("解释选中段落")) {
      log("explain");
      return "请先核对信息可用时间，再判断收益预测期限。";
    }
    return reject();
  }

  globalThis.fetch = async (target, init = {}) => {
    if (init.signal?.aborted) throw new DOMException("Cancelled", "AbortError");
    const url = new URL(target);
    if (url.origin === "https://mineru.net") return parser(url, init.method, init);
    if (init.method === "POST" && [
      "https://api.deepseek.com/chat/completions", "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions",
    ].includes(url.href)) {
      const text = reply(JSON.parse(init.body));
      const split = Math.floor(text.length / 2);
      const frames = [text.slice(0, split), text.slice(split)].map(content =>
        `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`);
      return new Response(frames.join("") + "data: [DONE]\n\n", { headers: { "Content-Type": "text/event-stream" } });
    }
    return reject();
  };
}

async function installTransport(app, corpus) {
  const fixtures = Object.entries(corpus).map(([hash, item], index) => {
    const bytes = parserArchive(item.blocks);
    return {
      hash, title: item.title, ids: item.blocks.map(block => block.id),
      label: /^[ABDE] /.test(item.name) ? item.name[0] : `sample-${index + 1}`,
      zipHash: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.toString("base64"),
    };
  });
  await app.evaluate(attach, fixtures);
}

async function readStats(app) {
  return app.evaluate(() => globalThis.studyTransportStats);
}

module.exports = { installTransport, readStats };
