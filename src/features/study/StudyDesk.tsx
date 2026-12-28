import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, ArrowRight, BookOpen, ChevronLeft, Columns2, Plus, SlidersHorizontal, X } from "lucide-react";
import type { PaperRecord } from "../../domain/library";
import { dimensions, type EvidenceFact, type EvidenceColumn } from "../../domain/comparisonTypes";
import { analysisKey, combineSegments, planStudy, retrySegment, scopeOf } from "../../domain/comparison";
import { type EvidenceRef, resolveEvidence } from "../../domain/evidence";
import { fetchSegment, maxSegmentRequests, type Desk } from "../../services/studyDesk";
import type { NotePiece } from "./StudyContext";
import "./StudyDesk.css";

interface Props {
  papers:PaperRecord[];
  state:Desk;
  change(fn:(old:Desk)=>Desk):void;
  model:string;
  identity:string;
  available:boolean;
  onSettings():void;
  onBack():void;
  onJump(ref:EvidenceRef):void;
  onAttach(id:string,file:File):Promise<string>;
  onRegister(record:{title:string;authors:string[];year:number|null;doi?:string;abstract?:string}):string;
  onNote?(entries:NotePiece[]):void;
  onNotes?():void;
  relations?(columns:EvidenceColumn[]):ReactNode;
  storageError:boolean;
}

