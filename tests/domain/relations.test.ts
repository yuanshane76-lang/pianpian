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
    const { papers } = fixture("A", "D");
    const changed = papers[1];
    changed.blockData = changed.blockData!.map((b) => b.id === "method"
      ? { ...b, text: b.text.replace("before the close", "after the close") } : b);
    const columns = papers.map(syntheticColumn);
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

describe("the quote must support the relation in its actual sentence", () => {
  it.each([
    ["We do not extend the method of Daily Signals (2020).", "extend the method of Daily Signals (2020)."],
    ["We don't extend the method of Daily Signals (2020).", "extend the method of Daily Signals (2020)."],
    ["We could extend the method of Daily Signals (2020).", "extend the method of Daily Signals (2020)."],
    ["We extend the method of Daily Signals Revisited.", "extend the method of Daily Signals"],
    ["We do not extend the method of Daily Signals. They extend the method of Daily Signals.", "extend the method of Daily Signals."],
  ])("does not create a method arrow from the clipped quote in %s", (text, quote) => {
    const { papers } = fixture("A", "E");
    const e = papers[1];
    e.blockData = e.blockData!.map((b) => b.id === "method" ? { ...b, text } : b);
    const cols = papers.map(syntheticColumn);
    const lineage = cols[1].facts.find((f) => f.lineage)!;
    lineage.ref = evidenceFrom(e, "method", quote);
    expect(lineage.ref.status).toBe("located");
    expect(discoverRelations(papers, cols, "evolution")[0].directed).toBe(false);
  });

  it.each([
    ["The estimated effect was not significantly negative.", "significantly negative."],
    ["The response was negative but statistically inconclusive.", "negative"],
    ["We did not observe a negative effect.", "a negative effect."],
    ["Negative controls were used.", "Negative controls"],
    ["We did not see a negative effect. An earlier study did see a negative effect.", "a negative effect."],
    ["样本外收益未呈显著负相关。", "负相关"],
  ])("does not treat a partial match as an opposing result in %s", (text, quote) => {
    const { papers } = fixture("A", "D");
    const d = papers[1];
    d.blockData = d.blockData!.map((b) => b.id === "result" ? { ...b, text } : b);
    const columns = papers.map(syntheticColumn);
    const result = columns[1].facts.find((f) => f.dimension === "结论")!;
    result.ref = evidenceFrom(d, "result", quote);
    expect(result.ref.status).toBe("located");
    expect(discoverRelations(papers, columns, "opinions")[0].label).toBe("方向待核对");
  });

  it("accepts an unambiguous shortened positive/negative result, including its full sentence", () => {
    const { papers, columns } = fixture("A", "D");
    const result = columns[1].facts.find((f) => f.dimension === "结论")!;
    result.ref = evidenceFrom(papers[1], "result", "significantly negative.");
    const pair = discoverRelations(papers, columns, "opinions")[0];
    expect(pair.label).toBe("疑似分歧");
    expect(pair.rows[0].b?.ref.quote).toBe("The association is significantly negative.");
  });

  it("does not report a difference where the sources explicitly use one acronym", () => {
    const { papers, columns } = fixture("A", "D");
    columns[1].facts.find((f) => f.dimension === "方法")!.value = "OLS";
    expect(discoverRelations(papers, columns, "opinions")[0].label).toBe("疑似分歧");
    columns[1].facts.find((f) => f.dimension === "方法")!.value = "LASSO";
    expect(discoverRelations(papers, columns, "opinions")[0].label).toBe("信息不足");
  });

  it("checks arbitrary method expansions against the text, not a fixed abbreviation dictionary", () => {
    const { papers } = fixture("A", "D");
    for (const paper of papers) {
      paper.blockData = paper.blockData!.map((b) => b.id === "method"
        ? { ...b, text: b.text.replace("ordinary least squares (OLS)", "generalized method of moments (GMM)") } : b);
    }
    const columns = papers.map(syntheticColumn);
    columns[0].facts.find((f) => f.dimension === "方法")!.value = "generalized method of moments";
    columns[1].facts.find((f) => f.dimension === "方法")!.value = "GMM";
    expect(discoverRelations(papers, columns, "opinions")[0].label).toBe("疑似分歧");
  });

  it("distinguishes future outcomes in a result from a hypothetical extension", () => {
    const { papers } = fixture("A", "D");
    papers[1].blockData = papers[1].blockData!.map((b) => b.id === "result"
      ? { ...b, text: "The association with future returns was significantly negative." } : b);
    expect(discoverRelations(papers, papers.map(syntheticColumn), "opinions")[0].label).toBe("疑似分歧");
  });

  it("does not assert conflicting timing based on an unsupported model value", () => {
    const { papers, columns } = fixture("A", "D");
    columns[1].facts.find((f) => f.dimension === "信息可用时间")!.value = "收盘后";
    expect(discoverRelations(papers, columns, "opinions")[0].label).toBe("信息不足");
  });
});
