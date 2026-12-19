import type { PaperRecord } from "./library";
import { evidenceFrom, type EvidenceRef, versionOf } from "./evidence";

function resolveMarker(marker:string,candidates:unknown,papers:PaperRecord[],scopeId?:string):EvidenceRef {
  const empty:EvidenceRef = {paperId:"",revision:"",blockId:"",title:"未能核对的引用",authors:[],year:null,quote:"",status:"unverified"};
  if (!Array.isArray(candidates)) return empty;
  // Markers are just presentation. Only the main-process read receipt can attest to a source.
  const entry=candidates.find(item=>item && (scopeId ? item.paperId===scopeId && item.blockId===marker
    : marker===item.referenceId && marker===`${item.paperId}::${item.blockId}`));
  if(!entry || typeof entry.blockId!=="string" || typeof entry.paperId!=="string") return empty;
  const paper=papers.find(p=>p.id===entry.paperId);
  if(!paper) return {...empty,status:"missing",title:"已移除的材料"};
  if(typeof entry.revision!=="string"||typeof entry.quote!=="string") return {...empty,title:paper.title};
  const ref=evidenceFrom(paper,entry.blockId,entry.quote,entry.revision);
  if(versionOf(paper)!==entry.revision || ref.page!==entry.pageNumber) return {...ref,page:entry.pageNumber,status:"stale"};
  return ref;
}

export function chatEvidence(text:string,candidates:unknown,papers:PaperRecord[],scopeId?:string) {
  // Keep tables and the surrounding Markdown together. Unknown markers stay visibly unresolved.
  const refs=new Map<string,EvidenceRef>();
  const clean=text.replace(/\[引用[:：]([^\]\r\n]+)\]/g,(_,marker:string)=>{
    const ref=resolveMarker(marker.trim(),candidates,papers,scopeId);
    refs.set(marker.trim(),ref);
    return ref.status==="located" ? "" : "〔引用待核对〕";
  }).trim();
  return {kind:"inference" as const,text:clean || "篇篇对话摘录",refs:[...refs.values()]};
}
