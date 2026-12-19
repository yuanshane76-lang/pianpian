import { getDocumentSourceSignature, type DocumentBlock } from "./documentBlocks";
import { type EvidenceColumn, type EvidenceFact } from "./comparisonTypes";
import { evidenceFrom, versionOf, normalizeQuote } from "./evidence";
import type { PaperRecord } from "./library";

export interface Segment {
  index: number;
  blocks: DocumentBlock[];
  paperId: string;
  revision: string;
  question: string;
  fields: string[];
}
export interface SegmentResult { facts: EvidenceFact[]; rejected: number; missing: string[] }

export function scopeOf(paper: PaperRecord) {
  if (paper.parseStatus === "ready" && paper.blockData?.length) return "ready";
  if (paper.abstract && !paper.blockData?.length) return "abstract";
  return paper.recordType === "reference" || !paper.originalId ? "metadata" : "unavailable";
}
const cues = /(?:method|result|compar|limitation|test |evidence|appendix|evaluat|方法|结果|限制|验证|附录)/i;

// Prioritize relevant paragraphs without dropping the rest of the document.
export function planStudy(paper: PaperRecord, question: string, fields: string[]): Segment[] {
  const scope = scopeOf(paper);
  const source: DocumentBlock[] = scope === "ready" ? paper.blockData! : scope === "abstract" ?
    [{ id:"@abstract", pageNumber:0, order:0, kind:"paragraph", text:paper.abstract! }] : [];
  const tokens = question.toLowerCase().match(/[a-z0-9]{3,}|[\u4e00-\u9fff]{2,6}/g) || [];
  const parts: Segment[] = [];
  const revision = versionOf(paper);
  let size = 0;
  const limit = 18000;
  for (const block of source) {
    const text = normalizeQuote(block.text);
    for (let from = 0; from < text.length; from += limit - 200) {
      const slice = text.slice(from, from + limit);
      if (!parts.length || size + slice.length > limit || parts[parts.length - 1].blocks.length >= 90) {
        parts.push({ index:parts.length, blocks:[], question, paperId:paper.id, revision, fields });
        size = 0;
      }
      parts[parts.length - 1].blocks.push({ ...block, text:slice });
      size += slice.length;
      if (from + limit >= text.length) break;
    }
  }
  const score = (part: Segment) => {
    const text = part.blocks.map(b => b.text).join(" ").toLowerCase();
    return Number(cues.test(text)) + tokens.filter(token => text.includes(token)).length * 2;
  };
  return parts.sort((a,b) => score(b)-score(a) || a.index-b.index);
}

export function analysisKey(paper: PaperRecord, question:string, fields:string[], model:string) {
  return getDocumentSourceSignature([{ id:paper.id, kind:"paragraph", pageNumber:0, text:JSON.stringify([
    "study-1", versionOf(paper), paper.title, scopeOf(paper), model, question.trim(), [...fields].sort(),
  ]) }]);
}

function string(value: unknown, max=400) {
  return typeof value === "string" ? normalizeQuote(value).slice(0,max) : "";
}

export function parseSegment(paper:PaperRecord, part:Segment, raw:string): SegmentResult {
  if (paper.id !== part.paperId || part.revision !== versionOf(paper)) throw Error("材料发生变化，请重新分析。");
  let data;
  try { data = JSON.parse(raw.trim().replace(/^```(?:json)?\s*/i,"").replace(/\s*```$/, "")); }
  catch { throw Error("返回格式不完整，请重试此篇。"); }
  if (!Array.isArray(data?.facts)) throw Error("没有收到结构化证据，请重试。");
  const facts: EvidenceFact[] = [];
  for (const item of data.facts.slice(0,60)) {
    if (!item || item.paperId !== paper.id || !part.fields.includes(item.dimension)) continue;
    const statement = string(item.statement);
    const quote = string(item.quote,700);
    const block = part.blocks.find(block=>block.id===item.blockId);
    if (!statement || !quote || !block || !normalizeQuote(block.text).includes(quote)) continue;
    const ref = evidenceFrom(paper, block.id, quote, part.revision);
    if (ref.status !== "located" && ref.status !== "abstract" && ref.status !== "unplaced") continue;
    const fact:EvidenceFact = { dimension:item.dimension, statement, value:string(item.value,125), ref };
    if (item.dimension==="结论" && ["positive","negative","neutral","uncertain"].includes(item.direction)) fact.direction=item.direction;
    if (item.dimension==="方法来源" && ["cites","reuses","extends"].includes(item.lineage?.relation) && string(item.lineage.title)) {
      fact.lineage = { relation:item.lineage.relation, title:string(item.lineage.title,220) };
    }
    facts.push(fact);
  }
  const rejected = data.facts.length - facts.length;
  const missing: string[] = [];
  // A missing dimension name is only an unsuccessful search. Display explicit
  // non-disclosure as a fact with its own checkable source, never a bare claim.
  for (const item of (Array.isArray(data.missing) ? data.missing : []).slice(0,20)) {
    if (!item || item.paperId!==paper.id || !part.fields.includes(item.dimension)) continue;
    const block=part.blocks.find(b=>b.id===item.blockId);
    const quote=string(item.quote,700);
    if (!block || !quote || !normalizeQuote(block.text).includes(quote) ||
        !/\b(?:not (?:reported|disclosed|provided)|do not report|did not report|unreported)\b|未(?:报告|披露|提供)/i.test(quote)) continue;
    const ref=evidenceFrom(paper,block.id,quote,part.revision);
    if (ref.status!=="located") continue;
    missing.push(item.dimension);
    facts.push({dimension:item.dimension,statement:"论文未报告（请核对原句）",value:"",ref});
  }
  return {facts,rejected,missing};
}

export function retrySegment(previous:SegmentResult|undefined, next:SegmentResult):SegmentResult {
  if (!previous?.rejected) return next;
  const facts = [...previous.facts];
  for (const f of next.facts) {
    if (!facts.some(item=>item.dimension===f.dimension && item.ref.blockId===f.ref.blockId &&
      item.ref.quote===f.ref.quote && item.statement===f.statement)) facts.push(f);
  }
  return {...next,facts};
}

export function combineSegments(paper:PaperRecord, total:number, parts:SegmentResult[], error?:string): EvidenceColumn {
  const facts: EvidenceFact[] = [];
  const rejected = parts.reduce((n,p)=>n+p.rejected,0);
  for (const part of parts) for (const f of part.facts) {
    if (!facts.some(item=>item.dimension===f.dimension && item.ref.blockId===f.ref.blockId &&
        item.ref.quote===f.ref.quote && item.statement===f.statement)) facts.push(f);
  }
  const incomplete = Boolean(error) || total > parts.length || rejected>0;
  const status = !total || (!parts.length && !error) ? scopeOf(paper) : !parts.length ? "failed" : incomplete ? "partial" : scopeOf(paper);
  const missing = !incomplete && status==="ready" && parts.length
    ? parts[0].missing.filter(k=>parts.every(part=>part.missing.includes(k)) && !facts.some(f=>f.dimension===k)) : [];
  return { paperId:paper.id,revision:versionOf(paper),facts,covered:parts.length,total,status,missing,
    error:[error, rejected ? `${rejected} 条无法核对原句，已排除` : ""].filter(Boolean).join(" · ") || undefined };
}
