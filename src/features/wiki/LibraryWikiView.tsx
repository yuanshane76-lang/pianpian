import { BookOpenText, ChevronLeft, List, LoaderCircle, RefreshCw, RotateCcw, Search, Settings2, Share2, Tags, Waypoints, X } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import {
  buildLibraryWikiIndex,
  confirmWikiPage, detachWikiPaper, mergeWikiPages, splitWikiPage, wikiSuggestions,
  type LibraryWikiCitation, type LibraryWikiPage,
} from "../../domain/libraryWiki";
import { DEFAULT_STAR_MAP_SETTINGS, LibraryWikiGraph, type StarMapSettings } from "./LibraryWikiGraph";

import "./WikiEvidence.css";

const KIND_LABEL: Record<string, string> = { concept: "概念", method: "方法" };

interface Props {
  pages: LibraryWikiPage[];
  /** 逐篇知识提取进度；null 表示不在提取中。 */
  progress: { done: number; total: number } | null;
  /** 提取失败的论文（论文 id → 错误信息）。 */
  failures: Record<string, string> | null;
  onRetryFailed: () => void;
  /** 手动触发：为还没有知识缓存的新论文补提取。 */
  onExtractNew: () => void;
  onStop?: () => void;
  onPagesChange?: (pages: LibraryWikiPage[]) => void;
  onDiscuss?: (page: LibraryWikiPage) => void;
  onEvolution?: (page: LibraryWikiPage) => void;
  /** 判断某篇论文当前能否打开阅读（用于原文跳转可用性）。 */
  canJump: (paperId: string, citation?: LibraryWikiCitation, contentSignature?: string) => boolean;
  onJump: (paperId: string, blockId: string) => void;
  onBack: () => void;
}

/** 页面详情：星图模式的浮动卡片与列表模式的右栏共用。 */
function WikiPageDetail({ page, index, canJump, onJump, onNavigate, onClose, onPagesChange, onDiscuss, onEvolution }: {
  onPagesChange?: Props["onPagesChange"];
  onDiscuss?: Props["onDiscuss"];
  onEvolution?: Props["onEvolution"];
  page: LibraryWikiPage;
  index: ReturnType<typeof buildLibraryWikiIndex>;
  canJump: (paperId: string, citation?: LibraryWikiCitation, contentSignature?: string) => boolean;
  onJump: (paperId: string, blockId: string) => void;
  onNavigate?: (page: LibraryWikiPage) => void;
  onClose?: () => void;
}): ReactNode {
  const byId = useMemo(() => new Map(index.pages.map((item) => [item.id, item])), [index]);
  const [showEvidence, setShowEvidence] = useState(false);
  const links = index.links[page.id] ?? [];
  const backlinks = index.backlinks[page.id] ?? [];
  return <section className="library-wiki-detail" aria-label={page.title}>
    <div className="library-wiki-detail-head">
      <span className={`library-wiki-kind ${page.kind}`}>{KIND_LABEL[page.kind] ?? page.kind}</span>
      <h2>{page.title}</h2>
      {onClose ? <button className="icon-button" type="button" aria-label="关闭详情" onClick={onClose}><X size={15} /></button> : null}
    </div>
    {page.aliases.length ? <p className="library-wiki-aliases">{page.needsReview ? "原库合并的词" : "别名"} · {page.aliases.join("、")}</p> : null}
    {page.needsReview ? <div className="wiki-legacy">
      <strong>待核对</strong>　旧版没有记录这些词的原始归属。请核对各篇原文，必要时按论文拆开。
      {onPagesChange ? <button type="button" onClick={() => onPagesChange(confirmWikiPage(index.pages, page.id))}>确认保留此页</button> : null}
    </div> : null}
    <div className="wiki-evidence-actions">
      <button type="button" aria-expanded={showEvidence} onClick={() => setShowEvidence(!showEvidence)}>{showEvidence ? "收起证据" : "查看证据"}</button>
      {onDiscuss ? <button type="button" onClick={() => onDiscuss(page)}>对照观点</button> : null}
      {onEvolution ? <button type="button" onClick={() => onEvolution(page)}>方法演进</button> : null}
      {page.members && onPagesChange ? <button type="button" onClick={() => onPagesChange(splitWikiPage(index.pages, page.id))}>拆开合并</button> : null}
    </div>
    {page.summary ? <p className="library-wiki-summary">{page.summary}</p> : null}
    <h3 className="library-wiki-section-title">出现于 {Object.keys(page.occurrences).length} 篇论文</h3>
    <div className="library-wiki-occurrences">
      {Object.values(page.occurrences).map((occurrence) => {
        const jumpable = canJump(occurrence.paperId);
        const key = occurrence.paperId;
        return <article key={occurrence.paperId} className={`library-wiki-occurrence ${jumpable ? "" : "is-unavailable"}`}>
          <strong title={occurrence.paperTitle}>{occurrence.paperTitle}</strong>
          {occurrence.statements.map((statement, position) => <p key={position}>{statement}</p>)}
          <div className="library-wiki-citations">
            {occurrence.citations.map((citation) => {
              const available = jumpable && citation.paperId === key && canJump(key, citation, occurrence.contentSignature);
              return <div key={citation.blockId} className={showEvidence ? "wiki-quote" : undefined}>
                {showEvidence ? <blockquote>{citation.quote || "原句缺失，请核对原件。"}</blockquote> : null}
                {available ? <button type="button" className="library-wiki-citation" title={citation.quote}
                  onClick={() => onJump(key, citation.blockId)}>第 {citation.pageNumber} 页 ↗</button>
                  : <span className="library-wiki-citation is-disabled">第 {citation.pageNumber} 页 · {jumpable ? "原文有变，待核对" : "原件不可用"}</span>}
              </div>;
            })}
          </div>
          {onPagesChange && !page.members && Object.keys(page.occurrences).length > 1
            ? <details className="wiki-detach"><summary>单独拆出这篇</summary>
              <form onSubmit={(event) => {
                event.preventDefault();
                const name = new FormData(event.currentTarget).get("title");
                if (typeof name === "string" && name.trim()) onPagesChange(detachWikiPaper(index.pages, page.id, key, name));
              }}>
                <input name="title" required maxLength={100} aria-label="拆出的词条名" defaultValue={page.title}/>
                <button type="submit">确认拆出</button>
              </form>
            </details> : null}
        </article>;
      })}
    </div>
    <WikiMatches page={page} index={index} onNavigate={onNavigate} onPagesChange={onPagesChange} />
    {links.length ? <div className="library-wiki-linkbox">
      <h3><Share2 size={13} /> 链接（{links.length}）</h3>
      <div className="library-wiki-linkchips">
        {links.map((id) => byId.get(id)).filter(Boolean).map((item) => item!)
          .map((item) => <button key={item.id} type="button" onClick={() => onNavigate?.(item)}>{item.title}</button>)}
      </div>
    </div> : null}
    {backlinks.length ? <div className="library-wiki-linkbox">
      <h3><Share2 size={13} /> 反向链接（{backlinks.length}）</h3>
      <div className="library-wiki-linkchips">
        {backlinks.map((id) => byId.get(id)).filter(Boolean).map((item) => item!)
          .map((item) => <button key={item.id} type="button" onClick={() => onNavigate?.(item)}>{item.title}</button>)}
      </div>
    </div> : null}
  </section>;
}

