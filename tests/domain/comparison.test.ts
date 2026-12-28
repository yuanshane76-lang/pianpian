import { describe, expect, it } from "vitest";
import { evidenceFrom, resolveEvidence, versionOf } from "../../src/domain/evidence";
import { planStudy, comparisonSources, parseSegment, combineSegments, retrySegment } from "../../src/domain/comparison";
import type { PaperRecord } from "../../src/domain/library";
import scenarios from "../../scripts/fixtures/studies.json";

const paper = (id: "A"|"B"|"C"|"D"|"E"|"F") => ({
  ...scenarios[id], id, authors: ["Test"], sourcePath: id, importedAt: "", groupId: "", favorite: false,
  originalId: id, parseStatus: "ready", blocks: scenarios[id].blocks.length,
  blockData: scenarios[id].blocks.map(([bid, page, kind, text], i) =>
    ({ id:bid, order:i, pageNumber:page, kind, text,bbox:[0,0,1,1] })),
}) as unknown as PaperRecord;
const a = paper("A"), b = paper("B");
const quote = a.blockData![0].text;
const fact = { dimension: "方法", statement: "以日度样本回归", value: "OLS", blockId:"method", quote, paperId:"A" };

describe("selected and versioned study evidence", () => {
  it("distinguishes a preview of a fresh source from a failed request", () => {
    expect(combineSegments(a,1,[])).toMatchObject({status:"ready",covered:0});
    expect(combineSegments(a,1,[],"服务不可用")).toMatchObject({status:"failed",covered:0});
  });
  it("retains the quote but never promotes a missing slide location to a verified source", () => {
    const slide={...a,sourceFormat:"pptx" as const,blockData:[{...a.blockData![0],bbox:undefined}]};
    const result=parseSegment(slide,planStudy(slide,"估计方法",["方法"])[0],JSON.stringify({facts:[fact]}));
    expect(result.facts).toHaveLength(1);
    expect(result.facts[0].ref).toMatchObject({status:"unplaced",quote});
    expect(result.facts[0].ref.page).toBeUndefined();
    expect(resolveEvidence({...result.facts[0].ref,verified:true},[slide]).verified).toBe(false);
  });
  it("separates identically named blocks and invalidates changed contents", () => {
    const ref = evidenceFrom(a,"method",quote);
    expect(ref.status).toBe("located");
    expect(evidenceFrom(b,"method",quote).status).toBe("unverified");
    expect(resolveEvidence(ref,[b]).status).toBe("missing");
    expect(resolveEvidence(ref,[{ ...b, id:"A" }]).status).toBe("stale");
    expect(resolveEvidence({ ...ref,page:2 },[a]).status).toBe("stale");
    expect(resolveEvidence(ref,[a,b]).verified).not.toBe(true);
    expect(evidenceFrom(a,"result",a.blockData![2].text).page).toBe(2);
  });
  it("rejects unsupported quotations, another paper, or an unread block even if present elsewhere", () => {
    const segment = planStudy(a,"预测",["方法"])[0];
    const parsed = parseSegment(a,segment,JSON.stringify({facts:[fact,{ ...fact,paperId:"B" },{ ...fact,quote:"forged" },{...fact,dimension:"猜测"}]}));
    expect(parsed.facts).toHaveLength(1);
    expect(parsed.rejected).toBe(3);
    expect(parseSegment(a,{...segment,blocks:segment.blocks.slice(1)},JSON.stringify({facts:[fact]})).facts).toHaveLength(0);
    expect(() => parseSegment(a,segment,'not-json')).toThrow();
  });
  it("requires a verified non-disclosure quote instead of trusting an empty model response", () => {
    const a=paper("A"), part=planStudy(a,"研究",["方法"])[0];
    const result=parseSegment(a,part,JSON.stringify({facts:[],missing:["方法"]}));
    expect(combineSegments(a,1,[result]).missing).toEqual([]);
    expect(parseSegment(a,part,JSON.stringify({facts:[],missing:[{dimension:"方法",blockId:"method",quote:"not reported"}]})).missing).toEqual([]);
  });
  it("keeps successful, selected facts when a rejected sibling is retried", () => {
    const a=paper("A"), part=planStudy(a,"研究",["方法"])[0];
    const fact={paperId:"A",blockId:"method",dimension:"方法",quote:part.blocks[0].text,statement:"采用 OLS"};
    const partial=parseSegment(a,part,JSON.stringify({facts:[fact,{...fact,quote:"invalid"}]}));
    expect(partial.rejected).toBe(1);
    const empty={facts:[],missing:[],rejected:0};
    expect(retrySegment(partial,empty)).toEqual({...partial,rejected:0});
    expect(retrySegment(partial,{...partial,rejected:0}).facts).toHaveLength(1);
  });
  it("sends no metadata, keeps an abstract separate and never invents a page", () => {
    expect(planStudy(paper("C"),"研究",["方法"])).toHaveLength(0);
    const f = paper("F");
    const seg = planStudy(f,"研究",["方法"])[0];
    const parsed = parseSegment(f,seg,JSON.stringify({facts:[{...fact,paperId:"F",blockId:"@abstract",quote:f.abstract}]}));
    expect(parsed.facts[0].ref.status).toBe("abstract");
    expect(parsed.facts[0].ref.page).toBeUndefined();
  });
  it("preserves the tail, partial coverage and exact evidence when one segment times out", () => {
    const long = { ...a, blockData:Array.from({length:661},(_,i)=>({ ...a.blockData![0],id:"b"+i, pageNumber:i+1,
      text:i===660 ? "The appendix reports a held-out test in 2018." : "General introduction. ".repeat(18) })) };
    const segments=planStudy(long,"检验条件",["检验条件"]);
    expect(segments.length).toBeGreaterThan(1);
    const part = segments.find(s=>s.blocks.some(block=>block.id==="b660"))!;
    const result = parseSegment(long,part,JSON.stringify({facts:[{ ...fact,dimension:"检验条件",blockId:"b660",quote:long.blockData[660].text }]}));
    const column=combineSegments(long,segments.length,[result],"超时");
    expect(column.revision).toBe(versionOf(long));
    expect(column.facts[0].ref.page).toBe(661);
    expect(column.status).toBe("partial");
    expect(column.missing).toEqual([]);
  });
});

