/* Offline desktop comparison against the 0.6.1 worktree. Input paths must
 * point to generated studies and a built source checkout. Never reads the
 * current desktop profile. Each run writes into a fresh directory.
 *
 * node scripts/legacy-study-e2e.cjs seed <old-root> <studies> <new-run> <electron.exe>
 * node scripts/legacy-study-e2e.cjs verify <root> <studies> <new-run> <electron.exe> <seed-run>
 * node scripts/legacy-study-e2e.cjs package <root> <studies> <new-run> <Pianpian.exe> <seed-run> [resume-run]
 * The package command uses the installed app's real entry point, with a
 * temporary profile. Its version must agree with <root>/package.json.
 * For write-interruption testing replace "verify" with "interrupt" on the
 * upgrade version. Re-open with "verify" plus the interrupted run as a sixth
 * path. "verify" with the original root and the seed alone is the rollback.
 * The frozen seed is never opened directly after creation.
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

// Fault injection is only served to the synthetic upgrade window. Renderer
// source, the real legacy profile and packaged assets are never written.
function interruptNotebookWrites(protocol) {
  const handle = protocol.handle.bind(protocol);
  const script = `
    const trial = globalThis.ppTrial = { blocked: 0, saved: 0 };
    const save = Storage.prototype.setItem;
    Storage.prototype.setItem = function(key, value) {
      if (this === localStorage && key === "zhiyan-workbench.notebooks.v1") {
        trial.blocked++;
        throw new DOMException("故障注入 · 笔记写入中断", "QuotaExceededError");
      }
      const result = save.call(this,key,value);
      if (this === localStorage && key === "zhiyan-workbench.study.v1") trial.saved++;
      return result;
    };
  `;
  protocol.handle = (scheme, handler) => {
    if (scheme !== "zhiyan") return handle(scheme, handler);
    return handle(scheme, async request => {
      const url = new URL(request.url);
      if (url.hostname === "app" && url.pathname === "/trial-write-failure.js") {
        return new Response(script, {headers:{"content-type":"text/javascript; charset=UTF-8"}});
      }
      const original = await handler(request);
      if (url.pathname !== "/index.html") return original;
      const html = (await original.text()).replace('<script type="module"',
        '<script src="./trial-write-failure.js"></script><script type="module"');
      return new Response(html, {headers:{"content-type":"text/html; charset=UTF-8"}});
    });
  };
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
  if (mode === "interrupt") interruptNotebookWrites(require("electron").protocol);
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
function profilePath(folder,part,packaged) {
  // The source harness sets sessionData to a subdirectory. Production
  // Electron keeps Local Storage and Local State directly under userData.
  return path.join(folder,packaged ? part.replace(/^session[\\/]/,"") : part);
}

function manifest(folder, live = false, packaged = false) {
  const entries={};
  const walk=part=>{
    const file=profilePath(folder,part,packaged);
    const stat=fs.lstatSync(file);
    if(stat.isDirectory()) {
      for(const name of fs.readdirSync(file).sort()) walk(path.join(part,name));
    } else {
      assert(stat.isFile());
      entries[part]=sha(fs.readFileSync(file));
    }
  };
  for(const item of ["documents","research-history"]) walk(item);
  if (!live) {
    // Chromium owns an exclusive file lock on its live LevelDB directory.
    walk("service-settings.enc.json");
    walk("session/Local Storage");
    walk("session/Local State");
  }
  return entries;
}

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
  const [root,studies,run,executablePath,seed,resume]=args.map(s=>path.resolve(s));
  assert(["seed","verify","interrupt","package"].includes(mode));
  const packaged=mode==="package";
  assert(!fs.existsSync(run),"Run directory must be new.");
  const version=read(path.join(root,"package.json")).version;
  const bundle=packaged ? "resources/app.asar" : fs.readFileSync(path.join(root,"dist","index.html"),"utf8")
    .match(/assets\/index-[\w-]+\.js/)?.[0];
  assert(bundle,"Renderer bundle not found");
  const artifact=path.join(packaged ? path.dirname(executablePath) : path.join(root,"dist"),bundle);
  const {ids,studiesById,meta}=studyFiles(studies);
  const profile=path.join(run,"profile");
  const start=Date.now();
  const report={type:trialTag,mode,version,bundle,bundleSha256:sha(fs.readFileSync(artifact)),
    checks:[],actions:[],errors:[],manualMinutes:null,
    repairedPiAdapter:!packaged && process.env.PP_TEST_REPAIRED_PI === "1",
    scope:packaged ? "Packaged app with copied synthetic profile. Main-process fetch blocked. No human task timing."
      : "Isolated desktop from built source. Local synthetic MinerU replies, Pi SSE, model and literature endpoints. No human task timing."};
  if (packaged) report.exeSha256=sha(fs.readFileSync(executablePath));
  const reportFile=path.join(run,"run.json");
  fs.mkdirSync(run,{recursive:true});
  save(reportFile,report);
  if (mode==="seed") {
    fs.mkdirSync(path.join(profile,"session"),{recursive:true});
  } else {
    const prior=read(path.join(seed,"run.json"));
    assert.equal(prior.type,trialTag);assert(prior.ok);
    const source=resume || seed;
    const input=read(path.join(source,"run.json"));
    assert.equal(input.type,trialTag);
    assert(input.ok);
    const baseline=manifest(path.join(seed,"profile"));
    save(path.join(run,"frozen-seed-sha256.json"),baseline);
    report.seed=path.basename(seed);
    report.input=path.basename(source);
    const sourceProfile=path.join(source,"profile");
    const fromPackage=input.mode==="package";
    for (const part of ["documents","research-history","service-settings.enc.json","session/Local Storage","session/Local State"])
      copyTree(profilePath(sourceProfile,part,fromPackage),profilePath(profile,part,packaged));
    const copied=manifest(profile,false,packaged);
    assert.deepEqual(copied,manifest(sourceProfile,false,fromPackage));
    report.beforeOpenFiles=Object.keys(copied).length;
  }
  const env=packaged ? {...process.env} : {...process.env,PP_STUDY_TEST:JSON.stringify({root,studies,run,profile,mode})};
  let electron,page;
  try {
    if(packaged) assert.equal(path.basename(executablePath),"Pianpian.exe");
    const runtime = packaged ? {executablePath} : {executablePath: require("electron")};
    electron=await _electron.launch({...runtime,
      args:[packaged ? "--user-data-dir="+profile : __filename,"--force-device-scale-factor=1","--disable-background-networking","--disable-backgrounding-occluded-windows",
        "--disable-renderer-backgrounding","--disable-component-update"],cwd:path.resolve(__dirname,".."),env,timeout:60000});
    if(packaged) {
      report.runtime=await electron.evaluate(({app,BrowserWindow})=>{
        const quiet=win=>{
          win.hide();
          win.show=()=>{};
          win.webContents.setBackgroundThrottling(false);
        };
        app.on("browser-window-created",(_,win)=>quiet(win));
        BrowserWindow.getAllWindows().forEach(quiet);
        globalThis.studyStats={rejected:[]};
        globalThis.fetch=async()=>{
          globalThis.studyStats.rejected.push("blocked");
          throw Error("Network disabled during the offline upgrade test.");
        };
        return {version:app.getVersion(),packaged:app.isPackaged,appPath:app.getAppPath(),
          userData:app.getPath("userData"),sessionData:app.getPath("sessionData")};
      });
      assert.equal(report.runtime.userData,profile);
      assert.equal(report.runtime.sessionData,profile);
      assert.equal(report.runtime.packaged,true);
      assert.equal(report.runtime.version,version);
      assert.equal(report.runtime.appPath,artifact);
    }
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
    assert.equal(await page.locator(".settings-overlay").count(),0,"Saved synthetic service settings did not reopen.");
    const hasNotebook = await button("研究笔记").count()===1;
    const newNote="A、D 的样本外符号相反，先核查同一预测窗口。";
    if (mode==="interrupt" || packaged) assert(hasNotebook,"Missing notebook entry in renderer");
    if(mode!=="seed" && hasNotebook) {
      await click("研究笔记");
      const dialog=page.getByRole("dialog",{name:"研究笔记"});
      await dialog.waitFor();
      const count=await dialog.locator(".pp-note-item").count();
      const firstWrite = !count;
      report.hadNote = !firstWrite;
      const unsavedText="写入中断时不可覆盖此前保存的备注。";
      const expectedText=mode==="interrupt" && !firstWrite ? unsavedText : newNote;
      if (!firstWrite) {
        assert.equal(count,1);
        assert((await dialog.locator(".pp-note-item").innerText()).includes(newNote));
        mark("Reopened notebook found exactly one previously saved note.");
      }
      if(firstWrite || mode==="interrupt") {
        await click(firstWrite ? "写备注" : "编辑第 1 段");
        await dialog.getByLabel("第 1 段正文").fill(expectedText);
        report.actions.push("填写个人备注");
        await click("完成编辑");
        if(mode==="interrupt") {
          assert.match(await dialog.locator(".pp-note-warning").innerText(),/未能保存/);
          await capture("interrupted");
          mark("Notebook save error is visible, no failed edit acknowledged as durable.");
        } else {
          await page.waitForFunction(text=>localStorage.getItem("zhiyan-workbench.notebooks.v1")?.includes(text),newNote);
          mark("Personal note submitted through notebook UI.");
        }
      }
      assert((await dialog.locator(".pp-note-item").innerText()).includes(expectedText));
      if(mode!=="interrupt") {
        await capture("personal-note");
        await click("关闭研究笔记");
      }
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
      const inputVersion=read(path.join(seed,"run.json")).version;
      if(version===inputVersion) assert.deepEqual(clean.wiki,prior.wiki);
      // Newer versions may label ambiguous legacy merges as pending review.
      // Check the actual anchored statements rather than a page count only.
      const wikiEvidence = pages => pages.flatMap(page =>
        Object.values(page.occurrences).flatMap(source =>
          source.citations.map(c=>JSON.stringify([source.paperId,c.blockId,c.pageNumber,c.quote,source.statements]))
        )).sort();
      const evidence=wikiEvidence(prior.wiki);
      assert(evidence.length > 0);
      assert.deepEqual(wikiEvidence(clean.wiki),evidence);
      report.wikiReferences=evidence.length;
      const oldFiles=read(path.join(run,"frozen-seed-sha256.json"));
      const nowFiles=manifest(profile,true);
      for(const [file,digest] of Object.entries(oldFiles)) {
        if(file.startsWith("documents") || file.startsWith("research-history")) assert.equal(nowFiles[file],digest,file);
      }
      const data=await page.evaluate(()=>({
        trial:globalThis.ppTrial,
        study:localStorage.getItem("zhiyan-workbench.study.v1"),
        notebooks:localStorage.getItem("zhiyan-workbench.notebooks.v1"),
      }));
      const keys={study:data.study?sha(data.study):null,notebooks:data.notebooks?sha(data.notebooks):null};
      report.newData=keys;
      if(version===inputVersion) assert.deepEqual(keys,{study:null,notebooks:null});
      if(mode==="interrupt") {
        report.fault=data.trial;
        assert(data.trial.saved>0 && data.trial.blocked>0,"Did not reach the notebook write interruption.");
        assert(keys.study);
        if(report.hadNote) {
          assert.deepEqual(keys,read(path.join(resume,"run.json")).newData);
          mark("A failed edit preserved the prior notebook and study store byte-for-byte.");
        } else {
          assert.equal(keys.notebooks,null);
          mark("Synthetic notebook write rejected while the other new store committed.");
        }
      } else if(version!==inputVersion) {
        assert(keys.study,"Missing study store");
        if(!hasNotebook) assert.equal(keys.notebooks,null);
        else assert(keys.notebooks,"Missing notebook store");
        if(resume && read(path.join(resume,"run.json")).newData?.study) {
          const previous=read(path.join(resume,"run.json")).newData;
          assert.equal(keys.study,previous.study);
          if(previous.notebooks) assert.equal(keys.notebooks,previous.notebooks);
        }
        mark(keys.notebooks ? "Both new stores initialized, previous committed state unchanged." :
          "0.7 study store initialized without creating a notebook.");
      }
      assert.equal(sha(fs.readFileSync(path.join(seed,"legacy-note.md"))),read(path.join(seed,"run.json")).markdownDigest);
      await capture("restored");
      mark("Library, position, wordbook, chat and saved Markdown verified against the frozen seed.");
    }
    assert.deepEqual(report.errors,[]);
    report.stats=await electron.evaluate(()=>globalThis.studyStats);
    assert.deepEqual(report.stats.rejected,[]);
    if(!packaged) assert.equal(report.stats.imports.length,mode==="seed"?4:0);
    if(seed) {
      if(!packaged) assert.deepEqual([report.stats.direct,report.stats.publicSearch,report.stats.localModel],[[],[],[]]);
      assert.deepEqual(manifest(path.join(seed,"profile")),read(path.join(run,"frozen-seed-sha256.json")));
      mark("Frozen profile unchanged. Original PDF, parse, task and full conversation files match.");
    }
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