function WikiMatches({ page, index, onNavigate, onPagesChange }: {
  page: LibraryWikiPage;
  index: ReturnType<typeof buildLibraryWikiIndex>;
  onNavigate?: (page: LibraryWikiPage) => void;
  onPagesChange?: Props["onPagesChange"];
}) {
  const suggestions = useMemo(() => wikiSuggestions(page, index), [page, index]);
  const [target, setTarget] = useState("");
  const candidates = index.pages.filter((p) => p.id !== page.id && p.kind === page.kind && !p.needsReview);
  const selected = candidates.find((p) => p.id === target);
  const editable = onPagesChange && !page.needsReview && candidates.length > 0;
  if (!suggestions.length && !editable) return null;
  return <section className="wiki-matches">
    {suggestions.length ? <h3>可能相关 · 尚未合并</h3> : null}
    {suggestions.map(({ other, evidence }) => <div key={other.id}>
      <button type="button" onClick={() => onNavigate?.(other)}>{other.title}</button>
      <span>{evidence ? "原文包含两种写法" : "名称相近"}</span>
      {evidence ? <blockquote>{evidence.quote}<footer>{evidence.paperTitle} · 第 {evidence.pageNumber} 页</footer></blockquote> : null}
    </div>)}
    {editable ? <details>
      <summary>合并同义词条</summary>
      <select aria-label="选择同义词条" value={selected?.id ?? ""} onChange={(event) => setTarget(event.target.value)}>
        <option value="">选择要合并的词条</option>
        {candidates.map((p) => <option key={p.id} value={p.id}>{p.title} · {Object.values(p.occurrences)[0]?.paperTitle}</option>)}
      </select>
      {selected ? <>
        <p>将「{selected.title}」归入「{page.title}」。会保留各篇说法和出处，之后可拆开。</p>
        <button type="button" onClick={() => {
          onPagesChange?.(mergeWikiPages(index.pages, page.id, selected.id));
          setTarget("");
        }}>确认合并</button>
      </> : null}
    </details> : null}
  </section>;
}

