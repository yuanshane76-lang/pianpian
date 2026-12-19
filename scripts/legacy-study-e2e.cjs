/* Offline desktop comparison against the 0.6.1 worktree. Input paths must
 * point to generated studies and a built source checkout. Never reads the
 * current desktop profile. Each run writes into a fresh directory.
 *
 * node scripts/legacy-study-e2e.cjs seed <old-root> <studies> <new-run> <electron.exe>
 * node scripts/legacy-study-e2e.cjs verify <root> <studies> <new-run> <electron.exe> <seed-run>
 *
 * Run the original legacy renderer first, then use PP_TEST_REPAIRED_PI=1
 * for a second seed only if the bundled tool schema prevents the first turn.
 * That second run loads this checkout's Pi adapter, leaving the actual
 * legacy library, app UI, conversations, tools and document files untouched.
 * Do not use real profiles. Reports record script actions and elapsed time,
 * never an estimate of time saved by human readers.
 */
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { randomUUID, createHash } = require("node:crypto");

const read = file => JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
const save = (file, data) => fs.writeFileSync(file, JSON.stringify(data, null, 2));
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const papersKey = "zhiyan-workbench.papers.v1";
const wikiKey = "zhiyan-workbench.library-wiki.v1";
const wordsKey = "zhiyan-workbench.wordbook.v1";
const trialTag = "generated-study-data-only-v1";

function studyFiles(studies) {
  const entries = Object.entries(read(path.join(studies, "expected.json")));
  const ids = {};
  const studiesById = {};
  for (const letter of "ABDE") {
    const [id, paper] = entries.find(([,value]) => value.name.startsWith(letter + " "));
    assert.equal(path.basename(paper.name), paper.name);
    assert.equal(sha(fs.readFileSync(path.join(studies, paper.name))), id);
    ids[letter] = id;
    studiesById[id] = paper;
  }
  const [meta] = read(path.join(studies, "references.json"));
  assert.equal(meta.title, "Sentiment Evidence Register");
  return { ids, studiesById, meta };
}

