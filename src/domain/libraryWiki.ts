import type { WikiAnchor, WikiEntryKind } from "./paperWiki";

/**
 * 论文库级知识库（化用 Obsidian）：概念/方法页跨论文聚合，每条论述带原文块锚点。
 * 阶段一全部本地组装——判重合并、链接与反向链接都是代码计算，不调模型。
 */
export const LIBRARY_WIKI_STORAGE_VERSION = "library-wiki-v1";

/** 进入库级 wiki 的条目类型：跨论文可复用的知识原子；发现/局限等属于单篇论证，不入库。 */
export const LIBRARY_PAGE_KINDS: WikiEntryKind[] = ["concept", "method"];

export interface LibraryWikiCitation {
  paperId: string;
  paperTitle: string;
  blockId: string;
  pageNumber: number;
  quote: string;
}

export interface LibraryWikiOccurrence {
  paperId: string;
  paperTitle: string;
  /** 论文文档签名：论文重新解析后内容变化，占位被替换而不是重复追加。 */
  contentSignature: string;
  generatedAt: string;
  statements: string[];
  citations: LibraryWikiCitation[];
}

export interface LibraryWikiPage {
  id: string;
  kind: WikiEntryKind;
  title: string;
  aliases: string[];
  /** v1 未保存原始词条归属的合并页，仅供人工复核。 */
  needsReview?: boolean;
  /** 只在用户确认合并后保留各成员，禁止递归嵌套。 */
  members?: LibraryWikiPage[];
  summary: string;
  occurrences: Record<string, LibraryWikiOccurrence>;
  updatedAt: string;
}

export interface LibraryWikiIngestPoint {
  kind: WikiEntryKind;
  title: string;
  statement?: string;
  anchors: WikiAnchor[];
}

export interface LibraryWikiIngestSource {
  paperId: string;
  paperTitle: string;
  contentSignature: string;
  points: LibraryWikiIngestPoint[];
}

export interface LibraryWikiIngestResult {
  pages: LibraryWikiPage[];
  createdPages: number;
  mergedPages: number;
}


/** 保留运算符和变体后缀。近似匹配只用于展示建议。 */
export function libraryWikiNormalize(value: string): string {
  return value.normalize("NFC").toLowerCase().trim().replace(/[。！？!?，,；;]+$/gu, "")
    .replace(/(?<=[\p{Script=Han}])\s+(?=[\p{Script=Han}])/gu, "").replace(/\s+/gu, " ");
}

export function libraryWikiPageId(title: string): string {
  return libraryWikiNormalize(title) || "untitled";
}

function uniqueId(pages: LibraryWikiPage[], base: string): string {
  const taken = new Set(pages.flatMap((p) => members(p).map((m) => m.id)));
  let id = base;
  let suffix = 2;
  while (taken.has(id)) id = `${base}-${suffix++}`;
  return id;
}

function members(page: LibraryWikiPage): LibraryWikiPage[] {
  return page.members ?? [page];
}

/** 不把最近一篇论文的发现显示为所有论文的共同结论。 */
function summarize(page: LibraryWikiPage): LibraryWikiPage {
  const sorted = Object.values(page.occurrences).sort((a, b) => a.paperId.localeCompare(b.paperId, "en"));
  const summary = sorted.length > 1
    ? `共 ${sorted.length} 篇论文涉及此主题，请逐篇核对论述与原文。`
    : sorted[0]?.statements.join(" · ") || page.summary;
  return { ...page, summary, occurrences: Object.fromEntries(sorted.map((o) => [o.paperId, o])) };
}

function combineOccurrences(previous: LibraryWikiOccurrence | undefined, fresh: LibraryWikiOccurrence) {
  if (!previous || previous.contentSignature !== fresh.contentSignature) return fresh;
  const citations = new Map([...previous.citations, ...fresh.citations].map((c) => [c.blockId, c]));
  return {
    ...fresh,
    statements: [...new Set([...previous.statements, ...fresh.statements])],
    citations: [...citations.values()],
  };
}

/** 人工合并只改展示，保留原始成员及各自的引用。即使两词出自同一篇论文，也可完整拆回。 */
function group(parts: LibraryWikiPage[]): LibraryWikiPage {
  const [first, ...rest] = parts;
  if (!rest.length) return first;
  const occurrences = { ...first.occurrences };
  for (const member of rest) {
    for (const value of Object.values(member.occurrences)) {
      occurrences[value.paperId] = combineOccurrences(occurrences[value.paperId], value);
    }
  }
  const aliases = [...new Set(parts.flatMap((p) => [p.title, ...p.aliases]))].filter((title) => title !== first.title);
  return summarize({ ...first, aliases, occurrences, members: parts, needsReview: parts.some((m) => m.needsReview),
    updatedAt: parts.map((p) => p.updatedAt).sort().at(-1)! });
}

