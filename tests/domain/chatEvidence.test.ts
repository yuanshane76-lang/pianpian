import {it,expect} from "vitest";
import {chatEvidence} from "../../src/domain/chatEvidence";
import {versionOf} from "../../src/domain/evidence";
import type {PaperRecord} from "../../src/domain/library";

it("only accepts the versioned, actually read citation for each paper",()=>{
  const papers=["A","B"].map(id=>({id,title:id,authors:[],year:2020,
    blockData:[{id:"same",pageNumber:2,kind:"paragraph",text:"Source "+id}]} as unknown as PaperRecord));
  const refs=papers.map(p=>({paperId:p.id,blockId:"same",referenceId:p.id+"::same",quote:"Source "+p.id,
    revision:versionOf(p),pageNumber:2}));
  const parsed=chatEvidence("对比[引用:A::same][引用:B::same][引用:C::no]",refs,papers);
  expect(parsed.refs.map(r=>r.status)).toEqual(["located","located","unverified"]);
  expect(parsed.refs.map(r=>r.quote)).toEqual(["Source A","Source B",""]);
  expect(parsed.text).toEqual("对比〔引用待核对〕");
  expect(chatEvidence("[引用:same]",refs,papers,"A").refs[0].title).toBe("A");
  expect(chatEvidence("[引用:same]",refs,papers.slice(1),"A").refs[0].status).toBe("missing");
  expect(chatEvidence("[引用:same]",[{...refs[0],revision:"old"}],papers,"A").refs[0].status).toBe("stale");
  expect(chatEvidence("[引用:B::same]",[{...refs[0],referenceId:"B::same"}],papers).refs[0].status).toBe("unverified");
});
