import { describe, expect, it } from "vitest";
import { evidenceFrom, versionOf } from "../../src/domain/evidence";
import { discoverRelations, relationNotes } from "../../src/domain/relations";
import { fixture, syntheticColumn } from "./relationFixtures";

describe("evidence-bounded comparison", () => {
  it("distinguishes conditions, comparable disagreement and missing evidence, with stable pairs", () => {
    const { papers, columns } = fixture("A", "B", "C", "D");
    const all = discoverRelations(papers, columns, "opinions");
    expect(all).toHaveLength(6);
    expect(discoverRelations([...papers].reverse(), [...columns].reverse(), "opinions")).toEqual(all);
    const [ab, ac, ad] = all;
    expect(ab.label).toBe("条件不同");
    expect(ab.reason).toMatch(/预测目标与期限.*信息可用时间/);
    expect(ab.rows[0].a?.ref.quote).toContain("next-day returns");
    expect(ab.rows[0].b?.ref.quote).toContain("next-month returns");
    expect(ac.label).toBe("信息不足");
    expect(relationNotes(ac)).toEqual([]);
    expect(ad.label).toBe("疑似分歧");
    expect(ad.comparability).toBe("可比较");
    expect(ad.rows[0].a?.ref.blockId).toBe("result");
    expect(ad.rows[0].b?.ref.blockId).toBe("result");
    expect(ad.rows[0].a?.ref.paperId).toBe("A");
    expect(ad.rows[0].b?.ref.paperId).toBe("D");
  });
  it("does not infer opposition from stale matches, single-sided directions or missing conditions", () => {
    const { papers, columns } = fixture("A", "D");
    const second = columns[1];
    const status = () => discoverRelations(papers, columns, "opinions")[0].label;
    expect(status()).toBe("疑似分歧");
    const result = second.facts.find((f) => f.dimension === "结论")!;
    result.direction = "positive";
    expect(status()).not.toBe("支持");
    result.direction = "negative";
    result.ref.paperId = "A";
    expect(status()).toBe("信息不足");
    result.ref.paperId = "D";
    second.facts = second.facts.filter((f) => f.dimension !== "检验条件");
    expect(status()).toBe("信息不足");
    papers[1].blockData = papers[1].blockData!.map((b) => b.id === "method" ? { ...b, text: "Reparsed method." } : b);
    expect(status()).toBe("信息不足");
  });
  it("distinguishes supporting, complementary and inconclusive results", () => {
    for (const [text, direction, label] of [
      ["The association is significantly positive.", "positive", "支持"],
      ["There is no association.", "neutral", "补充"],
      ["The effect is positive but statistically inconclusive.", "positive", "方向待核对"],
    ] as const) {
      const { papers } = fixture("A", "D");
      const d = papers[1];
      d.blockData = d.blockData!.map((b) => b.id === "result" ? { ...b, text } : b);
      const columns = papers.map(syntheticColumn);
      const result = columns[1].facts.find((f) => f.dimension === "结论")!;
      Object.assign(result, { direction, statement: text, value: direction });
      expect(discoverRelations(papers, columns, "opinions")[0].label).toBe(label);
    }
  });
  it("checks information availability even if six required dimensions match", () => {
    const { papers, columns } = fixture("A", "D");
    columns[1].facts.find((f) => f.dimension === "信息可用时间")!.value = "收盘后";
    expect(discoverRelations(papers, columns, "opinions")[0]).toMatchObject({
      label: "条件不同", reason: expect.stringMatching(/信息可用时间/),
    });
  });
  it("does not let identical short values override distinct horizons in the quotes", () => {
    const { papers, columns } = fixture("A", "B");
    columns[1].facts.forEach((f, i) => { f.value = columns[0].facts[i].value; });
    expect(discoverRelations(papers, columns, "opinions")[0].reason).toContain("预测目标与期限");
  });
  it("does not draw arrows based on a year or title, incomplete clue, or model claim alone", () => {
    const { papers, columns } = fixture("A", "E");
    const read = () => discoverRelations(papers, columns, "evolution")[0];
    expect(read().label).toBe("扩展方法");
    expect(read().rows[0].b?.ref.quote).toContain("We extend");
    const e = papers[1];
    for (const text of ["We do not extend the method of Daily Signals.", "Daily Signals (2020).", "We extend the method of Daily Signals Revisited.", "We extend another method. Daily Signals (2020)."]) {
      e.blockData = e.blockData!.map((b) => b.id === "method" ? { ...b, text } : b);
      columns[1].revision = versionOf(e);
      const lineage = columns[1].facts.find((f) => f.lineage)!;
      lineage.ref = evidenceFrom(e, "method", text);
      expect(read().label).toBe("仅时间顺序");
    }
    e.blockData = e.blockData!.slice(1);
    expect(read().directed).toBe(false);
    expect(discoverRelations([papers[0]], columns, "evolution")).toEqual([]);
  });
  it("accepts explicit references and reuse with a live source on both sides", () => {
    for (const [relation, quote, expected] of [
      ["cites", "We cite Daily Signals (2020).", "明确引用"],
      ["reuses", "We reuse the method of Daily Signals (2020).", "复用方法"],
    ] as const) {
      const { papers, columns } = fixture("A", "E");
      papers[1].blockData = papers[1].blockData!.map((b) => b.id === "method" ? { ...b, text: quote } : b);
      columns[1].revision = versionOf(papers[1]);
      const lineage = columns[1].facts.find((f) => f.lineage)!;
      lineage.lineage!.relation = relation;
      lineage.ref = evidenceFrom(papers[1], "method", quote);
      const [found] = discoverRelations(papers, columns, "evolution");
      expect(found).toMatchObject({ label: expected, directed: true });
      const [left, right] = relationNotes(found);
      expect(left.refs[0].paperId).toBe("A");
      expect(right.refs[0].paperId).toBe("E");
    }
  });
});