export function mergeWikiPages(pages: LibraryWikiPage[], primaryId: string, otherId: string): LibraryWikiPage[] {
  const first = pages.find((p) => p.id === primaryId);
  const other = pages.find((p) => p.id === otherId);
  if (!first || !other || first === other || first.kind !== other.kind || first.needsReview || other.needsReview) return pages;
  const merged = group([...members(first), ...members(other)]);
  return pages.filter((p) => p !== other).map((p) => p === first ? merged : p);
}

export function splitWikiPage(pages: LibraryWikiPage[], id: string): LibraryWikiPage[] {
  return pages.flatMap((page) => page.id === id ? members(page) : [page]);
}

export function confirmWikiPage(pages: LibraryWikiPage[], id: string): LibraryWikiPage[] {
  return pages.map((page) => page.id === id ? { ...page, needsReview: false } : page);
}

/** 旧库没有记录原始词与论文的对应关系，只能在用户指明后按论文拆开。 */
export function detachWikiPaper(pages: LibraryWikiPage[], id: string, paperId: string, name: string): LibraryWikiPage[] {
  const page = pages.find((p) => p.id === id);
  const title = name.trim();
  if (!page || page.members || !title || !page.occurrences[paperId] || Object.keys(page.occurrences).length < 2) return pages;
  const { [paperId]: detached, ...kept } = page.occurrences;
  const updatedAt = new Date().toISOString();
  const remaining = summarize({ ...page, updatedAt, occurrences: kept, summary: page.title,
    aliases: page.aliases.filter((alias) => libraryWikiNormalize(alias) !== libraryWikiNormalize(title)) });
  const separate = summarize({
    id: uniqueId(pages, libraryWikiPageId(title)), kind: page.kind, title, aliases: [], summary: title,
    occurrences: { [paperId]: detached }, updatedAt, needsReview: false,
  });
  return pages.flatMap((p) => p === page ? [remaining, separate] : [p]);
}

export function removeWikiPaper(pages: LibraryWikiPage[], paperId: string): LibraryWikiPage[] {
  return pages.flatMap((page) => {
    if (!page.occurrences[paperId]) return [page];
    const parts = members(page).flatMap((p) => {
      if (!p.occurrences[paperId]) return [p];
      const { [paperId]: removed, ...occurrences } = p.occurrences;
      return Object.keys(occurrences).length ? [summarize({ ...p, occurrences, summary: p.title })] : [];
    });
    return parts.length ? [group(parts)] : [];
  });
}

/** 同名、同类型才自动归集。每篇文献的 ID 与版本分别校验，显式合并后仍更新原来的成员。 */
export function ingestPaperWikiPages(pages: LibraryWikiPage[], source: LibraryWikiIngestSource): LibraryWikiIngestResult {
  const now = new Date().toISOString();
  const next = [...pages];
  let createdPages = 0;
  let mergedPages = 0;
  for (const point of source.points) {
    const title = point.title.trim();
    if (!LIBRARY_PAGE_KINDS.includes(point.kind) || !title || !point.anchors.length) continue;
    const key = libraryWikiNormalize(title);
    const matches = next.flatMap(members).filter((p) => p.kind === point.kind && libraryWikiNormalize(p.title) === key);
    const existing = matches.find((p) => p.occurrences[source.paperId]) ?? matches[0];
    const occurrence: LibraryWikiOccurrence = {
      paperId: source.paperId, paperTitle: source.paperTitle, contentSignature: source.contentSignature,
      generatedAt: now, statements: point.statement ? [point.statement] : [],
      citations: point.anchors.map(({ blockId, pageNumber, quote }) => ({
        paperId: source.paperId, paperTitle: source.paperTitle, blockId, pageNumber, quote,
      })),
    };
    if (!existing) {
      next.push(summarize({
        id: uniqueId(next, libraryWikiPageId(title)), kind: point.kind, title, aliases: [],
        occurrences: { [source.paperId]: occurrence }, updatedAt: now, summary: title, needsReview: false,
      }));
      createdPages++;
    } else {
      const entry = combineOccurrences(existing.occurrences[source.paperId], occurrence);
      const updated = summarize({ ...existing, updatedAt: now,
        occurrences: { ...existing.occurrences, [source.paperId]: entry } });
      const i = next.findIndex((page) => members(page).includes(existing));
      next[i] = group(members(next[i]).map((p) => p === existing ? updated : p));
      mergedPages++;
    }
  }
  // 重新解析后，未再提到的旧词条不保留已失效的引文。
  const current = next.flatMap((page) => {
    if (!page.occurrences[source.paperId]) return [page];
    const parts = members(page).flatMap((p) => {
      const occurrence = p.occurrences[source.paperId];
      return occurrence && occurrence.contentSignature !== source.contentSignature
        ? removeWikiPaper([p], source.paperId) : [p];
    });
    return parts.length ? [group(parts)] : [];
  });
  return { pages: current, createdPages, mergedPages };
}