const scopeLabels = {ready:"正文就绪",abstract:"仅摘要",metadata:"仅元数据",unavailable:"正文不可用",failed:"提取失败",partial:"部分已读"};
const defaults = ["研究问题","研究对象","样本与时间","方法","指标","结论","局限"];
function factId(f:EvidenceFact) {
  return [f.ref.paperId,f.ref.revision,f.ref.blockId,f.dimension,f.ref.quote,f.statement].join("|");
}
function toggle(list:string[], value:string) {
  return list.includes(value) ? list.filter(v=>v!==value) : [...list,value];
}
function availabilityLabel(paper:PaperRecord,column:EvidenceColumn) {
  if(paper.parseError && column.status==="unavailable") return "解析失败 · 正文不可用";
  if(column.total && !column.covered && !column.error && column.status!=="partial") return scopeLabels[column.status]+" · 尚未提取";
  if(column.status==="ready" && column.covered===column.total && column.total) return "已读完";
  return scopeLabels[column.status];
}
function missing(column:EvidenceColumn,k:string) {
  if (["metadata","unavailable","failed"].includes(column.status)) return scopeLabels[column.status];
  if (column.status==="partial") return "尚有片段未完成";
  if (!column.covered) return "尚未提取";
  return column.status==="abstract" ? "摘要中未找到" : "本次未检索到";
}
export function StudyDesk({papers,state:s,change,model,identity,available,onSettings,onJump,onAttach,onRegister,onBack,onNote,onNotes,relations,storageError}:Props) {
  const [dialog,setDialog]=useState<"papers"|"fields"|"preview"|null>(s.ids.length<2 ? "papers" : null);
  const [search,setSearch]=useState("");
  const [issue,setIssue]=useState("");
  const [custom,setCustom]=useState("");
  const [progress,setProgress]=useState("");
  const [notice,setNotice]=useState("");
  const [only,setOnly]=useState("");
  const [recheck,setRecheck]=useState(false);
  const worker=useRef<AbortController|null>(null);
  const scroll=useRef<HTMLDivElement>(null);
  const chosen=s.ids.map(id=>papers.find(p=>p.id===id)).filter((p):p is PaperRecord=>!!p);
  function patch(value:Partial<Desk>){change(old=>({...old,...value}));}
  function cancel() { worker.current?.abort();worker.current=null; setProgress(""); }
  useEffect(()=>()=>{worker.current?.abort();worker.current=null;},[]);
  useEffect(()=>{
    function escape(e: KeyboardEvent) { if(e.key==="Escape"&&!worker.current) setDialog(null); }
    window.addEventListener("keydown",escape);
    return ()=>window.removeEventListener("keydown",escape);
  },[]);
  useLayoutEffect(()=>{
    if (s.mode==="matrix" && scroll.current && s.scroll) scroll.current.scrollTo?.(...s.scroll);
  },[s.mode]);
  function preserve() {
    const el=scroll.current;
    if(el) patch({scroll:[el.scrollLeft,el.scrollTop]});
  }
  const versions=useMemo(()=>chosen.map(p=>({
    p,key:analysisKey(p,s.question,s.fields,identity),
    segments:planStudy(p,s.question,s.fields),
  })),[papers,s.ids,s.question,s.fields,identity]);
  const latest=useRef(versions);latest.current=versions;
  const rows=versions.map(({p,key,segments})=>{
    const saved=s.cache[key];
    const results=Object.values(saved?.parts??{});
    const column = combineSegments(p,segments.length,results,saved?.error);
    const needed=segments.flatMap(seg=>{
      const result=saved?.parts[seg.index];
      if(!result) return [seg];
      if(!result.pendingFields?.length) return [];
      const fields=seg.fields.filter(k=>result.pendingFields!.includes(k));
      return [{...seg,fields:fields.length ? fields : seg.fields}];
    });
    const rejected=segments.filter(seg=>{
      const result=saved?.parts[seg.index];
      return result?.rejected && !result.pendingFields?.length;
    });
    return {p,key,segments,column,needed,rejected};
  });
  const gaps=rows.reduce((n,r)=>n+r.needed.length,0);
  const seen=rows.some(r=>r.column.covered || r.column.error || r.column.status==="partial");
  const excluded=rows.reduce((n,r)=>n+(r.column.rejected??0),0);
  const todo=rows.filter(r=>!only || r.p.id===only)
    .map(r=>({...r,needed:recheck?r.rejected:r.needed}));
  const count=todo.reduce((n,r)=>n+r.needed.length,0);
  const ceiling=todo.flatMap(r=>r.needed).reduce((n,part)=>n+maxSegmentRequests(part),0);
  const targets=seen && count ? todo.filter(row=>row.needed.length) : todo;
  const selected=rows.flatMap(r=>r.column.facts).filter(f=>s.selected.includes(factId(f)));
  const current=rows.find(row=>row.p.id===s.active?.id);
  const facts=current?.column.facts.filter(f=>f.dimension===s.active?.field)??[];
  const busy=!!progress;
  const promptReady=chosen.length>=2 && chosen.length<=5 && !!s.question.trim() && s.fields.length>0;
  function preview(id="",quotes=false) {
    setNotice(""); setOnly(id); setRecheck(quotes); setDialog("preview");
  }

  async function run() {
    if(worker.current||!count||!available||!promptReady) return;
    const controller=new AbortController();
    worker.current=controller;
    setDialog(null);
    let index=0;
    setNotice("");
    for(const {p,key,needed} of todo) {
      const isCurrent=()=>latest.current.some(row=>row.key===key);
      let problem=recheck ? s.cache[key]?.error??"" : "";
      for(const part of needed) {
        if(controller.signal.aborted) return;
        const check=()=>{
          if(controller.signal.aborted) throw new DOMException("已停止","AbortError");
          if(!isCurrent()) throw Error("材料或模型已变化，请重新核对。");
        };
        let deferred:Awaited<ReturnType<typeof fetchSegment>> | undefined;
        const save=(result:Awaited<ReturnType<typeof fetchSegment>>)=>{
          check();
          // A failed optional recheck must never create a gap in a finished paper.
          if(recheck && result.pendingFields?.length){ deferred=result; return; }
          const next=deferred ? retrySegment(deferred,result) : result;
          const error=problem;
          change(old=>({...old,cache:{...old.cache,[key]:{
            paperId:p.id,parts:{...old.cache[key]?.parts,[part.index]:retrySegment(old.cache[key]?.parts[part.index],next)},error,
          }}}));
        };
        index++;
        setProgress(`正在${recheck?"核对引文":"提取"} ${index} / ${count} · ${p.title}`);
        try {
          check();
          const result=await fetchSegment(p,part,controller.signal,save,group=>{
            check();
            setProgress(`正在分组补齐 ${index} / ${count} · 第 ${group} / 2 组 · ${p.title}`);
          });
          save(result);
        } catch(e) {
          if(controller.signal.aborted) return;
          if(!isCurrent()){setNotice("材料或模型已变化，请重新核对。");break;}
          const error=e instanceof Error ? e.message : "提取失败，请重试此篇。";
          // Rechecking an excluded candidate cannot invalidate an already read segment.
          if(recheck){setNotice("引文核对未完成，已保留原有证据。");continue;}
          problem=error;
          change(old=>({...old,cache:{...old.cache,[key]:{paperId:p.id,parts:old.cache[key]?.parts??{},error}}}));
        }
      }
    }
    if(worker.current===controller){setProgress(""); worker.current=null;}
  }
  function move(id:string, step:number) {
    const ids=[...s.ids], index=ids.indexOf(id);
    ids.splice(index,1);ids.splice(index+step,0,id); patch({ids});
  }
  function addToNotes(list:EvidenceFact[]){
    preserve();onNote?.(list.map(f=>({kind:"inference",text:`${f.dimension} · ${f.statement}`,
      refs:[{...f.ref,verified:s.checked.includes(factId(f))}]})));
  }
  function selectMaterial(id:string) {
    patch({ids:toggle(s.ids,id),selected:[],active:undefined});
  }
  const summary=seen && gaps
    ? `还差 ${gaps} 段，已有证据已保留。`
    : seen && excluded ? `已读完可用片段。已排除 ${excluded} 条候选引文，不影响其余证据。`
    : seen ? "已读完可用片段。点单元格查看原句，判断是否支持解读。"
    : s.mode!=="matrix" && s.topic ? `知识页 · ${s.topic}` : `${s.fields.length} 项维度 · 仅比较所选材料`;
  const filtered=papers.filter(p=>[p.title,p.doi,...p.authors].join(" ").toLowerCase().includes(search.toLowerCase()));
  const sorted = [...chosen,...filtered.filter(p=>!s.ids.includes(p.id))];
  return <main className="study-desk">
    <header className="study-bar">
      <button className="study-link" onClick={()=>{cancel();preserve();onBack();}}><ChevronLeft size={16}/>文献库</button>
      <h1>文献对比</h1>
      {relations && <nav>{(["matrix","opinions","evolution"] as const).map((mode,i)=>
        <button key={mode} aria-pressed={s.mode===mode} disabled={busy} onClick={()=>{preserve();patch({mode});}}>{["证据矩阵","对照观点","方法演进"][i]}</button>)}</nav>}
      <span className="study-flex"/>
      {onNotes && <button onClick={onNotes}>研究笔记</button>}
      <button onClick={()=>{setSearch("");setDialog("papers");}} disabled={busy}><Columns2 size={15}/>选择文献 · {chosen.length}</button>
      <button onClick={()=>setDialog("fields")} disabled={busy}><SlidersHorizontal size={15}/>对比维度</button>
    </header>
    <div className="study-query">
      <label>研究问题<input aria-label="研究问题" maxLength={500} disabled={busy} value={s.question}
        onChange={e=>{setNotice("");patch({question:e.target.value,selected:[],active:undefined});}}/></label>
      {busy?<button onClick={()=>{cancel();setNotice("已停止，完成的片段已保留。");}}>停止提取</button>:
        <button className="study-primary" onClick={()=>preview()} disabled={!promptReady}>核对范围并提取</button>}
    </div>
    <div className="study-meta">
      <span role="status">{storageError ? "本地对比记录无法读写，请检查可用空间。当前操作可能无法恢复。": progress||notice||summary}</span>
      {!busy && seen && gaps>0 && <button className="study-recover" disabled={!promptReady} onClick={()=>preview()}>补齐 {gaps} 段</button>}
      <span className="study-flex"/>
      {onNote && <button onClick={()=>addToNotes(selected)} disabled={!selected.length}>加入笔记 · {selected.length}</button>}
    </div>
    {s.mode!=="matrix" && relations ? relations(rows.map(row=>row.column)) :
    !chosen.length ? <div className="study-start"><h2>选择 2–5 篇文献</h2><p>将同一个研究问题放在不同作者的原文旁边核对。</p><button onClick={()=>setDialog("papers")}>选择文献</button></div> :
    <div className="study-main">
      <div className="study-grid" ref={scroll}>
        <table style={{minWidth:142+chosen.length*252}}>
          <thead><tr><th>对比维度</th>{rows.map(({p,column,needed,rejected},n)=><th key={p.id}>
            <div className="study-cap"><span>文献 {n+1}</span><div>
              <button aria-label={`左移 ${p.title}`} disabled={busy||!n} onClick={()=>move(p.id,-1)}><ArrowLeft size={13}/></button>
              <button aria-label={`右移 ${p.title}`} disabled={busy||n===chosen.length-1} onClick={()=>move(p.id,1)}><ArrowRight size={13}/></button></div>
            </div>
            <strong title={p.title}>{p.title}</strong>
            <div className="study-status">{availabilityLabel(p,column)}{column.total>0 && ` · ${column.covered}/${column.total} 段`}
              {needed.length>0 && (column.error || column.status==="partial") && <button disabled={busy} onClick={()=>preview(p.id)}>重试此篇</button>}</div>
            {column.error && <small title={column.error}>{column.error}</small>}
            {!!column.rejected && <small>{column.rejected} 条候选引文未匹配，已排除
              {rejected.length>0 && !needed.length && <button disabled={busy} onClick={()=>preview(p.id,true)}>重新核对引文</button>}</small>}
          </th>)}</tr></thead>
          <tbody>{s.fields.map(k=><tr key={k}><th scope="row">{k}</th>
            {rows.map(({p,column})=>{
              const hits=column.facts.filter(f=>f.dimension===k);
              const here=s.active?.id===p.id&&s.active.field===k;
              return <td key={p.id} data-current={here}>
                <button className="study-cell" aria-label={`${p.title} · ${k}`} onClick={()=>patch({active:{id:p.id,field:k}})}>
                  {hits.length?<><span>{hits[0].statement}</span><small>{hits.length} 处{column.status==="abstract"?"摘要":"原文"}
                    {hits.some(f=>s.selected.includes(factId(f)))?" · 已选":""}{hits.every(f=>s.checked.includes(factId(f)))?" · 已核对":""}</small></>:<em>{missing(column,k)}</em>}</button>
              </td>;
            })}</tr>)}</tbody>
        </table>
      </div>
      {current && s.active && <aside className="study-source" aria-label="单元格证据">
        <header><strong>{s.active.field}</strong><button aria-label="收起证据" onClick={()=>patch({active:undefined})}><X size={16}/></button></header>
        <p>{current.p.title}</p>
        {!facts.length && <p>{missing(current.column,s.active.field)}。{current.column.error||"可调整研究问题或更换材料。"}</p>}
        {facts.map(f=>{
          const ref=resolveEvidence(f.ref,papers);
          const key=factId(f);
          return <article key={key}><strong>篇篇解读</strong><p>{f.statement}</p>
            <div className="study-cap"><span>{ref.status==="unplaced"?"幻灯片摘录 · 缺少坐标，未定位":ref.status==="abstract"?"摘要":ref.status==="located"?`第 ${ref.page} 页 · 原句已定位`:"原句待核对"}</span></div>
            <blockquote>{ref.quote}</blockquote>
            {ref.status==="located" && <button onClick={()=>{preserve();onJump(ref);}} disabled={busy}><BookOpen size={14}/>打开原页</button>}
            {ref.status==="located" && <label><input type="checkbox" checked={s.checked.includes(key)} onChange={()=>patch({checked:toggle(s.checked,key)})}/>我已确认原文支持此解读</label>}
            {onNote && <label><input type="checkbox" checked={s.selected.includes(key)} onChange={()=>patch({selected:toggle(s.selected,key)})}/>选择这条证据</label>}
          </article>;
        })}
      </aside>}
    </div>}
    {dialog && <div className="pp-shade"><section className="study-dialog" role="dialog" aria-modal="true">
      <header><h2>{dialog==="papers"?"选择文献":dialog==="fields"?"调整维度":"核对发送范围"}</h2><button aria-label="关闭" onClick={()=>setDialog(null)}><X size={17}/></button></header>
      {dialog==="papers" && <>
        <p>勾选 2–5 篇。摘要单独标注，书目不参与正文分析。补全文会保存到文献库，配置 MinerU 后会上传原文件并使用额度。</p>
        <details className="study-register">
          <summary>添加书目或摘要</summary>
          <form onSubmit={e=>{
            e.preventDefault();
            const form=e.currentTarget, data=new FormData(form);
            const get=(name:string)=>String(data.get(name)||"").trim();
            try {
              const id=onRegister({title:get("title"),authors:get("authors").split(/[,，;；]/).map(a=>a.trim()).filter(Boolean),
                year:get("year")?Number(get("year")):null,doi:get("doi")||undefined,abstract:get("abstract")||undefined});
              change(old=>({...old,ids:Array.from(new Set([...old.ids,id])).slice(0,5)}));
              form.reset(); form.closest("details")?.removeAttribute("open");setIssue("");setSearch("");
            }catch(error){setIssue(error instanceof Error?error.message:"未能保存书目");}
          }}>
            <input required name="title" aria-label="书目题名" placeholder="论文题名（必填）" maxLength={300}/>
            <input name="authors" aria-label="书目作者" placeholder="作者，多人用逗号分隔" maxLength={300}/>
            <input name="year" aria-label="书目年份" type="number" placeholder="年份" min={1000} max={9999}/>
            <input name="doi" aria-label="书目 DOI" placeholder="DOI（可选）" maxLength={250}/>
            <textarea aria-label="书目摘要" name="abstract" maxLength={6000} placeholder="有摘要可粘贴于此。没有全文时只引用摘要。"/>
            <button type="submit">保存到文献库</button>
          </form>
        </details>
        {issue && <span role="alert">{issue}</span>}
        <input aria-label="筛选文献" placeholder="输入题名、作者或 DOI" value={search} onChange={e=>setSearch(e.target.value)}/>
        <div className="study-list">{sorted.map(p=><div className="study-pick" key={p.id}>
          <label><input type="checkbox" aria-label={p.title} checked={s.ids.includes(p.id)} disabled={!s.ids.includes(p.id)&&chosen.length>=5} onChange={()=>selectMaterial(p.id)}/>
          <span>{p.title}<small>{[p.year,p.doi,scopeLabels[scopeOf(p)]].filter(Boolean).join(" · ")}</small></span></label>
          {scopeOf(p)!=="ready" && <label className="study-file">补全文<input type="file" accept=".pdf" hidden onChange={async e=>{
            const file=e.target.files?.[0];if(!file)return;
            e.target.value="";
            try {
              const id=await onAttach(p.id,file);
              change(old=>({...old,ids:Array.from(new Set([...old.ids.filter(i=>i!==p.id),id])).slice(0,5),selected:[]}));
              setIssue("已关联本地文件。请在文献库查看解析状态。");
            } catch(error){setIssue(error instanceof Error?error.message:"导入失败");}
          }}/></label>}
        </div>)}</div>
        {!sorted.length && <p>未找到文献，请先导入材料。</p>}
        <footer><span>{chosen.length}/5 篇</span><button className="study-primary" disabled={chosen.length<2} onClick={()=>setDialog(null)}>查看对比</button></footer>
      </>}
      {dialog==="fields" && <>
        <p>选择适合研究问题的维度，也可以添加自定义维度。</p>
        <div className="study-fieldsets"><button onClick={()=>patch({fields:[...dimensions]})}>实证研究</button><button onClick={()=>patch({fields:defaults})}>通用论文</button></div>
        <div className="study-options">{Array.from(new Set([...dimensions,...s.fields])).map(k=>
          <label key={k}><input type="checkbox" disabled={s.fields.includes(k)?s.fields.length===1:s.fields.length>=20} checked={s.fields.includes(k)} onChange={()=>patch({fields:toggle(s.fields,k),active:undefined})}/>{k}</label>)}</div>
        <form onSubmit={e=>{e.preventDefault();const k=custom.trim();if(k&&!s.fields.includes(k))patch({fields:[...s.fields,k]});setCustom("");}}>
          <input maxLength={48} aria-label="自定义维度" placeholder="例如 · 信息泄露风险" value={custom} onChange={e=>setCustom(e.target.value)}/>
          <button type="submit" disabled={s.fields.length>=20||!custom.trim()}><Plus size={14}/>添加</button></form>
        <footer><span>{s.fields.length}/20 项</span><button className="study-primary" onClick={()=>setDialog(null)}>完成</button></footer>
      </>}
      {dialog==="preview" && <>
        <p>将向 {model} 发送研究问题、维度及下列论文的编号、题名和所选原文片段。仅使用当前材料，不联网检索。已完成的片段会复用。</p>
        {recheck && <p>只重读含未匹配引文的片段，已定位的原句和你的核对记录会保留。</p>}
        <div className="study-list">{targets.map(({p,needed,column})=><details key={p.id}>
          <summary>{p.title} · {availabilityLabel(p,column)} · {needed.length} 次请求</summary>
          {needed.map(seg=><details key={seg.index}><summary>第 {seg.index+1} 段 · {seg.blocks.length} 个阅读块</summary>
            <p>本次提取 · {seg.fields.join("、")}</p>
            {seg.blocks.map(b=><p key={b.id}>{b.pageNumber?`第 ${b.pageNumber} 页`:"摘要"} · {b.text}</p>)}</details>)}
        </details>)}</div>
        <p>预计 {count} 次按量计费请求。{ceiling>count && <>若回复被截断或格式不完整，将按维度分两组补齐，总计最多 {ceiling} 次请求。</>}停止后已发出的请求仍可能计费。</p>
        <footer><button onClick={()=>setDialog(null)}>返回</button>
          {available ?<button className="study-primary" disabled={!count} onClick={()=>void run()}>确认提取</button>:<button onClick={()=>{setDialog(null);onSettings();}}>配置模型服务</button>}</footer>
      </>}
    </section></div>}
  </main>;
}