export function LibraryWikiView({ pages, progress, failures, onRetryFailed, onExtractNew, canJump, onJump, onBack,
  onStop, onPagesChange, onDiscuss, onEvolution }: Props) {
  const [query, setQuery] = useState("");
  const [mode, setMode] = useState<"star" | "list">("star");
  const [showAllLabels, setShowAllLabels] = useState(false);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [starSettings, setStarSettings] = useState<StarMapSettings>(DEFAULT_STAR_MAP_SETTINGS);
  const [resetSignal, setResetSignal] = useState(0);

  function patchSettings(patch: Partial<StarMapSettings>) {
    setStarSettings((current) => ({ ...current, ...patch }));
  }
  // undefined = 初始（回退到第一个页面）；null = 用户显式关闭了详情。
  const [selectedId, setSelectedId] = useState<string | null | undefined>(pages[0]?.id);
  const index = useMemo(() => buildLibraryWikiIndex(pages), [pages]);
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const list = normalizedQuery
    ? index.pages.filter((page) =>
      `${page.title}${page.aliases.join("")}`.toLocaleLowerCase().includes(normalizedQuery))
    : index.pages;
  const selected = selectedId === null ? null
    : index.pages.find((page) => page.id === selectedId)
      ?? (selectedId === undefined ? list[0] ?? null : null);
  const actions = { onPagesChange: progress ? undefined : onPagesChange, onDiscuss, onEvolution };

  return <main className="library-wiki">
    <header className="library-wiki-header">
      <button type="button" className="back-button" onClick={onBack}><ChevronLeft size={17} />返回文献库</button>
      <div className="library-wiki-title"><BookOpenText size={17} /><strong>论文知识库</strong></div>
      <div className="library-wiki-header-meta">
        <span>{index.pages.length} 个页面</span>
        <span>{index.totalCitations} 条原文锚点</span>
        {progress ? <span className="library-wiki-progress">
          <LoaderCircle className="spin" size={11} /> 正在提取 {progress.done}/{progress.total}
        </span> : null}
        {progress && onStop ? <button type="button" className="text-button" onClick={onStop}>停止提取</button> : null}
        {failures && !progress ? <button className="text-button" type="button" onClick={onRetryFailed}>
          <RefreshCw size={12} />{Object.keys(failures).length} 篇提取失败 · 重试
        </button> : null}
        <button className="text-button" type="button" disabled={progress !== null}
          title="为还没有知识缓存的新论文补提取" onClick={onExtractNew}>
          <RefreshCw size={12} className={progress !== null ? "spin" : undefined} />{progress ? "提取中…" : "提取新论文"}
        </button>
      </div>
      <button type="button" className={`text-button ${mode === "list" ? "is-active" : ""}`} aria-pressed={mode === "list"}
        onClick={() => setMode((current) => (current === "star" ? "list" : "star"))}>
        {mode === "star" ? <><List size={14} />列表视图</> : <><Waypoints size={14} />星图视图</>}
      </button>
    </header>
    {mode === "star" ? <div className="wiki-starmap-wrap">
      <LibraryWikiGraph index={index} selectedId={selected?.id ?? null} showAllLabels={showAllLabels}
        settings={starSettings} resetSignal={resetSignal} onSelect={(page) => setSelectedId(page.id)} />
      <div className="wiki-starmap-toolbar">
        <div className="wiki-starmap-search">
          <Search size={15} />
          <input aria-label="搜索知识页面" placeholder="搜索概念、方法或论文" type="search" value={query} onChange={(event) => setQuery(event.target.value)} />
          {normalizedQuery ? <div className="wiki-starmap-hits">
            {list.length ? list.slice(0, 8).map((page) => <button key={page.id} type="button" onClick={() => setSelectedId(page.id)}>
              <span className={`library-wiki-kind ${page.kind}`}>{KIND_LABEL[page.kind] ?? page.kind}</span>
              {page.title}
              <small>{Object.keys(page.occurrences).length} 篇</small>
            </button>) : <span className="wiki-starmap-hits-empty">没有匹配的知识页面。</span>}
          </div> : null}
        </div>
        <button type="button" className={`wiki-starmap-label-toggle ${showAllLabels ? "is-on" : ""}`} aria-pressed={showAllLabels}
          title={showAllLabels ? "只显示枢纽与高连接度星名" : "显示全部星名"}
          onClick={() => setShowAllLabels((current) => !current)}>
          <Tags size={14} />{showAllLabels ? "名称已全显" : "显示全部名称"}
        </button>
        <div className="wiki-starmap-options-wrap">
          <button type="button" className={`wiki-starmap-label-toggle ${optionsOpen ? "is-on" : ""}`} aria-pressed={optionsOpen}
            aria-label="星图显示选项" title="显示选项"
            onClick={() => setOptionsOpen((current) => !current)}>
            <Settings2 size={14} />显示选项
          </button>
          {optionsOpen ? <div className="wiki-starmap-options" role="dialog" aria-label="星图显示选项">
            <div className="wiki-starmap-legend">
              <span><i className="legend-star concept" />概念星</span>
              <span><i className="legend-star method" />方法星</span>
              <span><i className="legend-star paper" />论文星群</span>
              <span><i className="legend-line mention" />星座线</span>
              <span><i className="legend-line related" />关联线</span>
              <span><i className="legend-line paper" />星群线</span>
            </div>
            <div className="wiki-starmap-option-row">
              <label><input type="checkbox" checked={starSettings.showConcept} onChange={(event) => patchSettings({ showConcept: event.target.checked })} />概念星</label>
              <label><input type="checkbox" checked={starSettings.showMethod} onChange={(event) => patchSettings({ showMethod: event.target.checked })} />方法星</label>
              <label><input type="checkbox" checked={starSettings.showRelated} onChange={(event) => patchSettings({ showRelated: event.target.checked })} />关联线</label>
              <label><input type="checkbox" checked={starSettings.hideOrphans} onChange={(event) => patchSettings({ hideOrphans: event.target.checked })} />隐藏孤星</label>
            </div>
            <label className="wiki-starmap-slider">星体大小
              <input type="range" min={0.6} max={2} step={0.1} value={starSettings.nodeScale}
                onChange={(event) => patchSettings({ nodeScale: Number(event.target.value) })} />
            </label>
            <label className="wiki-starmap-slider">疏密（链接距离）
              <input type="range" min={0.6} max={1.8} step={0.1} value={starSettings.distanceScale}
                onChange={(event) => patchSettings({ distanceScale: Number(event.target.value) })} />
            </label>
            <label className="wiki-starmap-slider">斥力
              <input type="range" min={0.3} max={3} step={0.1} value={starSettings.repelScale}
                onChange={(event) => patchSettings({ repelScale: Number(event.target.value) })} />
            </label>
            <label className="wiki-starmap-slider">向心引力
              <input type="range" min={0} max={0.2} step={0.01} value={starSettings.gravity}
                onChange={(event) => patchSettings({ gravity: Number(event.target.value) })} />
            </label>
            <div className="wiki-starmap-option-actions">
              <button className="text-button" type="button" aria-label="恢复默认设置并重排星图"
                onClick={() => { setStarSettings(DEFAULT_STAR_MAP_SETTINGS); setResetSignal((signal) => signal + 1); }}>
                <RotateCcw size={12} />恢复默认并重排
              </button>
              <button className="text-button" type="button" aria-label="重置布局"
                onClick={() => setResetSignal((signal) => signal + 1)}>
                <RotateCcw size={12} />重置布局
              </button>
            </div>
          </div> : null}
        </div>
      </div>
      {selected ? <div className="wiki-starmap-detail">
        <WikiPageDetail key={selected.id} {...actions} page={selected} index={index} canJump={canJump} onJump={onJump}
          onNavigate={(page) => setSelectedId(page.id)} onClose={() => setSelectedId(null)} />
      </div> : <div className="wiki-starmap-hint">{pages.length ? "点击星星查看知识页面，滚轮缩放，拖拽平移。" : "点提取新论文，核对范围后生成。"}</div>}
    </div> : <div className="library-wiki-body">
      <aside className="library-wiki-list" aria-label="知识页面列表">
        <div className="library-wiki-search">
          <Search size={14} />
          <input aria-label="搜索知识页面" placeholder="搜索概念或方法" type="search" value={query} onChange={(event) => setQuery(event.target.value)} />
        </div>
        {list.length ? list.map((page) => {
          const count = Object.keys(page.occurrences).length;
          return <button
            key={page.id}
            type="button"
            className={`library-wiki-item ${page.id === selected?.id ? "is-selected" : ""}`}
            onClick={() => setSelectedId(page.id)}
          >
            <span className={`library-wiki-kind ${page.kind}`}>{KIND_LABEL[page.kind] ?? page.kind}</span>
            <span className="library-wiki-item-title">{page.needsReview ? "待核对 · " : ""}{page.title}</span>
            <span className="library-wiki-item-count">{count} 篇</span>
          </button>;
        }) : <p className="library-wiki-empty">{pages.length ? "没有匹配的知识页面。" : "还没有知识页面。点提取新论文，核对范围后生成。"}</p>}
      </aside>
      {selected ? <WikiPageDetail key={selected.id} {...actions} page={selected} index={index} canJump={canJump} onJump={onJump}
        onNavigate={(page) => setSelectedId(page.id)} /> : <section className="library-wiki-detail library-wiki-detail-empty">
        <p>选择左侧页面查看跨论文的知识汇聚。</p>
      </section>}
    </div>}
  </main>;
}
