import { getDesktopBridge } from "../platform/electron";
import { type Segment, type SegmentResult, comparisonSources, parseSegment, retryableOutput } from "../domain/comparison";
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
async function requestEvidence(paper:PaperRecord, segment:Segment, signal:AbortSignal) {
  const bridge=getDesktopBridge();
  if(!bridge?.stream) throw Error("请在篇篇桌面版配置模型后重试。");
  if(signal.aborted) throw new DOMException("已停止","AbortError");
  const output=await bridge.stream<string>("zhiyan:ai:run",{
    operation:"comparison",question:segment.question,dimensions:segment.fields,
    paper:{id:paper.id,title:paper.title,blockData:comparisonSources(segment)},
  },()=>{},cancel=>{
    signal.addEventListener("abort",cancel,{once:true});
    return ()=>signal.removeEventListener("abort",cancel);
  });
  if(signal.aborted) throw new DOMException("已停止","AbortError");
  return parseSegment(paper,segment,output);
}

// Limit a failed response to one split. Network, billing, permission and
// cancellation errors never trigger a second submission.
export function maxSegmentRequests(part: Segment) {
  return part.fields.length > 1 ? 3 : 1;
}

export async function fetchSegment(paper:PaperRecord, part:Segment, signal:AbortSignal,
  checkpoint:(partial:SegmentResult)=>void, progress:(group:1|2)=>void):Promise<SegmentResult> {
  try {
    return await requestEvidence(paper,part,signal);
  } catch(error) {
    if(signal.aborted || !retryableOutput(error) || maxSegmentRequests(part)===1) throw error;
  }
  const middle=Math.ceil(part.fields.length/2);
  const pendingFields=part.fields.slice(middle);
  progress(1);
  const first=await requestEvidence(paper,{...part,fields:part.fields.slice(0,middle)},signal);
  checkpoint({...first,pendingFields});
  progress(2);
  return requestEvidence(paper,{...part,fields:pendingFields},signal);
}
