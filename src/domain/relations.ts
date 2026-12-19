import type { EvidenceColumn, EvidenceFact } from "./comparisonTypes";
import { getDocumentContentSignature } from "./documentBlocks";
import { normalizeQuote, resolveEvidence, versionOf, type EvidenceRef } from "./evidence";
import type { PaperRecord } from "./library";

export type RelationMode = "opinions" | "evolution";
export type ReviewAction = "accept" | "correct" | "reject";

export interface RelationReview {
  revision: string;
  action: ReviewAction;
  comment: string;
}

type Row = { dimension: string; a?: EvidenceFact; b?: EvidenceFact };
type Source = Pick<PaperRecord, "id" | "title" | "year">;
interface Study extends Source {
  revision: string;
  facts: Map<string, EvidenceFact>;
  issue?: string;
}

export interface Relation {
  key: string;
  revision: string;
  a: Source;
  b: Source;
  mode: RelationMode;
  rows: Row[];
  label: string;
  reason: string;
  comparability?: "可比较" | "条件不同" | "信息不足";
  /** Only a directly evidenced method lineage may display an arrow, from a to b. */
  directed: boolean;
}

const required = ["研究对象", "样本与时间", "方法", "预测目标与期限", "指标", "检验条件"];
const conditions = [...required, "信息可用时间", "样本外验证", "数据来源"];
const statusText: Record<EvidenceColumn["status"], string> = {
  ready: "", abstract: "仅有摘要", metadata: "仅有书目信息", unavailable: "正文不可用",
  failed: "提取失败", partial: "仅检索了部分正文",
};
const normalize = (s: string) => normalizeQuote(s).toLowerCase().replace(/[–—]/g, "-");
const usable = (v: string) => v && !/^(?:未报告|未检索到|不确定|无信息|未知|不详|无|缺失|不适用|unknown|n\/a|not reported)$/iu.test(v.trim());

/** A verbatim fragment may omit the negation or even the end of a paper title.
 * Expand at its original position only. Ambiguous hits never decide a relation. */
function originalSentence(block: string, quote: string): string | undefined {
  const text = normalizeQuote(block);
  const start = text.indexOf(quote);
  if (start < 0 || start !== text.lastIndexOf(quote)) return;
  const end = start + quote.length;
  let from = 0, to = text.length;
  for (const match of text.matchAll(/[。！？!?]|\.(?=\s|$)/gu)) {
    const boundary = match.index! + 1;
    if (boundary <= start) from = boundary;
    if (boundary >= end) { to = boundary; break; }
  }
  const sentence = text.slice(from, to).trim();
  // A page-sized table with no sentence boundaries needs a human check.
  if (sentence.length <= 1500) return sentence;
}

function groundedFact(paper: PaperRecord, fact: EvidenceFact, ref: EvidenceRef): EvidenceFact {
  if (!["结论", "方法来源", "方法", "预测目标与期限", "信息可用时间"].includes(fact.dimension)) return { ...fact, ref };
  const block = paper.blockData?.find((b) => b.id === ref.blockId);
  const sentence = block && originalSentence(block.text, ref.quote);
  const contextual = sentence && sentence !== ref.quote ? { ...ref, quote: sentence, verified: false } : ref;
  if (fact.dimension === "结论") {
    // The model must have returned a directional phrase. Its surrounding sentence
    // can veto that direction, but cannot supply a direction the quote lacked.
    const signal = sentence ? direction({ ...fact, ref }) : undefined;
    return { ...fact, ref: contextual, direction: signal };
  }
  if (fact.dimension === "方法来源") {
    const named = fact.lineage && normalize(ref.quote).includes(normalize(fact.lineage.title));
    return { ...fact, ref: contextual, lineage: sentence && named ? fact.lineage : undefined };
  }
  return { ...fact, ref: contextual };
}

function readStudy(paper: PaperRecord, column: EvidenceColumn): Study {
  const { id, title, year } = paper;
  const revision = versionOf(paper);
  const facts = new Map<string, EvidenceFact>();
  const study: Study = { id, title, year, revision, facts, issue: statusText[column.status] };
  if (!["ready", "partial"].includes(column.status)) return study;
  if (column.revision !== revision) return { ...study, issue: "原文已变更" };
  const conflicts = new Set<string>();
  for (const fact of column.facts) {
    if (fact.ref.paperId !== id || fact.ref.revision !== revision || !usable(fact.value)) continue;
    const ref = resolveEvidence(fact.ref, [paper]);
    if (ref.status !== "located") continue;
    const grounded = groundedFact(paper, fact, ref);
    const previous = facts.get(fact.dimension);
    if (previous) {
      // 同一研究内出现多个估计口径，不能挑其中一条当作唯一结论。
      if (normalize(previous.value) !== normalize(fact.value) || previous.direction !== grounded.direction) {
        conflicts.add(fact.dimension);
      }
    } else facts.set(fact.dimension, grounded);
  }
  for (const dimension of conflicts) facts.delete(dimension);
  return study;
}