function installOfflineDesktop() {
  const { app, ipcMain, dialog } = require("electron");
  const { root, studies, run, profile, mode } = JSON.parse(process.env.PP_STUDY_TEST);
  const { ids, studiesById, meta } = studyFiles(studies);
  assert.equal(read(path.join(run,"run.json")).type, trialTag);
  assert.equal(profile, path.join(run, "profile"));
  app.setPath("userData", profile);
  app.setPath("sessionData", path.join(profile, "session"));
  Object.defineProperty(app, "isPackaged", { value:true });
  app.on("browser-window-created", (_, win) => {
    win.show = () => {};
    win.webContents.setBackgroundThrottling(false);
  });
  const service = name => require(path.join(root, "electron", name + ".cjs"));
  const documents = service("document-store").createDocumentStore({ rootDirectory:path.join(profile, "documents") });
  const stats = globalThis.studyStats = { imports:[], direct:[], publicSearch:[], localModel:[], rejected:[], saves:0 };
  const register = ipcMain.handle.bind(ipcMain);
  ipcMain.handle = (name, handler) => register(name,async (...args) => {
    if (name === "zhiyan:mineru:start") {
      const id = args[1];
      assert(studiesById[id]);
      stats.imports.push(studiesById[id].name);
      const batchId = "local-study-" + id;
      await documents.saveParse(id, { ...studiesById[id], layoutVersion:3, resultBatchId:batchId });
      await documents.saveTask(id, { state:"done",batchId,resultBatchId:batchId, progress:1 });
      return {batchId};
    }
    if (name === "zhiyan:mineru:status") {
      const task = await documents.loadTask(args[1]);
      return { ...task, result:await documents.loadParse(args[1]) };
    }
    return handler(...args);
  });
  dialog.showSaveDialog = async () => {
    stats.saves++;
    return { canceled:false, filePath:path.join(run,"legacy-note.md") };
  };
  const json = value => new Response(JSON.stringify(value),{headers:{"content-type":"application/json"}});
  const nativeFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    const target = new URL(url.url || String(url));
    if (target.hostname === "127.0.0.1" && target.port === String(server.address()?.port)) {
      return nativeFetch(url, options);
    }
    if (target.hostname === "api.crossref.org") {
      stats.publicSearch.push("crossref");
      return json({message:{items:[{ title:[meta.title],DOI:meta.doi,author:[{given:"Example",family:"C"}],
        published:{"date-parts":[[meta.year]]},URL:"https://doi.org/"+meta.doi }]}});
    }
    if (target.hostname === "export.arxiv.org") {
      stats.publicSearch.push("arxiv");
      return new Response('<feed xmlns="http://www.w3.org/2005/Atom"></feed>');
    }
    if (target.pathname.endsWith("/chat/completions")) {
      const instruction = JSON.parse(options?.body || await url.text()).messages[0].content;
      const isWiki = instruction.includes("中文论文知识库助手");
      if (!isWiki && !instruction.includes("学术搭配")) throw Error("Unexpected mock operation");
      stats.direct.push(isWiki ? "wiki" : "vocabulary");
      const content = JSON.stringify(isWiki ? { entries:[
        {kind:"method",title:"普通最小二乘法",statement:"拟合情感信号与后续收益的关系。",anchorBlockIds:["method"]},
        {kind:"concept",title:"留出样本",statement:"在留出的时间窗上评估模型。",anchorBlockIds:["test"]},
      ] } : { overview:"理解预测变量。", terms:[{term:"sentiment",translation:"情感",definition:"新闻的情绪倾向。"}] });
      return new Response("data: "+JSON.stringify({choices:[{delta:{content},finish_reason:"stop"}]})+"\n\ndata: [DONE]\n\n",
        {headers:{"content-type":"text/event-stream"}});
    }
    stats.rejected.push(target.hostname);
    throw Error("No external requests in this synthetic trial");
  };

  // The packaged Pi worker receives only the loopback address. Actual skills,
  // library readers, consent prompts, history writes and file export remain live.
  const server = require("node:http").createServer((req, res) => {
    let raw = "";
    req.on("data", part => {raw += part;});
    req.on("end",() => {
      const messages=JSON.parse(raw).messages;
      const user=messages.findLastIndex(m=>m.role==="user");
      const content=m=>Array.isArray(m.content) ? m.content.map(p=>p.text||"").join(" ") : String(m.content||"");
      const question=content(messages[user]);
      const tools=messages.slice(user+1).filter(m=>m.role==="tool" || m.role==="toolResult" || m.tool_call_id);
      const toolData=tools.flatMap(m=>{try{return [JSON.parse(content(m).split("\n").at(-1))];}catch{return [];}});
      const search=toolData.find(t=>t.papers?.length);
      const call=(name,args)=>({name,arguments:JSON.stringify(args)});
      const adding=question.includes("元数据");
      const later=question.includes("增补");
      const selected=later ? "ABDE" : "AB";
      const reads=toolData.filter(t=>t.paper?.blocks?.length).map(t=>t.paper);
      const note=reads.map(paper => {
        const lines=paper.blocks.filter(b=>["method","result"].includes(b.id)).map(b=>
          "第 "+b.pageNumber+" 页 / "+b.id+" · "+b.text);
        return "## "+paper.title+"\n\n"+lines.join("\n\n");
      }).join("\n\n");
      const synthesized="# 新闻情感与收益预测 · 合成材料对照\n\n"+note+
        "\n\nC 仅有书目，不提供实证证据。A 和 B 的预测期不同，不能视为直接冲突。"+
        (later ? "A 和 D 的符号相反，需复核同条件分歧。E 是跨市场的方法扩展。" : "");
      const plan=adding ? [
        call("search_literature",{query:meta.title,limit:2}),
        call("add_paper_to_library",{candidateId:search?.papers?.[0]?.candidateId||"missing"}),
      ] : [
        call("read_research_skill",{name:"literature-comparison-notes"}),
        call("search_library",{query:"Signals"}),
        ...[...selected].map(k=>call("read_current_paper",{paperId:search?.papers?.find(p=>p.id===ids[k])?.id || "missing"})),
        ...(later?[call("create_document",{title:"新闻情感对照", markdown:synthesized})]:[]),
      ];
      const tool=plan[tools.length];
      const refs=reads.map(p=>p.title+"[引用:"+p.id+"::method][引用:"+p.id+"::result]").join("；");
      const answer=adding?"已保存书目条目。":refs+"。A 与 B 的预测期限不同。"+
        (later?"A 与 D 存在待核查的分歧，E 扩展到另一市场。":"先分开核对。");
      stats.localModel.push({step:adding?"metadata":later?"extend":"compare",operation:tool?.name || "reply",documents:reads.map(p=>p.title)});
      res.writeHead(200,{"Content-Type":"text/event-stream"});
      function chunk(delta,finish_reason=null) {
        res.write("data: "+JSON.stringify({id:"local",object:"chat.completion.chunk",choices:[{index:0,delta,finish_reason}]})+"\n\n");
      }
      if (tool) {
        chunk({ role:"assistant", tool_calls:[{index:0,id:randomUUID(),type:"function",function:tool}] });
        chunk({},"tool_calls");
      } else { chunk({content:answer});chunk({},"stop"); }
      res.end("data: [DONE]\n\n");
    });
  });
  server.listen(0,"127.0.0.1");
  app.once("before-quit",()=>server.close());
  const pi=service("pi-agent");
  const create=process.env.PP_TEST_REPAIRED_PI === "1"
    ? require("../electron/pi-agent.cjs").createPiSession : pi.createPiSession;
  pi.createPiSession = opts=>create({...opts,service:{...opts.service,baseUrl:"http://127.0.0.1:"+server.address().port+"/v1"}});
  app.whenReady().then(()=>{
    if (mode==="seed") {
      service("secret-store").createEncryptedSecretStore({
        filePath:path.join(profile,"service-settings.enc.json"),safeStorage:require("electron").safeStorage,
      }).write(service("settings").normalize({
        aiProvider:"deepseek",mineru:{apiKey:"synthetic-mineru-placeholder"},
        deepseek:{apiKey:"synthetic-test-placeholder",model:"synthetic"},
      }));
    }
  });
  service("main");
  assert.equal(app.getPath("userData"),profile);
}
async function inspect(page) {
  return page.evaluate(async ({papersKey,wordsKey,wikiKey})=>{
    const data=key=>JSON.parse(localStorage.getItem(key)||"[]");
    const papers=data(papersKey);
    const history=await window.zhiyan.invoke("zhiyan:agent:conversations:list",{scope:"library"});
    return { papers:papers.map(({id,title,originalId,readingPosition,recordType,doi,parseStatus,blockData})=>({
      id,title,originalId,readingPosition,recordType,doi,parseStatus,blocks:blockData?.map(b=>[b.id,b.pageNumber,b.text]),
    })).sort((a,b)=>a.id.localeCompare(b.id)), words:data(wordsKey),
      wiki:data(wikiKey), history:history.map(({id,title,messageCount})=>({id,title,messageCount})) };
  },{papersKey,wordsKey,wikiKey});
}

