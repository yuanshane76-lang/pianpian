import { describe, expect, it } from "vitest";
import {
  buildLibraryWikiIndex, ingestPaperWikiPages, parseLibraryWikiPages, type LibraryWikiPage,
  confirmWikiPage, detachWikiPaper, mergeWikiPages, removeWikiPaper, splitWikiPage, wikiSuggestions,
} from "../../src/domain/libraryWiki";
import { parseKnowledgeEntries } from "../../src/domain/paperWiki";

function add(pages: LibraryWikiPage[], id: string, title: string, text = id, quote = text, signature = id) {
  return ingestPaperWikiPages(pages, {
    paperId: id, paperTitle: `Paper ${id}`, contentSignature: signature,
    points: [{ kind: "method", title, statement: text,
      anchors: [{ blockId: "same", pageNumber: 2, quote }] }],
  }).pages;
}

describe("concept identity", () => {
  it.each([["Transformer", "Transformer-XL"], ["C", "C++"], ["C#", "C++"], ["α+β", "α−β"]])(
    "keeps %s apart from %s", (left, right) => {
      const pages = add(add([], "A", left), "B", right);
      expect(pages).toHaveLength(2);
      expect(new Set(pages.map((p) => p.id)).size).toBe(2);
    },
  );

  it("does not swallow variants from a single paper before wiki ingest", () => {
    const entries = ["Transformer", "Transformer-XL", "C", "C++"].map((title) =>
      ({ kind: "method", title, anchorBlockIds: ["x"] }));
    const result = parseKnowledgeEntries(JSON.stringify({ entries }), [
      { id: "x", text: "C and C++", order: 0, kind: "paragraph", pageNumber: 1 },
    ]);
    expect(result.entries.map((e) => e.title)).toEqual(entries.map((e) => e.title));
  });

  it("preserves conflicting statements and quotes in both orders", () => {
    const a = (p: LibraryWikiPage[]) => add(p, "A", "情感因子", "正向关联", "Positive association.");
    const b = (p: LibraryWikiPage[]) => add(p, "B", "情感因子", "负向关联", "Negative association.");
    const forward = b(a([]))[0];
    const reverse = a(b([]))[0];
    expect(forward.summary).toEqual(reverse.summary);
    for (const page of [forward, reverse]) {
      expect(Object.keys(page.occurrences)).toEqual(["A", "B"]);
      expect(page.occurrences.A.citations[0].quote).toBe("Positive association.");
      expect(page.occurrences.B.citations[0].quote).toBe("Negative association.");
      expect(page.occurrences.A.statements).toEqual(["正向关联"]);
      expect(page.occurrences.B.statements).toEqual(["负向关联"]);
    }
  });
});

const reopen = (pages: LibraryWikiPage[]) => parseLibraryWikiPages(JSON.parse(JSON.stringify(pages)));

describe("assisted and manual concept review", () => {
  it("uses only a definition in a real quote to link a translated alias", () => {
    const chinese = (pages: LibraryWikiPage[], quote: string) =>
      add(pages, "A", "普通最小二乘法", "普通最小二乘法（OLS）", quote);
    const acronym = (pages: LibraryWikiPage[]) => add(pages, "B", "OLS", "选择一个模型", "We used OLS.");
    const suggestions = (pages: LibraryWikiPage[]) =>
      wikiSuggestions(pages[0], buildLibraryWikiIndex(pages));
    const noProof = chinese(acronym([]), "OLS and another method.");
    expect(noProof).toHaveLength(2);
    expect(suggestions(noProof)).toHaveLength(0);
    const quote = "我们采用普通最小二乘法（OLS）进行回归。";
    for (const pages of [chinese(acronym([]), quote), acronym(chinese([], quote))]) {
      expect(pages).toHaveLength(2);
      expect(suggestions(pages)[0].evidence).toMatchObject({ paperId: "A", blockId: "same", quote });
    }
  });

  it("distinguishes near titles from an explicit relationship", () => {
    const p = add(add([], "A", "Transformer"), "B", "Transformer-XL");
    const [suggested] = wikiSuggestions(p[0], buildLibraryWikiIndex(p));
    expect(suggested.other.title).toEqual("Transformer-XL");
    expect(suggested.evidence).toBeUndefined();
  });

  it("restores a manual merge after import and splits it even when the same paper used both terms", () => {
    const pair = add(add([], "A", "Transformer", "同一论文的原始模型"), "A", "Transformer-XL", "带记忆的变体");
    const together = reopen(mergeWikiPages(pair, pair[0].id, pair[1].id));
    expect(together).toHaveLength(1);
    expect(together[0].aliases).toEqual(["Transformer-XL"]);
    expect(together[0].occurrences.A.statements).toHaveLength(2);
    const newPaper = add(together, "B", "Transformer-XL", "新增例子");
    expect(newPaper).toHaveLength(1);
    const separate = reopen(splitWikiPage(newPaper, together[0].id));
    expect(separate[0].occurrences.A.statements).toEqual(["同一论文的原始模型"]);
    expect(separate[0].occurrences.B).toBeUndefined();
    expect(separate[1].occurrences.A.statements).toEqual(["带记忆的变体"]);
    expect(separate[1].occurrences.B.statements).toEqual(["新增例子"]);
    expect(add(separate, "B", "Transformer-XL", "新增例子")).toHaveLength(2);
  });

  it("flags legacy ambiguity without guessing, then remembers the user's detached source", () => {
    const old = add(add([], "A", "C", "A 证据"), "B", "C", "B 证据");
    delete old[0].needsReview;
    const upgraded = reopen(old);
    expect(upgraded[0].needsReview).toBe(true);
    expect(upgraded[0].occurrences.B.statements).toEqual(["B 证据"]);
    const split = detachWikiPaper(upgraded, upgraded[0].id, "B", "C++");
    const restored = reopen(confirmWikiPage(split, upgraded[0].id));
    expect(restored.every((p) => !p.needsReview)).toBe(true);
    expect(restored.map((p) => p.title)).toEqual(["C", "C++"]);
    expect(restored[0].occurrences.B).toBeUndefined();
    expect(restored[1].occurrences.B.statements).toEqual(["B 证据"]);
    expect(reopen(restored)).toEqual(restored);
  });

  it("keeps the chosen same-name paper separate when the same source is extracted again", () => {
    const old = add(add([], "A", "MAD"), "B", "MAD");
    const split = detachWikiPaper(old, old[0].id, "B", "MAD");
    const restored = add(reopen(split), "B", "MAD", "新证据", "New text", "updated");
    expect(restored).toHaveLength(2);
    expect(restored[0].occurrences.B).toBeUndefined();
    expect(restored[1].occurrences.B.statements).toEqual(["新证据"]);
  });

  it("removes outdated or deleted quotes, including manually grouped members", () => {
    const separate = add(add([], "A", "OLS"), "B", "Least squares");
    const merged = mergeWikiPages(separate, separate[0].id, separate[1].id);
    const retained = reopen(removeWikiPaper(merged, "A"));
    expect(retained).toHaveLength(1);
    expect(retained[0].title).toBe("Least squares");
    expect(retained[0].occurrences.A).toBeUndefined();
    const replaced = add(merged, "A", "New topic", "新说法", "New", "new");
    expect(replaced.map((p) => p.title)).toEqual(["Least squares", "New topic"]);
  });
});
