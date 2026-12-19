import { useMemo, useState } from "react";
import { ArrowRight, ArrowUpRight, Check, ChevronDown, NotebookPen, PencilLine, X } from "lucide-react";
import type { EvidenceColumn, EvidenceFact } from "../../domain/comparisonTypes";
import type { EvidenceRef } from "../../domain/evidence";
import type { PaperRecord } from "../../domain/library";
import {
  discoverRelations, relationNotes, type Relation, type RelationMode, type RelationNote, type RelationReview,
} from "../../domain/relations";
import { loadRelationReviews, saveRelationReview } from "../../services/relationReviews";
import "./Relations.css";

interface RelationsProps {
  papers: PaperRecord[];
  columns: EvidenceColumn[];
  mode: RelationMode;
  topic?: string;
  onJump: (ref: EvidenceRef) => void;
  onCompare: (ids: string[]) => void;
  onNote: (entries: RelationNote[]) => void;
}

const reviewName = { accept: "已接受", reject: "已拒绝", correct: "已修正" };

function Excerpt({ fact, onJump }: { fact?: EvidenceFact; onJump: RelationsProps["onJump"] }) {
  if (!fact) return <p className="pp-rel-missing">没有可回查的原句</p>;
  return <div className="pp-rel-excerpt">
    <p>{fact.statement}</p>
    <blockquote lang="en">{fact.ref.quote}</blockquote>
    <button type="button" onClick={() => onJump(fact.ref)} title={`查看《${fact.ref.title}》原文`}>
      第 {fact.ref.page} 页 <ArrowUpRight size={13} />
    </button>
  </div>;
}

function EvidencePair({ item, onJump, selectedDimension, setDimension }: {
  item: Relation;
  onJump: RelationsProps["onJump"];
  selectedDimension: string | undefined;
  setDimension: (dimension: string) => void;
}) {
  const row = item.rows.find((r) => r.dimension === selectedDimension) ?? item.rows[0];
  return <>
    {row ? <label className="pp-rel-fields">核对原句
      <select value={row.dimension} onChange={(event) => setDimension(event.target.value)}>
        {item.rows.map((r) => <option key={r.dimension} value={r.dimension}>{r.dimension}</option>)}
      </select><ChevronDown size={13} />
    </label> : null}
    <div className="pp-rel-quotes">
      {[item.a, item.b].map((study, position) => <section key={study.id}>
        <header><strong>{study.title}</strong><span>{study.year ?? "年份未知"}</span></header>
        <Excerpt fact={position ? row?.b : row?.a} onJump={onJump} />
      </section>)}
    </div>
  </>;
}

function ReviewPanel({ item, review, onSave, onNote, onCompare, dimension }: {
  dimension?: string;
  item: Relation;
  review?: RelationReview;
  onSave: (value: RelationReview | null) => boolean;
} & Pick<RelationsProps, "onNote" | "onCompare">) {
  const [editing, setEditing] = useState(false);
  const [comment, setComment] = useState(review?.comment ?? "");
  const current = review?.revision === item.revision ? review : undefined;
  const entries = relationNotes(item, current, dimension);

  function submit(action: RelationReview["action"]) {
    if (onSave({ revision: item.revision, action, comment: action === "correct" ? comment.trim() : "" })) {
      setEditing(false);
    }
  }
  return <div className="pp-rel-review">
    {review && !current ? <p className="pp-rel-alert">依据已变，旧判断未沿用。上次{reviewName[review.action]}{review.comment ? ` · ${review.comment}` : ""}</p> : null}
    {current ? <div className="pp-rel-status">
      <strong>{reviewName[current.action]}</strong>
      {current.comment ? <span>{current.comment}</span> : null}
      <button type="button" onClick={() => onSave(null)}>撤销判断</button>
    </div> : null}
    {editing ? <form onSubmit={(event) => { event.preventDefault(); submit("correct"); }}>
      <textarea aria-label="我的判断" maxLength={1800} rows={3} value={comment} autoFocus
        placeholder="写下你的判断与依据，保留原论文的说法。" onChange={(event) => setComment(event.target.value)} />
      <button type="submit" disabled={!comment.trim()}>保存修正</button>
      <button type="button" onClick={() => setEditing(false)}>取消</button>
    </form> : <div className="pp-rel-controls">
      {current?.action !== "accept" ? <button type="button" onClick={() => submit("accept")}><Check size={14} />接受判断</button> : null}
      <button type="button" onClick={() => setEditing(true)}><PencilLine size={13} />修正</button>
      {current?.action !== "reject" ? <button type="button" onClick={() => submit("reject")}><X size={14} />拒绝</button> : null}
    </div>}
    <div className="pp-rel-controls">
      <button type="button" onClick={() => onCompare([item.a.id, item.b.id])}>打开两篇对比</button>
      <button type="button" className="pp-rel-note" disabled={!current || editing || !entries.length}
        title={!current ? "请先核对两篇原句并接受或修正判断" : undefined}
        onClick={() => onNote(entries)}><NotebookPen size={14} />两侧证据加入笔记</button>
    </div>
    <small>{current?.action === "reject" ? "已排除这条判断，原文仍可回查。"
      : !entries.length ? "双侧证据不足。请先打开两篇对比，补齐相关依据。"
        : `核对后可将「${dimension}」的两侧原句与判断加入笔记。接受判断不会自动核验引文。`}</small>
  </div>;
}