describe("文献对比的原句与覆盖范围", () => {
  it("uses only source IDs from the current paper and segment, without automatically verifying the claim", () => {
    const part=planStudy(a,"方法",["方法"])[0];
    const [source]=comparisonSources(part);
    const linked={sourceId:source.sourceId,statement:"以日度样本回归",dimension:"方法"};
    const r=parseSegment(a,part,JSON.stringify({paperId:"A",facts:[
      linked, {...linked,paperId:"B"}, {...linked,sourceId:"not-sent"}, {...linked,quote:"invalid"},
      {...linked,blockId:"other"}, {...linked,dimension:"未请求的项"},
    ]}));
    expect(r.rejected).toBe(5);
    expect(r.facts).toHaveLength(1);
    expect(r.facts[0].ref).toMatchObject({blockId:source.id,quote:source.text,status:"located"});
    expect(r.facts[0].ref.verified).not.toBe(true);
    expect(parseSegment(a,part,JSON.stringify({paperId:"B",facts:[linked]})).facts).toHaveLength(0);
    expect(parseSegment(a,{...part,index:part.index+1},JSON.stringify({paperId:"A",facts:[linked]})).facts).toHaveLength(0);
  });
  it("anchors long paragraphs to contiguous text, including the final sentence",()=>{
    const block={...a.blockData![0],text:"Results were measured. ".repeat(800)+"这是末尾的结论。"};
    const long={...a,blockData:[block]};
    const parts=planStudy(long,"方法",["方法"]);
    const sources=parts.flatMap(comparisonSources);
    expect(new Set(sources.map(s=>s.sourceId)).size).toBe(sources.length);
    expect(sources.every(s=>s.text.length<=500 && block.text.includes(s.text))).toBe(true);
    expect(sources.at(-1)?.text).toContain("这是末尾的结论。");
    const tail=parts.at(-1)!;
    const r=parseSegment(long,tail,JSON.stringify({paperId:"A",facts:[{
      sourceId:sources.at(-1)?.sourceId,statement:"结论",dimension:"方法",
    }]}));
    expect(r.facts[0].ref.quote).toContain("这是末尾的结论。");
  });
  it("does not call four completed segments incomplete when six proposed quotes were rejected",()=>{
    const ok={facts:[],missing:[],rejected:0};
    const column=combineSegments(a,4,[ok,ok,ok,{...ok,rejected:6}]);
    expect(column).toMatchObject({status:"ready",covered:4,total:4,rejected:6});
    expect(column.error).toBeUndefined();
    expect(combineSegments(a,4,[ok,ok,ok,{...ok,pendingFields:["方法"]}])).toMatchObject({covered:3,status:"partial"});
    expect(combineSegments(a,4,[ok,{...ok,rejected:2}],"模型输出被截断，请缩短所选内容后重试")
      .error).not.toContain("缩短所选内容");
  });
});
