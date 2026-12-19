import { getDesktopBridge } from "../platform/electron";
import { type Segment, type SegmentResult, parseSegment } from "../domain/comparison";
import { dimensions } from "../domain/comparisonTypes";
import type { PaperRecord } from "../domain/library";

export interface Desk {
  ids:string[];
  question:string;
  fields:string[];
  active?:{ id:string; field:string };
  selected:string[];
  checked:string[];
  scroll?:[number,number];
  mode:"matrix"|"opinions"|"evolution";
  topic?:string;
  cache: Record<string, { paperId:string; parts:Record<number,SegmentResult>; error?:string }>;
}
const key="zhiyan-workbench.study.v1";
export function newDesk():Desk {
  return {ids:[],question:"这些研究的结论能直接比较吗？",fields:[...dimensions],mode:"matrix",selected:[],checked:[],cache:{}};
}
export function readDesk():Desk {
  const value=localStorage.getItem(key);
  if (!value) return newDesk();
  const state=JSON.parse(value) as Desk;
  if (!state || ![state.fields,state.ids,state.selected,state.checked].every(Array.isArray) ||
      typeof state.question!=="string" || !state.cache || typeof state.cache!=="object") throw Error("对比记录损坏");
  for (const record of Object.values(state.cache)) {
    if (!record?.parts || Object.values(record.parts).some(part=>!Array.isArray(part?.facts) ||
        !part.facts.every(f=>typeof f?.statement==="string" && typeof f.ref?.quote==="string"))) throw Error("证据记录损坏");
  }
  return state;
}
export function saveDesk(desk:Desk) {
  localStorage.setItem(key,JSON.stringify(desk));
}
export function withoutPaper(desk:Desk,id:string):Desk {
  return {...desk,ids:desk.ids.filter(i=>i!==id),active:desk.active?.id===id ? undefined : desk.active,
    selected:[], checked:desk.checked.filter(k=>!k.startsWith(id+"|")),
    cache:Object.fromEntries(Object.entries(desk.cache).filter(([,row])=>row.paperId!==id))};
}
export async function fetchSegment(paper:PaperRecord, segment:Segment, signal:AbortSignal) {
  const bridge=getDesktopBridge();
  if(!bridge?.stream) throw Error("请在篇篇桌面版配置模型后重试。");
  if(signal.aborted) throw new DOMException("已停止","AbortError");
  const output=await bridge.stream<string>("zhiyan:ai:run",{
    operation:"comparison",question:segment.question,dimensions:segment.fields,
    paper:{id:paper.id,title:paper.title,blockData:segment.blocks.map(({id,kind,text})=>({id,kind,text}))},
  },()=>{},cancel=>{
    signal.addEventListener("abort",cancel,{once:true});
    return ()=>signal.removeEventListener("abort",cancel);
  });
  return parseSegment(paper,segment,output);
}