export function Relations({ papers, columns, mode, topic, onJump, onCompare, onNote }: RelationsProps) {
  const items = useMemo(() => discoverRelations(papers, columns, mode, topic), [papers, columns, mode, topic]);
  const [stored, setStored] = useState(loadRelationReviews);
  const [error, setError] = useState("");
  const [active, setActive] = useState("");
  const [field, setField] = useState<{ revision: string; dimension: string }>();
  const item = items.find((p) => p.key === active) ?? items.find((p) => p.directed) ?? items[0];
  const heading = mode === "opinions" ? "对照观点" : "方法演进";
  const scope = new Set(columns.map((c) => c.paperId));
  const count = papers.filter((paper) => scope.has(paper.id)).length;
  if (!item) return <section className="pp-relations" aria-label={heading}>
    <p>需要至少两篇文献。请回到对比，选择材料并核对提取范围。</p>
  </section>;

  function save(value: RelationReview | null) {
    const next = saveRelationReview(item.key, value);
    if (next.error) { setError(next.error); return false; }
    setError("");
    setStored(next);
    return true;
  }
  const review = stored.reviews[item.key];
  const dimension = field?.revision === item.revision ? field.dimension : item.rows[0]?.dimension;
  const hidden = review?.revision === item.revision && review.action !== "accept";
  return <section className="pp-relations" aria-label={heading}>
    <header className="pp-rel-head">
      <h3>{heading}{topic ? ` · ${topic}` : ""}</h3>
      <span>所选 {count} 篇 · {items.length} 组 · 仅使用已有证据</span>
    </header>
    <div className="pp-rel-layout">
      <nav className="pp-rel-pairs" aria-label="选择文献对">
        {items.map((pair) => {
          const previous = stored.reviews[pair.key];
          const current = previous?.revision === pair.revision ? previous : undefined;
          const arrow = pair.directed && (!current || current.action === "accept");
          return <button type="button" key={pair.key} aria-pressed={pair.key === item.key}
            onClick={() => setActive(pair.key)} title={`${pair.a.title} / ${pair.b.title}`}>
            <span>{pair.a.title}</span>{arrow ? <ArrowRight aria-label="有原文依据的关联" size={13} /> : <span>与</span>}<span>{pair.b.title}</span>
            <small>{current ? reviewName[current.action] : previous ? "需重新核对" : pair.label}</small>
          </button>;
        })}
      </nav>
      <article className="pp-rel-detail" key={item.key + item.revision}>
        <header>
          <strong>{hidden ? "篇篇原判断" : "篇篇推断"}</strong>
          <span>{item.comparability && item.comparability !== item.label ? `${item.comparability} · ` : ""}{item.label}</span>
        </header>
        <p>{item.reason}</p>
        <EvidencePair item={item} onJump={onJump} selectedDimension={dimension}
          setDimension={(dimension) => setField({ dimension, revision: item.revision })} />
        {error || stored.error ? <p role="alert">{error || stored.error}</p> : null}
        <ReviewPanel item={item} dimension={dimension} review={review} onSave={save} onCompare={onCompare} onNote={onNote} />
      </article>
    </div>
    <footer>待验证问题 · {mode === "opinions"
      ? "控制样本范围和检验条件后，两篇的结论还一致吗？"
      : "原文是否明确指出借鉴了哪项方法、改动了什么？"}　以上仅覆盖所选文献。</footer>
  </section>;
}

export default Relations;
