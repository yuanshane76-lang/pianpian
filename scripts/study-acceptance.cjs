// Usage: node scripts/study-acceptance.cjs <fixture-dir> <new-output-dir> [Pianpian.exe]
// External requests and native file pickers are controlled, all product actions use the rendered UI.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { installTransport, readStats } = require("./study-transport.cjs");
const root = path.resolve(__dirname,"..");
if (process.versions.electron) {
  const {app,dialog} = require("electron");
  dialog.showErrorBox=(_title,message)=>{console.error(message);app.exit(1);};
  app.setAppPath(root);
  app.setVersion(require("../package.json").version);
  Object.defineProperty(app,"isPackaged",{value:true});
  require("./quiet-window.cjs").quietDesktop();
  globalThis.fetch=async()=>{throw Error("Unexpected network request during startup.");};
  require("../electron/main.cjs");
} else {
const { _electron } = require("playwright");
const [directory, target, binary] = process.argv.slice(2);
if (!directory || !target) throw Error("Supply generated study folder and new output folder.");
const out = path.resolve(target);
fs.mkdirSync(out);
const profile = fs.mkdtempSync(path.join(os.tmpdir(),"pp-review-"));
const json = file=>JSON.parse(fs.readFileSync(path.join(directory,file),"utf8"));
const corpus = json("expected.json");
const [C] = json("references.json");
const all=Object.values(corpus);
const [A,B,D,E]=[..."ABDE"].map(id=>all.find(row=>row.name.startsWith(id+" ")));
const clock = Date.now();
const log={packaged:!!binary,steps:[],jumps:[],selections:[],faults:[],remarks:0};
let desktop, page;
function stage(name){log.stage=name;console.log(name,Date.now()-clock);}
const loc=q=>page.locator(q);
const role=(role,name)=>page.getByRole(role,{name,exact:typeof name==="string"});
const btn=name=>role("button",name);
const label=name=>page.getByLabel(name,{exact:true});
const act=async (task,action)=>{console.log(action);log.steps.push({action,ms:Date.now()-clock});await task();};
const click=(name,element=btn(name))=>act(()=>element.click(),String(name));
const fill=(name,data)=>act(()=>label(name).fill(String(data)),name);
const check=(name,value=true)=>act(()=>role("checkbox",name).setChecked(value),String(name));
const snap=async name=>{await page.waitForTimeout(220);console.log("snapshot",name);const png=await desktop.evaluate(async({BrowserWindow})=>{
    const contents=BrowserWindow.getAllWindows()[0].webContents;
    const image=await Promise.race([(async()=>{
      await contents.capturePage(undefined,{stayHidden:true});
      contents.invalidate();
      await new Promise(resolve=>setTimeout(resolve,160));
      return contents.capturePage(undefined,{stayHidden:true});
    })(),new Promise((_,reject)=>setTimeout(()=>reject(Error("Frame capture timed out")),5000))]);
    return image.toPNG().toString("base64");
  });
  assert(png.length>4000);fs.writeFileSync(path.join(out,name+".png"),Buffer.from(png,"base64"));};
const until=async (fn,desc,ms=8000)=>{
  const start=Date.now();
  while(!await fn()){
    if(Date.now()-start>ms) throw Error("Timed out: "+desc);
    await page.waitForTimeout(120);
  }
};
const has=(q,pattern,ms)=>until(async()=>pattern.test((await loc(q).allInnerTexts()).join(" ")),String(pattern),ms);
const size=(width,height)=>desktop.evaluate(({BrowserWindow},[w,h])=>{
  const win=BrowserWindow.getAllWindows()[0];win.setOpacity(0);win.setIgnoreMouseEvents(true);win.setSkipTaskbar(true);
  win.webContents.setBackgroundThrottling(false);win.unmaximize();win.setContentSize(w,h);win.showInactive();
},[width,height]);
async function launch(first){
  const args=["--disable-background-networking","--disable-background-timer-throttling","--disable-features=CalculateNativeWinOcclusion","--disable-backgrounding-occluded-windows","--disable-renderer-backgrounding",
    "--force-device-scale-factor=1","--user-data-dir="+profile];
  if(!binary) args.unshift(__filename);
  else assert.equal(path.basename(binary),"Pianpian.exe");
  desktop=await _electron.launch({executablePath:binary?path.resolve(binary):require("electron"),args});
  const identity=await desktop.evaluate(({app})=>[app.getPath("userData"),app.isPackaged,app.getVersion()]);
  assert.equal(identity[0],profile);
  assert.equal(identity[1],true);
  log.version=identity[2];
  await installTransport(desktop,corpus);
  page=await desktop.firstWindow();
  page.setDefaultTimeout(5500);
  page.on("pageerror",err=>log.faults.push(err.message));
  await size(1360,840);
  await loc(".workspace-shell").waitFor();
  if(first){
    assert.equal(await loc(".paper-list article").count(),0);
    log.before=await readStats(desktop);
    assert.equal(log.before.modelCalls+log.before.mineru.starts,0);
    await page.evaluate(()=>window.zhiyan.invoke("zhiyan:settings:save",{
      aiProvider:"deepseek",deepseek:{apiKey:"synthetic-model"},mineru:{apiKey:"synthetic-parser"},
    }));
    await page.reload();
    await loc(".workspace-shell").waitFor();
  }
}
async function upload(names,ready) {
  assert(names.every(n=>path.basename(n)===n));
  await act(()=>loc('input[multiple][type="file"]').first().setInputFiles(names.map(n=>path.resolve(directory,n))),"导入 "+names.length+" 份");
  await until(async()=>await loc('.import-queue li[data-status=ready]').count()===ready,"ready "+ready,65000);
}
async function source(p,dimension,id,zoom=false){
  stage(p.title+" "+dimension);
  const ref=p.blocks.find(b=>b.id===id);
  const title=p.title+" · "+dimension;
  await click(title);
  const quote=await loc(".study-source blockquote").first().innerText();
  assert.equal(quote,ref.text);
  await check("选择这条证据");
  await check("我已确认原文支持此解读");
  await click("打开原页");
  await has(".reader-title strong",new RegExp("^"+p.title+"$"));
  const selector=`.pdf-page-stage[data-page-number="${ref.pageNumber}"] .pdf-block-hit-area.is-active[data-block-id="${id}"]`;
  await loc(selector).first().waitFor({timeout:15000});
  if(zoom) await click("放大 PDF");
  await until(async()=>loc(selector).first().evaluate(el=>{
    const rect=el.getBoundingClientRect();
    return rect.bottom>0&&rect.top<innerHeight&&rect.width>0&&el.closest(".pdf-page-stage").querySelector("canvas")?.width>1;
  }),"visible highlight");
  await snap(p.name[0]+"-"+id);
  if (p===B && id==="result") {
    for(const target of [A,B]) {
      await click("切换标签 "+target.title,loc(`.reader-tab[title="${target.title}"]`));
      await has(".reader-title",new RegExp("^"+target.title+"$"));
    }
  }
  log.jumps.push({title:p.title,dimension,page:ref.pageNumber,id,quote});
  await click("返回对比");
  await loc('.study-grid td[data-current=true] button[aria-label="'+title+'"]').waitFor();
  assert.equal(await loc(".study-source blockquote").first().innerText(),quote);
}
async function extract(count){
  await click("核对范围并提取");
  const preview=await loc(".study-dialog").innerText();
  assert(preview.includes("预计 "+count+" 次"),preview.slice(-280));
  assert(!preview.includes("提取失败"),"Fresh materials must not be labelled as failed");
  log.selections.push(preview);
  await click("确认提取");
  await btn("核对范围并提取").waitFor({timeout:15000});
}
async function notebook(){
  stage("notebook");
  await click("加入笔记 · 4");
  await fill("笔记标题","Can we compare news sentiment signals? · 合成文献核对");
  await click("写备注");
  const remark="The daily and monthly estimates answer different questions. A positive daily slope does not contradict a negative monthly slope. Check availability and forecast horizon before pooling estimates.\n\n我的判断：两篇期限不同，不能直接合并。以下为虚构教学材料。\n\n| Signal | β | p |\n| --- | --- | --- |\n| Daily | +0.21 | 0.012 |\n| Monthly | −0.17 | 0.021 |\n\n两项检验均为 p < 0.05。";
  await fill("第 5 段正文",remark);log.remarks++;
  await click("完成编辑");
  await click("上移第 5 段");await click("撤销");
  await click("预览导出");await snap("05-note");
  await desktop.evaluate(({dialog})=>{dialog.showSaveDialog=async()=>({canceled:true});});
  await click("保存到本机");
  await has(".pp-notebook",/已取消/);
  assert.equal(fs.readdirSync(out).filter(n=>/\.(md|docx)$/.test(n)).length,0);
  for(const [format,name] of [["markdown","Review.md"],["docx","Review.docx"],["obsidian","Obsidian.md"]]){
    const file=path.join(out,name);
    await desktop.evaluate(({dialog},filePath)=>{ dialog.showSaveDialog=async()=>({filePath,canceled:false}); },file);
    if(format!=="markdown") await act(()=>label("导出格式").selectOption(format),"格式 "+format);
    await click("保存到本机");
    await has(".pp-notebook",new RegExp(name));
    assert(fs.statSync(file).size>100);
    if(format==="markdown") log.firstExport={actions:log.steps.length-log.first,ms:Date.now()-clock-log.start,traffic:await readStats(desktop)};
  }
  await click("返回编辑");
  await click("查看第 1 段的原文 1");
  await has(".reader-title",/^Daily Signals$/);
  await click("返回对比");
  await click("研究笔记");
  await has(".pp-notebook",/不能直接合并/);
  await click("关闭研究笔记");
}
async function main(){
  stage("empty");
  await launch(true);
  stage("import");
  await upload([...all.filter(p=>/^(A |B |Practice-|Seminar-)/.test(p.name)).map(p=>p.name),"Repeat.pdf","Broken.pdf"],13);
  const statuses=await loc(".import-queue li").evaluateAll(rows=>rows.map(li=>[li.dataset.status,li.innerText]));
  assert.equal(statuses.length,15);
  for(const k of ["duplicate","failed"]) assert.equal(statuses.filter(([status])=>status===k).length,1);
  log.imports=statuses;
  log.importTraffic=await readStats(desktop);
  assert.equal(log.importTraffic.mineru.parsed,13);
  assert.equal(log.importTraffic.modelCalls,0);
  await click("导入记录",loc(".import-queue summary"));await snap("01-batch");
  await click("收起记录",loc(".import-queue summary"));
  stage("matrix");
  log.first=log.steps.length; log.start=Date.now()-clock;
  await click("文献对比");
  await check(A.title);await check(B.title);
  await click("添加书目",loc(".study-dialog summary"));
  for(const [name,v] of [["题名",C.title],["作者",C.authors.join(",")],["年份",C.year],[" DOI",C.doi]])await fill("书目"+name,v);
  await click("保存到文献库");
  await click("查看对比");
  await fill("研究问题","情感因子的预测结论能直接比较吗？");
  await extract(2);
  await has(".study-grid",/预测次月收益/);
  assert((await btn(C.title+" · 结论").innerText()).match(/不可用|书目|元数据/));
  await snap("02-matrix");
  await source(A,"方法","method");
  await source(A,"结论","result",true);
  await source(B,"预测目标与期限","method");
  await source(B,"结论","result");
  await snap("04-evidence");
  await notebook();
  await relations();
}
async function pair(x,y,pattern) {
  const selector=".pp-rel-pairs button";
  await click(x.title+" / "+y.title,loc(`${selector}[title="${x.title} / ${y.title}"], ${selector}[title="${y.title} / ${x.title}"]`));
  await has(".pp-rel-detail",pattern);
  const detail=await loc(".pp-rel-detail").innerText();
  (log.relations??=[]).push(detail);
  return detail;
}
async function relations(){
  stage("opinions-abc");
  await click("对照观点");
  await pair(A,B,/预测目标与期限/);
  await pair(A,C,/信息不足/);
  await click("文献库");
  await click("切换为深色模式");
  await size(990,730);
  stage("update");
  await upload([D.name,E.name],15);
  const before=await readStats(desktop);
  await click("打开论文知识库");
  await click("提取新论文");
  await check("全选待提取论文",false);
  for(const paper of [A,B,D,E])await check(paper.title);
  await snap("06-wiki-preview");
  assert.equal((await readStats(desktop)).modelCalls,before.modelCalls);
  await click("确认提取");
  await btn("提取新论文").waitFor({timeout:20000});
  await click("列表视图");
  await click("News sentiment",loc(".library-wiki-item").filter({hasText:"News sentiment"}));
  await has(".library-wiki-item",/4 篇/);
  await snap("07-wiki");
  await click("对照观点");
  await extract(2);
  const after=await readStats(desktop);
  assert.deepEqual(after.model.slice(before.modelCalls).filter(r=>r.operation==="comparison").map(r=>r.study).sort(),["D","E"]);
  assert.equal(after.counts["wiki-knowledge"],4);
  stage("differences");
  assert((await pair(A,B,/条件不同/)).includes("预测目标与期限"));
  await snap("08-period");
  const conflict=await pair(A,D,/疑似分歧/);
  assert(conflict.includes("+0.21")&&conflict.includes("-0.19"));
  await click("修正");await fill("我的判断","暂不合并，复核分样本构造。");
  await click("保存修正");
  await snap("09-conflict");
  await click("两侧证据加入笔记");
  await has(".pp-notebook",/复核分样本构造/);
  await has(".pp-notebook",/不能直接合并/);
  await click("关闭研究笔记");
  await click("方法演进");
  await pair(A,E,/扩展方法/);
  await snap("10-extension");
  await click("接受判断");
  await click("核对扩展",loc('.pp-rel-excerpt button[title*="Cross-market"]'));
  await has(".reader-title",/Cross-market/);
  await loc('.pdf-block-hit-area.is-active[data-block-id="method"]').first().waitFor();
  await click("返回对比");
  await pair(A,E,/已接受/);
  await click("证据矩阵");
  await click("右移 "+E.title,btn("右移 "+E.title).or(btn("左移 "+E.title)).and(loc("button:enabled")).first());
  await click(A.title+" · 结论");
  const order=await loc(".study-grid thead strong").allTextContents();
  await snap("11-narrow");
  log.beforeRestart=await readStats(desktop);
  assert.equal(log.beforeRestart.blocked,0);
  stage("restart");
  await desktop.close();
  desktop=null;
  await launch(false);
  await click("文献对比");
  await has(".study-source",/\+0\.21/);
  assert.deepEqual(await loc(".study-grid thead strong").allTextContents(),order);
  await click("对照观点");await pair(A,D,/复核分样本构造/);
  await click("方法演进");await pair(A,E,/已接受/);
  await click("研究笔记");await has(".pp-notebook",/复核分样本构造/);await has(".pp-notebook",/不能直接合并/);
  await snap("12-restored");
  await click("关闭研究笔记");await click("文献库");
  await click("打开论文知识库");
  await page.waitForTimeout(350);
  const stats=await readStats(desktop);
  assert.equal(stats.modelCalls+stats.mineru.starts+stats.blocked,0);
  log.reopened=stats;
  await failureAndRecovery();
  assert.deepEqual(log.faults,[]);
}
async function failureAndRecovery() {
  stage("offline-retry");
  await click("返回文献库"); await click("文献对比"); await click("证据矩阵");
  await size(990,730);
  await click("选择文献 · 4");
  await click("添加书目",loc(".study-dialog summary"));
  const longTitle="A study of market signals and the availability of predictive information across time scales ".repeat(3).trim();
  await fill("书目题名",longTitle);
  await click("保存到文献库");await click("查看对比");
  await click("右移 "+A.title,btn("右移 "+A.title).or(btn("左移 "+A.title)).and(loc("button:enabled")).first());
  await click("左移 "+longTitle);
  await btn(longTitle+" · 结论").scrollIntoViewIfNeeded();
  assert(await loc(".study-grid").evaluate(el=>el.scrollWidth>el.clientWidth && document.body.scrollWidth<=innerWidth));
  await snap("13-long-title");
  await fill("研究问题","请按月度与日度分别列出样本外结论。");
  await desktop.evaluate(()=>{
    globalThis.failedStudy=[];
    const original=globalThis.fetch;
    globalThis.fetch=async(url,options)=>{
      const response=await original(url,options);
      if(typeof options?.body==="string" && !globalThis.failedStudy.length) {
        const input=JSON.parse(options.body);
        if(input.messages?.[0]?.content?.includes("科研证据摘录员") &&
           JSON.parse(input.messages[1].content).title==="Daily Signals") {
          globalThis.failedStudy.push("A");
          return new Response("synthetic unavailable",{status:400});
        }
      }
      return response;
    };
  });
  await extract(4);
  await btn("重试此篇").waitFor();
  assert((await btn(B.title+" · 结论").innerText()).includes("显著负相关"));
  assert((await btn(A.title+" · 结论").innerText()).includes("提取失败"));
  await click(B.title+" · 结论");await snap("14-partial");await click("打开原页");
  await has(".reader-title",/^Monthly Signals$/);
  await loc('.pdf-page-stage[data-page-number="2"] [data-block-id="result"].is-active').first().waitFor();
  await click("返回对比");
  await click("重试此篇");await has(".study-dialog",/预计 1 次/);await click("确认提取");
  await has(".study-grid",/显著正相关/);
  const end=await readStats(desktop);
  assert.equal(end.blocked,0);assert.equal(end.modelCalls,5);
  assert.deepEqual(end.model.slice(-1).map(row=>row.study),["A"]);
  log.failure=await desktop.evaluate(()=>globalThis.failedStudy);
}
main().then(()=>log.passed=true).catch(async e=>{
  console.error(e);log.error=e.message;
  if (page&&!page.isClosed()) {
    console.error((await loc("body").innerText().catch(()=>"")).slice(-660));
    await snap("error").catch(()=>{});
  }
  process.exitCode=1;
}).finally(async()=>{
  if(desktop){
    log.traffic=await readStats(desktop).catch(()=>null);
    await desktop.close().catch(()=>{});
  }
  log.durationMs=Date.now()-clock;
  fs.writeFileSync(path.join(out,"run.json"),JSON.stringify(log,null,2));
  console.log(log.passed?"OK":"FAILED",log.durationMs,log.traffic?.counts,log.traffic?.blocked);
});
}