// Recreate only the data the workbench consumes. Chromium transient caches
// and locks do not belong in a rollback archive. Verify every copied byte.
function copyTree(source,target) {
  const stat=fs.lstatSync(source);
  if(stat.isDirectory()) {
    fs.mkdirSync(target,{recursive:true});
    for(const file of fs.readdirSync(source)) copyTree(path.join(source,file),path.join(target,file));
    return;
  }
  assert(stat.isFile());
  const bytes=fs.readFileSync(source);
  fs.writeFileSync(target,bytes,{flag:"wx"});
  assert.equal(sha(fs.readFileSync(target)),sha(bytes));
}

async function execute() {
  const { _electron } =require("playwright");
  const [mode,...args]=process.argv.slice(2);
  const [root,studies,run,executablePath,seed]=args.map(s=>path.resolve(s));
  assert(["seed","verify"].includes(mode));
  assert(fs.existsSync(path.join(root,"dist","index.html")));
  assert(!fs.existsSync(run),"Run directory must be new.");
  const version=read(path.join(root,"package.json")).version;
  const {ids,studiesById,meta}=studyFiles(studies);
  const profile=path.join(run,"profile");
  const start=Date.now();
  const report={type:trialTag,mode,version,checks:[],actions:[],errors:[],manualMinutes:null,
    repairedPiAdapter:process.env.PP_TEST_REPAIRED_PI === "1",
    scope:"Isolated desktop from built source. Local synthetic MinerU replies, Pi SSE, model and literature endpoints. No human task timing."};
  const reportFile=path.join(run,"run.json");
  fs.mkdirSync(run,{recursive:true});
  save(reportFile,report);
  if (mode==="seed") {
    fs.mkdirSync(path.join(profile,"session"),{recursive:true});
  } else {
    const prior=read(path.join(seed,"run.json"));
    assert.equal(prior.type,trialTag);assert(prior.ok);
    for (const part of ["documents","research-history","service-settings.enc.json","session/Local Storage"])
      copyTree(path.join(seed,"profile",part),path.join(profile,part));
  }
  const env={...process.env,PP_STUDY_TEST:JSON.stringify({root,studies,run,profile,mode})};
  let electron,page;
  try {
    electron=await _electron.launch({executablePath,
      args:[__filename,"--force-device-scale-factor=1","--disable-background-networking","--disable-backgrounding-occluded-windows",
        "--disable-renderer-backgrounding","--disable-component-update"],cwd:path.resolve(__dirname,".."),env,timeout:60000});
    page=await electron.firstWindow({timeout:30000});
    page.setDefaultTimeout(16000);
    page.on("pageerror",e=>report.errors.push(e.message));
    const button=name=>page.getByRole("button",{name,exact:true});
    const click=async (name,loc=button(name))=>{
      await loc.click({timeout:60000});
      report.actions.push(name);
    };
    const capture=async name=>{
      const bytes=await electron.evaluate(async ({BrowserWindow})=>
        (await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined,{stayHidden:true})).toPNG().toString("base64"));
      fs.writeFileSync(path.join(run,name+".png"),Buffer.from(bytes,"base64"));
    };
    const mark=(name)=>{
      report.checks.push(name);save(reportFile,report);console.log(name);
    };
    const upload=async letter=>{
      const id=ids[letter],fixture=studiesById[id];
      await page.locator(".import-button input").setInputFiles(path.join(studies,fixture.name));
      report.actions.push("导入 "+letter);
      await page.waitForFunction(({key,id})=>JSON.parse(localStorage.getItem(key)||"[]")
        .some(p=>p.id===id&&p.parseStatus==="ready"),{key:papersKey,id});
    };
    const send=async (question,approve=false)=>{
      await page.getByLabel("向篇篇提问").fill(question);
      report.actions.push("填写提问");
      await click("发送给篇篇");
      if(approve) await Promise.race([click("确认加入元数据"), page.getByText("重试问题",{exact:true})
        .waitFor({timeout:60000}).then(()=>{throw Error("Approval flow failed");})]);
      await page.waitForFunction(()=>!document.querySelector('[aria-label="停止回答"]'),null,{timeout:60000});
    };
    await page.waitForSelector(".workspace-shell");
    if(mode==="seed") {
      assert.equal(await page.locator(".paper-row").count(),0);
      await upload("A");await upload("B");
      mark("A and B imported separately through the original input.");
      await click("选 A",page.locator(".paper-row").filter({hasText:"Daily Signals"}));
      await click("打开阅读");
      const block=page.locator("#pdf-block-method");
      await block.waitFor();
      await block.press("Enter");
      report.actions.push("选中方法段");
      await click("学术词汇",page.getByRole("tab",{name:/学术词汇/}));
      await click("生成本段词汇");
      await click("将 sentiment 加入单词表");
      await click("下一页");
      await page.waitForFunction(({key,id})=>JSON.parse(localStorage.getItem(key)).some(p=>p.id===id&&p.readingPosition?.page===2),{key:papersKey,id:ids.A});
      await capture("01-reader");
      await click("返回文献库");
      mark("Original PDF opened at A, vocabulary collected and reading position moved to p. 2.");
      await click("问问篇篇");
      await send("加入 Sentiment Evidence Register 的元数据，不下载全文。",true);
      const old=await inspect(page);
      assert(old.papers.some(p=>p.title===meta.title&&p.recordType==="reference"&&!p.originalId));
      mark("C added via synthetic Crossref response and explicit approval.");
      await send("比较 Daily Signals 和 Monthly Signals 的期限和结果，分别引用方法和结果。");
      await page.locator(".research-inline-citation").first().waitFor();
      report.initialCitations=await page.locator(".research-inline-citation").count();
      await capture("02-compare");
      await click("返回文献库");
      await upload("D");await upload("E");
      await click("问问篇篇");
      await send("增补 Daily Signals Revisited 和 Cross-market Signals，整理阅读笔记文档，分别列出原句页码。");
      await click("保存 Markdown 文档");
      const file=path.join(run,"legacy-note.md");
      await require("node:timers/promises").setTimeout(350);
      const markdown=fs.readFileSync(file,"utf8");
      const checklist=[];
      for(const [letter,id] of Object.entries(ids)) {
        const paper=studiesById[id];
        const section=markdown.split("## "+paper.title+"\n")[1]?.split("\n## ")[0];
        for (const b of paper.blocks.filter(b=>["method","result"].includes(b.id))) {
          const expected="第 "+b.pageNumber+" 页 / "+b.id+" · "+b.text;
          checklist.push({letter,block:b.id,page:b.pageNumber,matched:Boolean(section?.includes(expected))});
        }
      }
      report.evidence=checklist;
      assert.equal(checklist.length,8);
      assert(checklist.every(x=>x.matched));
      assert(markdown.includes("仅有书目"));
      report.markdownDigest=sha(markdown);
      // Simulate the extra step of organizing the downloaded draft by hand.
      // This file lives outside the application. No legacy in-app note is claimed.
      fs.writeFileSync(path.join(run,"manual-copy.md"),markdown+"\n\n## 独立判断（脚本模拟手动补写）\n\n优先复核 A、D 的样本筛选口径；B 的预测窗口另列。仅供功能测试。\n");
      await capture("03-markdown");
      await click("返回文献库");
      mark("D and E added. Four methods and four results matched in the user-saved Markdown draft.");
      await click("打开论文知识库");
      await page.waitForFunction(({key})=>JSON.parse(localStorage.getItem(key)||"[]")
        .some(p=>Object.keys(p.occurrences||{}).length===4),{key:wikiKey});
      await capture("04-knowledge");
      await click("返回文献库");
      mark("Legacy knowledge map built in the app from all four full-text papers.");
    } else {
      await page.waitForFunction(key=>JSON.parse(localStorage.getItem(key)||"[]").filter(p=>p.parseStatus==="ready").length===4,papersKey);
      await page.waitForTimeout(800);
    }
    const snapshot=await inspect(page);
    save(path.join(run,"snapshot.json"),snapshot);
    assert.equal(snapshot.papers.length,5);
    assert.equal(snapshot.papers.find(p=>p.id===ids.A).readingPosition.page,2);
    assert.equal(snapshot.words[0].term,"sentiment");
    assert(snapshot.history.some(h=>h.messageCount>=4));
    assert(snapshot.wiki.length>0);
    if(seed) {
      const prior=read(path.join(seed,"snapshot.json"));
      const clean=JSON.parse(JSON.stringify(snapshot));
      for(const key of ["papers","words","history"]) assert.deepEqual(clean[key],prior[key],key);
      if(version===read(path.join(seed,"run.json")).version) assert.deepEqual(clean.wiki,prior.wiki);
      assert.equal(sha(fs.readFileSync(path.join(seed,"legacy-note.md"))),read(path.join(seed,"run.json")).markdownDigest);
      await capture("restored");
      mark("Library, position, wordbook, chat and saved Markdown verified against the frozen seed.");
    }
    assert.deepEqual(report.errors,[]);
    report.stats=await electron.evaluate(()=>globalThis.studyStats);
    assert.deepEqual(report.stats.rejected,[]);
    assert.equal(report.stats.imports.length,mode==="seed"?4:0);
    report.ok=true;
  } catch(e) {
    report.error=e.stack;
    if(page) {
      report.lastView=await page.locator("body").innerText({timeout:2500}).then(s=>s.slice(-1100)).catch(()=>null);
      await page.screenshot({path:path.join(run,"failure.png"),timeout:2500}).catch(()=>null);
    }
    if(electron) report.stats=await electron.evaluate(()=>globalThis.studyStats).catch(()=>null);
    throw e;
  } finally {
    await electron?.close();
    report.elapsedMs=Date.now()-start;
    save(reportFile,report);
    console.log("Report",reportFile);
  }
}
if(process.versions.electron) installOfflineDesktop();
else execute().catch(e=>{console.error(e);process.exitCode=1;});
