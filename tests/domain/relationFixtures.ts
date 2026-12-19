import studies from "../../scripts/fixtures/studies.json";
import { type EvidenceColumn, type EvidenceFact } from "../../src/domain/comparisonTypes";
import { evidenceFrom, versionOf } from "../../src/domain/evidence";
import type { PaperRecord } from "../../src/domain/library";

export type Study = keyof typeof studies;

export function syntheticPaper(id: Study): PaperRecord {
  const item = studies[id];
  return {
    id, title: item.title, year: item.year, authors: "authors" in item ? item.authors : [`Example ${id}`],
    doi: "doi" in item ? item.doi : undefined, abstract: "abstract" in item ? item.abstract : undefined,
    sourcePath: "", importedAt: "", groupId: "", favorite: false, blocks: item.blocks.length,
    blockData: item.blocks.map(([blockId, page, kind, text], order) => ({
      id: String(blockId), pageNumber: Number(page), order, kind: kind === "table" ? "table" : "paragraph", text: String(text),
    })),
  };
}

export function syntheticColumn(paper: PaperRecord): EvidenceColumn {
  const facts: EvidenceFact[] = [];
  const add = (dimension: string, value: string, id: string, extra?: Partial<EvidenceFact>) => {
    const block = paper.blockData?.find((b) => b.id === id)!;
    facts.push({ dimension, value, statement: value, ref: evidenceFrom(paper, id, block.text), ...extra });
  };
  if (paper.blocks) {
    const monthly = paper.id === "B";
    add("研究对象", paper.id === "E" ? "日本股票" : "美国股票", "method");
    add("样本与时间", "2010–2019", "method");
    add("方法", "普通最小二乘法", "method");
    add("预测目标与期限", monthly ? "次月收益" : "次日收益", paper.id === "E" ? "test" : "method");
    add("信息可用时间", monthly ? "月末" : "收盘前", paper.id === "E" ? "test" : "method");
    if (paper.id !== "E") {
      add("指标", "回归系数", "test");
      add("检验条件", "5% 双侧 t 检验", "test");
    } else {
      add("方法来源", "扩展至日本市场", "method", { lineage: { relation: "extends", title: studies.A.title } });
    }
    const direction = paper.id === "B" || paper.id === "D" ? "negative" : "positive";
    add("结论", direction === "negative" ? "负向" : "正向", "result", { direction });
  }
  return {
    paperId: paper.id, revision: versionOf(paper),
    status: paper.abstract ? "abstract" : !paper.blocks ? "metadata" : "ready",
    covered: paper.blocks ? 1 : 0, total: 1, missing: [], facts,
  };
}

export function fixture(...ids: Study[]) {
  const papers = ids.map(syntheticPaper);
  const columns = papers.map(syntheticColumn);
  return { papers, columns };
}