/** 只在阅读块原句中查找明确的别名。模型转述、词表和标题相似度不能替代原句。 */
export function wikiAliasEvidence(left: LibraryWikiPage, right: LibraryWikiPage): LibraryWikiCitation | undefined {
  if (left.kind !== right.kind || left.id === right.id) return undefined;
  const quotes = [left, right].flatMap((p) => Object.values(p.occurrences)).flatMap((o) => o.citations)
    .filter((c) => /[（(]|简称|又称|即|also known as/i.test(c.quote));
  if (!quotes.length) return undefined;
  const escape = (s: string) => s.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
  const pair = (first: string, second: string) =>
    `${/^\p{Script=Han}/u.test(first) ? "" : "(?<![A-Za-z0-9+#-])"}${escape(first)}\\s*(?:[（(]\\s*${escape(second)}\\s*[）)]|(?:简称|又称|即|also known as)\\s*${escape(second)}(?![\\p{L}\\p{N}+#-]))`;
  const definition = new RegExp(`${pair(left.title, right.title)}|${pair(right.title, left.title)}`, "iu");
  return quotes.find((c) => definition.test(c.quote));
}

export function wikiSuggestions(page: LibraryWikiPage, index: LibraryWikiIndex) {
  const similar = new Set(index.related[page.id]);
  return index.pages.filter((other) => other.kind === page.kind && page.id !== other.id)
    .flatMap((other) => {
      const evidence = wikiAliasEvidence(page, other);
      return evidence || similar.has(other.id) || titleAffinity(page, other) >= 0.8
        ? [{ other, evidence }] : [];
    }).sort((a, b) => Number(Boolean(b.evidence)) - Number(Boolean(a.evidence)));
}

export interface LibraryWikiIndex {
  pages: LibraryWikiPage[];
  /** page -> 它提到的页面（化用 [[双链]]：标题/别名出现在对方论述文本中即成链）。 */
  links: Record<string, string[]>;
  /** page -> 提到它的页面（反向链接）。 */
  backlinks: Record<string, string[]>;
  /** page -> 标题近似的关联页面（包含或字符二元组相似且同类），跨论文星群的桥。 */
  related: Record<string, string[]>;
  totalCitations: number;
}

function pageText(page: LibraryWikiPage): string {
  // 没有论述时摘要可能只是标题，不能由此把 "Transformer-XL" 误判为论文提及 "Transformer"。
  return Object.values(page.occurrences).flatMap((o) => o.statements).join("\n");
}

function titleBigrams(value: string): Set<string> {
  const normalized = libraryWikiNormalize(value);
  const grams = new Set<string>();
  for (let index = 0; index < normalized.length - 1; index += 1) grams.add(normalized.slice(index, index + 2));
  return grams;
}

/** 标题近似度：一方包含另一方（≥3 字）得满分，否则按字符二元组 Jaccard。 */
function titleAffinity(left: { title: string; kind: string }, right: { title: string; kind: string }): number {
  const a = libraryWikiNormalize(left.title);
  const b = libraryWikiNormalize(right.title);
  if (a.length < 2 || b.length < 2) return 0;
  if (a.length >= 3 && b.includes(a)) return 1;
  if (b.length >= 3 && a.includes(b)) return 1;
  const ga = titleBigrams(left.title);
  const gb = titleBigrams(right.title);
  if (!ga.size || !gb.size) return 0;
  let shared = 0;
  for (const gram of ga) if (gb.has(gram)) shared += 1;
  return shared / (ga.size + gb.size - shared);
}

/**
 * 化用 Obsidian 双向链接：页面标题（或别名）出现在其他页面的论述里即建立链接，纯本地计算；
 * 此外标题近似的同类页面（包含或相似度 ≥ 0.3）互为“关联”，把不同论文的星群桥接起来。
 */
export function buildLibraryWikiIndex(pages: LibraryWikiPage[]): LibraryWikiIndex {
  const links: Record<string, string[]> = Object.create(null);
  const backlinks: Record<string, string[]> = Object.create(null);
  const related: Record<string, string[]> = Object.create(null);
  for (const page of pages) {
    links[page.id] = [];
    backlinks[page.id] = [];
    related[page.id] = [];
  }
  const searchable = pages
    .map((page) => ({
      page,
      needles: [page.title, ...page.aliases]
        .map((value) => libraryWikiNormalize(value))
        .filter((value) => value.length >= 2),
    }))
    .filter((entry) => entry.needles.length);
  for (const source of pages) {
    const text = libraryWikiNormalize(pageText(source));
    if (!text) continue;
    for (const target of searchable) {
      if (target.page.id === source.id) continue;
      if (target.needles.some((needle) => text.includes(needle))) {
        links[source.id].push(target.page.id);
        backlinks[target.page.id].push(source.id);
      }
    }
  }
  // 近似关联：同类 + (包含 或 相似度 ≥ 0.3)；每页最多 3 条，按相似度取 top。
  const affinityThreshold = 0.3;
  const maxRelatedPerNode = 3;
  for (const left of pages) {
    const scored: Array<{ id: string; score: number }> = [];
    for (const right of pages) {
      if (right.id === left.id || right.kind !== left.kind) continue;
      if (links[left.id].includes(right.id) || links[right.id].includes(left.id)) continue; // 已有提及线
      const score = titleAffinity(left, right);
      if (score >= affinityThreshold) scored.push({ id: right.id, score });
    }
    scored.sort((first, second) => second.score - first.score || first.id.localeCompare(second.id));
    related[left.id] = scored.slice(0, maxRelatedPerNode).map((entry) => entry.id);
  }
  const sorted = [...pages].sort((left, right) => {
    const leftCount = Object.keys(left.occurrences).length;
    const rightCount = Object.keys(right.occurrences).length;
    return rightCount - leftCount || left.title.localeCompare(right.title, "zh-Hans-CN");
  });
  const totalCitations = pages.reduce(
    (sum, page) => sum + Object.values(page.occurrences).reduce((inner, occurrence) => inner + occurrence.citations.length, 0),
    0,
  );
  return { pages: sorted, links, backlinks, related, totalCitations };
}

/** 供持久化校验的宽松解析：结构不符的页面丢弃，不让单条脏数据拖垮整个知识库。 */
export function parseLibraryWikiPages(value: unknown, leaf = false): LibraryWikiPage[] {
  if (!Array.isArray(value)) return [];
  const pages: LibraryWikiPage[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const source = item as Record<string, unknown>;
    const id = typeof source.id === "string" ? source.id : "";
    const title = typeof source.title === "string" ? source.title.trim() : "";
    if (!id || !title) continue;
    const occurrences: Record<string, LibraryWikiOccurrence> = Object.create(null);
    if (source.occurrences && typeof source.occurrences === "object" && !Array.isArray(source.occurrences)) {
      for (const [paperId, occurrence] of Object.entries(source.occurrences as Record<string, unknown>)) {
        if (!occurrence || typeof occurrence !== "object" || Array.isArray(occurrence)) continue;
        const record = occurrence as Record<string, unknown>;
        if (typeof record.contentSignature !== "string" || !Array.isArray(record.citations)) continue;
        occurrences[paperId] = {
          paperId,
          paperTitle: typeof record.paperTitle === "string" ? record.paperTitle : "",
          contentSignature: record.contentSignature,
          generatedAt: typeof record.generatedAt === "string" ? record.generatedAt : "",
          statements: Array.isArray(record.statements) ? record.statements.filter((item): item is string => typeof item === "string") : [],
          citations: record.citations.filter((citation): citation is LibraryWikiCitation =>
            Boolean(citation) && typeof citation === "object" && typeof (citation as LibraryWikiCitation).blockId === "string"
              && (citation as LibraryWikiCitation).paperId === paperId && typeof (citation as LibraryWikiCitation).quote === "string"),
        };
      }
    }
    const parts = !leaf && Array.isArray(source.members) ? parseLibraryWikiPages(source.members, true) : [];
    if (parts.length > 1 && parts.length === (source.members as unknown[]).length && parts[0].id === id) {
      pages.push(group(parts));
      continue;
    }
    const aliases = Array.isArray(source.aliases) ? source.aliases.filter((item): item is string => typeof item === "string") : [];
    const needsReview = typeof source.needsReview === "boolean"
      ? source.needsReview : aliases.length > 0 || Object.keys(occurrences).length > 1;
    pages.push(summarize({
      id, needsReview,
      kind: source.kind === "method" ? "method" : "concept",
      title,
      aliases,
      summary: typeof source.summary === "string" ? source.summary : "",
      occurrences,
      updatedAt: typeof source.updatedAt === "string" ? source.updatedAt : "",
    }));
  }
  return pages;
}