const horizons = [
  /(?:next[- ](?:trading[- ])?day|one[- ]day|次日|下一交易日)/i,
  /(?:next[- ]month|one[- ]month|次月|下月)/i,
  /(?:next[- ]week|one[- ]week|次周|下周)/i,
  /(?:next[- ]quarter|次季|下一季度)/i,
];

const availability = [
  /(?:before|prior to) (?:the )?(?:(?:market|trading) )?close|pre[- ]close|收盘前/iu,
  /after (?:the )?(?:(?:market|trading) )?close|post[- ]close|收盘后/iu,
  /month[- ]end|end of (?:the )?month|月末/iu,
];

// Avoid treating a forecast target such as “future returns” as speculation.
const hedged = /\b(?:not|never|without|neither|cannot|could|would|might|may|hypothes(?:is|ize)|hypothetical|future (?:work|research|studies)|plan to|propose to)\b|n['’]t\b|并未|未(?:曾|见|能|呈|显|发现|观察|采用|拓展|扩展)|没有|并不|不(?:会|存在|是|涉及|支持|采用|再|能|代表)|可能|拟将|未来(?:研究|工作)/iu;

function cue(text: string, patterns: RegExp[]) {
  const matches = patterns.filter((re) => re.test(text));
  return matches.length === 1 ? matches[0] : undefined;
}

/** Compare the primary source before the two model-generated labels.
 * An explicit parenthetical expansion can identify the method even when
 * one output uses a translated name. Never resolve multiple definitions by guess. */
function sameDefinition(a: EvidenceFact, b: EvidenceFact): boolean {
  const left = a.ref.quote;
  const right = b.ref.quote;
  const values = [normalize(a.value), normalize(b.value)];
  for (const excerpt of [left, right]) {
    const definitions = [...excerpt.matchAll(/[（(]\s*([A-Z][A-Z0-9-]{1,11})\s*[)）]/gu)];
    if (definitions.length !== 1 || hedged.test(excerpt)) continue;
    const [definition] = definitions;
    const short = normalize(definition[1]);
    if (!values.includes(short)) continue;
    const long = values.find((v) => v !== short);
    if (!long) continue;
    const prefix = normalize(excerpt.slice(0, definition.index));
    if (prefix.endsWith(long) && [left, right].every((s) =>
      normalize(s).includes(long) || new RegExp(`\\b${short}\\b`, "i").test(s))) return true;
    // The source sentence itself is identical and names a single method;
    // this is agreement of the two originals, not a global translation rule.
    if (normalize(left) === normalize(right) && /\p{Script=Han}/u.test(long) &&
        !/\b(?:and|versus|vs|or|compare|both)\b|分别|对比|或/iu.test(prefix)) return true;
  }
  return false;
}

function compareCondition(a: EvidenceFact, b: EvidenceFact): "same" | "different" | "unclear" {
  const valuesMatch = normalize(a.value) === normalize(b.value);
  const patterns = a.dimension === "预测目标与期限" ? horizons : a.dimension === "信息可用时间" ? availability : undefined;
  if (patterns) {
    const left = cue(a.ref.quote, patterns), right = cue(b.ref.quote, patterns);
    if (hedged.test(a.ref.quote) || hedged.test(b.ref.quote)) return "unclear";
    if (left && right && left !== right) return "different";
    if (left && right && [a, b].some((fact) => {
      const value = cue(fact.value, patterns);
      return value && value !== left;
    })) return "unclear";
  }
  if (valuesMatch || (a.dimension === "方法" && sameDefinition(a, b))) return "same";
  // Different paraphrases or translations are not proof of different conditions.
  const literal = (f: EvidenceFact) => normalize(f.ref.quote).includes(normalize(f.value));
  if (literal(a) && literal(b) && !normalize(a.ref.quote).includes(normalize(b.value))
      && !normalize(b.ref.quote).includes(normalize(a.value))) return "different";
  return "unclear";
}

function direction(fact: EvidenceFact) {
  const text = fact.ref.quote;
  if (hedged.test(text) || /inconclusive|uncertain|insignificant|non[- ]?significant|mixed results?|不显著|未达显著|方向不明|(?:positive|negative) (?:control|class|sample|example|predictive value|case)s?\b|false (?:positive|negative)/i.test(text)) return;
  const up = /\bpositive(?:ly)?\b|正向|显著为正|正相关|(?:slope|coefficient|effect|系数)\s*[:=：]?\s*\+\d/i.test(text);
  const down = /\bnegative(?:ly)?\b|负向|显著为负|负相关|(?:slope|coefficient|effect|系数)\s*[:=：]?\s*[-−]\d/i.test(text);
  if (/\bno\b|无(?:法|明显)|缺乏/i.test(text) && (up || down)) return;
  if (up && !down && fact.direction === "positive") return "positive";
  if (down && !up && fact.direction === "negative") return "negative";
  if (!up && !down && fact.direction === "neutral" && /no (?:effect|association)|无关联|无相关|无影响/i.test(text)) return "neutral";
}

type Assessment = Pick<Relation, "label" | "reason" | "rows" | "comparability" | "directed">;

function opinions(a: Study, b: Study): Assessment {
  const rows = [...conditions, "结论"].map((dimension) => ({
    dimension, a: a.facts.get(dimension), b: b.facts.get(dimension),
  }));
  const gaps = rows.filter((r) => (required.includes(r.dimension) || r.dimension === "结论") && (!r.a || !r.b));
  const differences: Row[] = [];
  const unclear: Row[] = [];
  for (const row of rows) {
    if (row.dimension === "结论" || !row.a || !row.b) continue;
    const comparison = compareCondition(row.a, row.b);
    if (comparison === "different") differences.push(row);
    if (comparison === "unclear") unclear.push(row);
  }
  const issues = [a, b].filter((s) => s.issue).map((s) => `《${s.title}》${s.issue}`);
  const result = rows[rows.length - 1];
  const ordered = [...new Set([...differences, ...unclear, result, ...rows])].filter((r) => r.a || r.b);
  const base = { rows: ordered, directed: false };
  if (differences.length) {
    const keys = differences.map((r) => r.dimension).join("、");
    return { ...base, comparability: "条件不同", label: "条件不同",
      reason: `${keys}不同。不能直接用一篇的结果否定另一篇。${issues.join("，")}` };
  }
  if (unclear.length) {
    return { ...base, comparability: "信息不足", label: "信息不足",
      reason: `请核对${unclear.map((r) => r.dimension).join("、")}。仅凭当前摘录和提取结果，无法确定研究条件是否一致。` };
  }
  if (issues.length || gaps.length || !result.a || !result.b) {
    return { ...base, comparability: "信息不足", label: "信息不足", reason: issues.length
      ? `${issues.join("，")}。请补齐正文或重新提取后核对。`
      : `缺少可核对的${gaps.map((r) => r.dimension).join("、")}。请检查原文或提取范围。` };
  }
  const left = direction(result.a), right = direction(result.b);
  if (!left || !right) return { ...base, comparability: "可比较", label: "方向待核对",
    reason: "主要条件可比，至少一侧的原句未能确认结论方向，暂不判断是否一致。" };
  const comparable = { ...base, comparability: "可比较" as const };
  if (left === right) return { ...comparable, label: "支持",
    reason: "主要研究条件可比，两侧报告的方向相同。请再核对效应大小和显著性。" };
  if (left === "neutral" || right === "neutral") return { ...comparable, label: "补充",
    reason: "主要条件可比，一侧未见关联。未见关联不等于反向关联。" };
  return { ...comparable, label: "疑似分歧",
    reason: "研究对象、样本窗口、方法、预测期限、指标和检验条件可比，结果方向相反。请核对两侧原句和检验口径。" };
}

const methodLabels = { cites: "明确引用", reuses: "复用方法", extends: "扩展方法" };

/** Only a named target and an explicit action in the same sentence count as evidence. */
function supportedAction(source: Study, target: Study) {
  const fact = source.facts.get("方法来源");
  if (!fact?.lineage || !target.facts.has("方法")) return;
  const { relation, title } = fact.lineage;
  if (!methodLabels[relation] || normalize(title) !== normalize(target.title)) return;
  const escaped = normalize(title).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (!escaped) return;
  const named = `(?:^|[\\s("‘“《])${escaped}(?=$|[.?!,;:)"’”》，。；（(]|\\s+(?:\\(|to\\b|by\\b|for\\b|in\\b|from\\b|on\\b))`;
  const reference = new RegExp(named, "iu");
  for (const sentence of normalize(fact.ref.quote).split(/(?<=[.!?。！？;；])\s*/u)) {
    const match = reference.exec(sentence);
    if (!match || hedged.test(sentence) || /\bno\b/u.test(sentence)) continue;
    const lead = sentence.slice(0, match.index).trim();
    const end = sentence.slice(match.index + match[0].length);
    const action = relation === "extends" ? /(?:\b(?:extend(?:ed|s|ing)?|expand(?:ed|s|ing)?)|拓展|扩展|扩充)/i
      : relation === "reuses" ? /(?:\b(?:reus(?:e|ed|es|ing)|adopt(?:s|ed|ing)?|apply|applied|follow(?:ed|s|ing)?)|沿用|复用|采用)/i
      : /(?:\b(?:cit(?:e|ed|es|ing)|refer(?:s|red)? to|according to|see)|引用|参见|引自)/i;
    if (new RegExp(`${action.source}(?:\\s+(?:the |a )?(?:method|approach|model|algorithm|framework|design|strategy|technique|work)\\s+(?:of|from|in|by))?\\s*$`, "iu").test(lead)
       || (/在$/u.test(lead) && /^》?的?方法(?:上|基础上)/u.test(end) && action.test(end))) return relation;
  }
}

function evolution(a: Study, b: Study): Assessment {
  const action = supportedAction(b, a);
  const method = a.facts.get("方法");
  const origin = b.facts.get("方法来源");
  if (action && method && origin) {
    return {
      label: methodLabels[action], directed: true, rows: [{ dimension: "方法与来源", a: method, b: origin }],
      reason: `《${b.title}》在原句中点名《${a.title}》并说明两者的联系。请对照前文方法核实。`,
    };
  }
  const left = a.facts.get("方法"), right = b.facts.get("方法");
  const ordered = a.year && b.year && a.year !== b.year;
  return {
    label: ordered ? "仅时间顺序" : "信息不足", directed: false,
    rows: left || right ? [{ dimension: "方法", a: left, b: right }] : [],
    reason: `${ordered ? "仅按发表时间排列。" : ""}在所选文献中尚未找到足以确认这两篇方法传承的双侧证据。请核对引文和方法段。`,
  };
}

/** Pair keys are independent of current column order. New papers add pairs without invalidating old reviews. */
export function discoverRelations(papers: PaperRecord[], columns: EvidenceColumn[], mode: RelationMode, topic = ""): Relation[] {
  const selected = new Map(columns.map((column) => [column.paperId, column]));
  const studies = papers.flatMap((paper) => {
    const column = selected.get(paper.id);
    return column ? [readStudy(paper, column)] : [];
  }).sort((a, b) => (a.year ?? Infinity) - (b.year ?? Infinity) || a.id.localeCompare(b.id, "en"));
  const relations: Relation[] = [];
  for (let i = 0; i < studies.length; i++) {
    for (const second of studies.slice(i + 1)) {
      let a = studies[i], b = second;
      if (mode === "evolution" && (!a.year || !b.year || a.year === b.year) && supportedAction(a, b)) [a, b] = [b, a];
      const verdict = mode === "opinions" ? opinions(a, b) : evolution(a, b);
      const key = JSON.stringify([mode, normalize(topic), ...[a.id, b.id].sort()]);
      const revision = getDocumentContentSignature({ kind: "paragraph",
        text: JSON.stringify([a.revision, b.revision, a.title, b.title, a.year, b.year, verdict]),
      });
      const identity = ({ id, title, year }: Study) => ({ id, title, year });
      relations.push({ ...verdict, a: identity(a), b: identity(b), key, revision, mode });
    }
  }
  return relations;
}

export interface RelationNote {
  kind: "source" | "inference" | "personal";
  text: string;
  refs: EvidenceRef[];
}

/** Do not turn a user's judgment into a claim that the paper itself made. */
export function relationNotes(item: Relation, stored?: RelationReview, dimension?: string): RelationNote[] {
  const review = stored?.revision === item.revision ? stored : undefined;
  const first = dimension ? item.rows.find((row) => row.dimension === dimension) : item.rows[0];
  if (!first?.a || !first.b || review?.action === "reject" || (item.mode === "evolution" && !item.directed)) return [];
  const notes: RelationNote[] = [first.a, first.b].map((fact) => ({
    kind: "source", text: fact.ref.quote, refs: [fact.ref],
  }));
  const refs = new Map<string, EvidenceRef>();
  for (const row of item.rows) {
    for (const fact of [row.a, row.b]) {
      if (fact) refs.set(JSON.stringify([fact.ref.paperId, fact.ref.blockId, fact.ref.quote]), fact.ref);
    }
  }
  if (review?.action === "correct") {
    notes.push({ kind: "personal", text: review.comment, refs: [...refs.values()] });
  } else {
    notes.push({ kind: "inference", text: `${item.label}。${item.reason}`, refs: [...refs.values()] });
  }
  return notes;
}
