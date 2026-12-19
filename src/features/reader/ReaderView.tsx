import { evidenceFrom } from "../../domain/evidence";
import { StudyContext } from "../study/StudyContext";
import { Columns2, NotebookPen } from "lucide-react";
import { useContext } from "react";
import { ArrowLeft, BookMarked, Check, LoaderCircle, Network, PanelLeftClose, PanelRightClose, Search, Settings2, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { getDocumentOutline, type DocumentBlock } from "../../domain/documentBlocks";
import type { PaperRecord } from "../../domain/library";
import { PdfPreview } from "./PdfPreview";
import { DeckView } from "./DeckView";
import { loadChartImage } from "../../services/chartImage";
import { PaperRadar } from "./PaperRadar";
import { ReaderAssistant } from "./ReaderAssistant";
import { ReaderTabs, type ReaderTabItem } from "./ReaderTabs";
import { ThemeToggle } from "../settings/ThemeToggle";
import { hasPageBounds } from "../../domain/pdfLayout";
import type { ParagraphOperation } from "../../domain/analysis";
import { formatResearchCitation } from "../../domain/researchCitation";

interface ReaderViewProps {
  researchPanel?: ReactNode;
  outlinePanel?: ReactNode;
  library?: Array<Pick<PaperRecord, "title" | "doi">>;
  onBuildOutline?: () => void;
  onOpenWordbook?: () => void;
  wordbookCount?: number;
  vocabularyBlock?: DocumentBlock | null;
  onSaveTerm?: (term: import("../../domain/vocabulary").AcademicTerm) => void;
  isTermSaved?: (term: import("../../domain/vocabulary").AcademicTerm) => boolean;
  sourceNavigation?: { paperId: string; blockId: string; requestId: number };
  onSourceNavigationConsumed?: (requestId: number) => void;
  paper: PaperRecord;
  selectedBlock: DocumentBlock | null;
  selectionText: string;
  translation: string | null;
  answer: string | null;
  isBusy: boolean;
  onBack: () => void;
  onSelectBlock: (block: DocumentBlock | null) => void;
  onSelectText: (block: DocumentBlock, text: string) => void;
  onAnalyzeParagraph: (block: DocumentBlock) => void;
  onAnalyzeChart?: (block: DocumentBlock) => void;
  onAnalyzeEquation?: (block: DocumentBlock) => void;
  paragraphAnalysisRequestId?: number;
  pendingParagraphActions?: ParagraphOperation[];
  paragraphInsightText?: string;
  onTranslate: () => void;
  onReadChart: () => void;
  chartReading: import("../../domain/learning").ChartReading | null;
  onReadEquation: () => void;
  equationReading: import("../../domain/learning").EquationReading | null;
  onExplain: (force?: boolean) => void;
  explanation: string | null;
  onAsk: (question: string) => void;
  onOpenSettings: () => void;
  actionError: string | null;
  processingStatus: string;
  onReimport: (file: File) => void;
  onPosition: (position: NonNullable<PaperRecord["readingPosition"]>) => void;
  aiAvailable: boolean;
  serviceLabel: string;
  serviceModel: string;
  pendingAction: string | null;
  streamingOutput: { operation: import("../../services/ai").AiRequest["operation"]; text: string } | null;
  insight: { summary: string; role: string } | null;
  onInsight: () => void;
  guide: { overview: string; terms: Array<{ term: string; translation: string; definition: string }> } | null;
  onGuide: () => void;
  vocabulary: import("../../domain/vocabulary").AcademicTerm[];
  paragraphReadingMode?: "standard" | "grandma";
  onParagraphReadingModeChange?: (mode: "standard" | "grandma") => void;
  /** 文章架构模式：右列整体替换为架构面板，段落助手卸载。 */
  outlineActive?: boolean;
  onOutlineClose?: () => void;
  /** 阅读器多标签：打开的论文列表与切换/关闭/新建回调。 */
  readerTabs?: ReaderTabItem[];
  onSelectTab?: (paperId: string) => void;
  onCloseTab?: (paperId: string) => void;
  onAddTab?: () => void;
}

function getDefaultReaderPanelWidths() {
  const compactDesktop = typeof window !== "undefined" && window.matchMedia?.("(max-width: 1120px)")?.matches;
  return compactDesktop ? { outline: 145, assistant: 320 } : { outline: 175, assistant: 380 };
}

const panelLimits = {
  outline: { min: 140, max: 360 },
  assistant: { min: 280, max: 560 },
  wiki: { min: 360, max: 720 },
};
const documentMinimum = 320;

type PanelSide = "outline" | "assistant" | "wiki";

function fitPanelWidths(
  widths: { outline: number; right: number },
  rightLimits: { min: number; max: number },
  layoutWidth: number,
  leftOpen: boolean,
  rightOpen: boolean,
) {
  if (layoutWidth <= 840) return widths;
  const outline = leftOpen ? widths.outline : 0;
  const right = rightOpen ? widths.right : 0;
  const overflow = Math.max(0, outline + right + documentMinimum - layoutWidth);
  const rightReduction = rightOpen ? Math.min(overflow, right - rightLimits.min) : 0;
  return {
    outline: leftOpen ? Math.max(panelLimits.outline.min, outline - (overflow - rightReduction)) : widths.outline,
    right: rightOpen ? right - rightReduction : widths.right,
  };
}

export function ReaderView(props: ReaderViewProps) {
  const study = useContext(StudyContext);
  const { paper, selectedBlock, answer, isBusy, onBack, onSelectBlock, onTranslate, onAsk, onOpenSettings, actionError } = props;
  const blocks = paper.blockData ?? [];
  const defaultPanelWidths = useMemo(getDefaultReaderPanelWidths, []);
  const [page, setPage] = useState(paper.readingPosition?.page ?? 1);
  const [leftOpen, setLeftOpen] = useState(true);
  const [rightOpen, setRightOpen] = useState(true);
  const [preferredOutlineWidth, setOutlineWidth] = useState(defaultPanelWidths.outline);
  const [preferredAssistantWidth, setAssistantWidth] = useState(defaultPanelWidths.assistant);
  const [preferredWikiWidth, setWikiWidth] = useState(520);
  const [layoutWidth, setLayoutWidth] = useState(window.innerWidth);
  const outlineActive = props.outlineActive === true;
  const rightSide: Exclude<PanelSide, "outline"> = outlineActive ? "wiki" : "assistant";
  const rightLimits = panelLimits[rightSide];
  const { outline: outlineWidth, right: rightWidth } = fitPanelWidths(
    {
      outline: preferredOutlineWidth,
      right: rightSide === "wiki" ? preferredWikiWidth : preferredAssistantWidth,
    },
    rightLimits,
    layoutWidth,
    leftOpen,
    rightOpen,
  );
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const layoutReady = blocks.some(hasPageBounds);
  const readyNotice = useRef({ paperId: paper.id, announced: false });
  const [toastPaperId, setToastPaperId] = useState<string | null>(null);
  const readerLayoutRef = useRef<HTMLDivElement>(null);
  const assistantToggleRef = useRef<HTMLButtonElement>(null);
  const focusSequence = useRef(0);
  const [focusTarget, setFocusTarget] = useState<{ id: string; requestId: number; pageNumber?: number; regionId?: string; flash?: boolean }>();
  const [navigationTarget, setNavigationTarget] = useState<{ page: number; blockId?: string; requestId: number }>();
  const [chartAnalysisRequestId, setChartAnalysisRequestId] = useState<number>();
  const [equationAnalysisRequestId, setEquationAnalysisRequestId] = useState<number>();
  const [draftAppend, setDraftAppend] = useState<{ id: number; text: string }>();
  const draftSequence = useRef(0);
  const outline = useMemo(() => getDocumentOutline(blocks), [blocks]);
  const resizeRef = useRef<{ side: PanelSide; startX: number; startWidth: number; pointerId: number }>();
  const widthsRef = useRef<{ outline: number; right: number }>({ outline: defaultPanelWidths.outline, right: defaultPanelWidths.assistant });
  const openRef = useRef({ left: true, right: true });
  widthsRef.current = { outline: outlineWidth, right: rightWidth };
  openRef.current = { left: leftOpen, right: rightOpen };
  const visibleBlocks = useMemo(() => {
    const query = searchQuery.trim().toLocaleLowerCase();
    return query ? blocks.filter((block) => block.text.toLocaleLowerCase().includes(query)) : blocks;
  }, [blocks, searchQuery]);

  useEffect(() => {
    const layout = readerLayoutRef.current;
    if (!layout) return;
    const update = () => setLayoutWidth(layout.getBoundingClientRect().width || window.innerWidth);
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(update);
    observer?.observe(layout);
    window.addEventListener("resize", update);
    update();
    return () => { observer?.disconnect(); window.removeEventListener("resize", update); };
  }, []);

  useEffect(() => {
    if (readyNotice.current.paperId !== paper.id) {
      readyNotice.current = { paperId: paper.id, announced: false };
      setToastPaperId(null);
    }
    if (!layoutReady || readyNotice.current.announced) return;
    readyNotice.current.announced = true;
    setToastPaperId(paper.id);
  }, [paper.id, layoutReady]);

  useEffect(() => {
    if (!toastPaperId) return;
    const timer = window.setTimeout(() => setToastPaperId(null), 4000);
    return () => window.clearTimeout(timer);
  }, [toastPaperId]);

  useEffect(() => {
    const media = window.matchMedia?.("(max-width: 840px)");
    const layout = readerLayoutRef.current;
    if (!media || !layout) return;
    const document = layout.querySelector<HTMLElement>(".reader-document");
    const outline = layout.querySelector<HTMLElement>(".reader-outline");
    const update = () => {
      const covered = media.matches && rightOpen;
      if (document) document.inert = covered;
      if (outline) outline.inert = media.matches;
      if (covered) layout.querySelector<HTMLElement>('.reader-assistant [role="tab"][aria-selected="true"]')?.focus();
    };
    update();
    media.addEventListener("change", update);
    return () => {
      media.removeEventListener("change", update);
      if (document) document.inert = false;
      if (outline) outline.inert = false;
    };
  }, [rightOpen, leftOpen]);

  function toggleAssistant() {
    if (rightOpen) assistantToggleRef.current?.focus();
    setRightOpen((current) => !current);
  }

  function toggleOutline() {
    setLeftOpen((current) => !current);
  }

  useEffect(() => {
    setPage(paper.readingPosition?.page ?? 1);
    setNavigationTarget(undefined);
    setSearchOpen(false);
    setSearchQuery("");
    const target = paper.readingPosition?.blockId;
    setFocusTarget(target ? { id: target, requestId: ++focusSequence.current, pageNumber: paper.readingPosition?.page,
      regionId: paper.readingPosition?.regionId } : undefined);
  }, [paper.id]);

  function original(targetPage: number) {
    setPage(targetPage);
    setFocusTarget(undefined);
    setNavigationTarget({ page: targetPage, requestId: ++focusSequence.current });
    if (selectedBlock?.pageNumber !== targetPage) onSelectBlock(null);
    props.onPosition({ mode: "pdf", page: targetPage });
  }

  useEffect(() => {
    if (!props.sourceNavigation || props.sourceNavigation.paperId !== paper.id) return;
    const block = blocks.find((item) => item.id === props.sourceNavigation!.blockId);
    if (!block) return;
    setPage(block.pageNumber);
    setSearchQuery("");
    setFocusTarget({ id: block.id, requestId: ++focusSequence.current, flash: true });
    setRightOpen(!window.matchMedia?.("(max-width: 840px)").matches);
    props.onSourceNavigationConsumed?.(props.sourceNavigation.requestId);
  }, [props.sourceNavigation, paper.id]);

  function select(block: DocumentBlock, pageNumber = block.pageNumber, regionId?: string) {
    onSelectBlock(block);
    setPage(pageNumber);
    props.onPosition({ mode: "pdf", page: pageNumber, blockId: block.id, ...(regionId ? { regionId } : {}) });
  }

  function navigate(block: DocumentBlock) {
    setSearchQuery("");
    select(block);
    setFocusTarget({ id: block.id, requestId: ++focusSequence.current, flash: true });
  }

  function addToConversation(block: DocumentBlock, text: string) {
    if (!props.researchPanel) return;
    setDraftAppend({
      id: ++draftSequence.current,
      text: formatResearchCitation({ paperTitle: paper.title, pageNumber: block.pageNumber, blockId: block.id, text }),
    });
    setRightOpen(true);
  }

  function applyRightWidth(side: Exclude<PanelSide, "outline">, value: number) {
    if (side === "wiki") setWikiWidth(value);
    else setAssistantWidth(value);
  }

  function clampWidth(side: PanelSide, value: number) {
    const { min, max } = panelLimits[side];
    const layoutWidth = readerLayoutRef.current?.getBoundingClientRect().width || window.innerWidth;
    const otherWidth = side === "outline"
      ? (openRef.current.right ? widthsRef.current.right : 0)
      : (openRef.current.left ? widthsRef.current.outline : 0);
    const available = layoutWidth - otherWidth - documentMinimum;
    return Math.round(Math.min(max, Math.max(min, Math.min(value, available))));
  }

  function resizeBy(side: PanelSide, delta: number) {
    if (side === "outline") setOutlineWidth(clampWidth(side, outlineWidth + delta));
    else applyRightWidth(side, clampWidth(side, rightWidth - delta));
  }

  function handleResizeKeyDown(side: PanelSide, event: KeyboardEvent<HTMLDivElement>) {
    const step = event.shiftKey ? 48 : 16;
    if (event.key === "ArrowLeft") { event.preventDefault(); resizeBy(side, -step); }
    else if (event.key === "ArrowRight") { event.preventDefault(); resizeBy(side, step); }
    else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      const value = clampWidth(side, panelLimits[side][event.key === "Home" ? "min" : "max"]);
      if (side === "outline") setOutlineWidth(value); else applyRightWidth(side, value);
    }
  }

  function startResize(side: PanelSide, event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    event.preventDefault();
    resizeRef.current = {
      side,
      startX: event.clientX,
      startWidth: side === "outline" ? outlineWidth : rightWidth,
      pointerId: event.pointerId,
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
    document.body.classList.add("is-reader-resizing");
  }

  useEffect(() => {
    function move(event: PointerEvent) {
      const resize = resizeRef.current;
      if (!resize || resize.pointerId !== event.pointerId) return;
      const delta = event.clientX - resize.startX;
      const value = resize.side === "outline" ? resize.startWidth + delta : resize.startWidth - delta;
      if (resize.side === "outline") setOutlineWidth(clampWidth(resize.side, value));
      else applyRightWidth(resize.side, clampWidth(resize.side, value));
    }
    function stop() {
      if (!resizeRef.current) return;
      resizeRef.current = undefined;
      document.body.classList.remove("is-reader-resizing");
    }
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
    window.addEventListener("blur", stop);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
      window.removeEventListener("blur", stop);
      resizeRef.current = undefined;
      document.body.classList.remove("is-reader-resizing");
    };
  }, []);

  // 段落/图表/公式分析需要右侧助手面板：架构模式下自动退回，用户无需先找关闭按钮。
  function exitOutlineMode() {
    if (props.outlineActive) props.onOutlineClose?.();
  }

  const layoutStyle = {
    "--reader-outline-width": `${outlineWidth}px`,
    "--reader-assistant-width": `${rightWidth}px`,
  } as CSSProperties;

  return (
    <div className="reader-shell">
      <header className="reader-topbar">
        <button className="back-button" onClick={onBack} type="button"><ArrowLeft size={17} />返回文献库</button>
        <div className="reader-title"><strong>{paper.title}</strong></div>
        <div className="reader-toolbar">
          {study && <button className="study-return" type="button" onClick={()=>study.compare(study.backToStudy?undefined:{include:paper.id})}><Columns2 size={15}/>{study.backToStudy?"返回对比":"加入对比"}</button>}
          {study?.add && selectedBlock && <button type="button" className="study-return" onClick={()=>{
            const text=props.selectionText?.trim()||selectedBlock.text;
            const ref=evidenceFrom(paper,selectedBlock.id,text);
            study.add?.([{kind:"source",text,refs:[ref]}]);
          }}>摘入笔记</button>}
          {study?.notes && <button className="icon-button" aria-label="研究笔记" title="研究笔记" onClick={study.notes}><NotebookPen size={16}/></button>}
          <button type="button" className="wordbook-button" aria-label="打开单词表" title="单词表" onClick={props.onOpenWordbook}><BookMarked size={17} /><span>单词表</span><small>{props.wordbookCount ?? 0}</small></button>
          <button className="icon-button" aria-label={leftOpen ? "收起目录" : "展开目录"} onClick={toggleOutline}><PanelLeftClose size={17} /></button>
          <button ref={assistantToggleRef} className="icon-button" aria-label={rightOpen ? "收起助手" : "展开助手"} onClick={toggleAssistant}><PanelRightClose size={17} /></button>
          <button className={`icon-button ${outlineActive ? "is-active" : ""}`} aria-pressed={outlineActive} aria-label={outlineActive ? "关闭文章架构" : "生成文章架构"} title={outlineActive ? "关闭文章架构，回到段落理解" : "生成文章架构"} disabled={props.pendingAction === "wiki-thread" && !outlineActive} onClick={props.onBuildOutline}>{props.pendingAction === "wiki-thread" && !outlineActive ? <LoaderCircle className="spin" size={17} /> : <Network size={17} />}</button>
          <ThemeToggle variant="icon" />
          <button className="icon-button" aria-label="服务配置" onClick={onOpenSettings}><Settings2 size={17} /></button>
          <button className="icon-button" aria-label="搜索正文" aria-pressed={searchOpen} onClick={() => setSearchOpen(!searchOpen)}><Search size={17} /></button>
        </div>
      </header>
      {props.readerTabs && props.readerTabs.length >= 1 ? <ReaderTabs
        tabs={props.readerTabs}
        activeId={paper.id}
        onSelect={(id) => props.onSelectTab?.(id)}
        onClose={(id) => props.onCloseTab?.(id)}
        onAdd={() => props.onAddTab?.()}
      /> : null}
      {toastPaperId === paper.id ? <div className="reader-ready-toast" role="status">
        <span className="reader-ready-toast-icon"><Check size={17} aria-hidden="true" /></span>
        <div><strong>段落定位已就绪</strong><span>点击原文或划选句子开始理解</span></div>
        <button className="icon-button" aria-label="关闭定位提示" type="button" onClick={() => setToastPaperId(null)}><X size={16} /></button>
      </div> : null}
      {searchOpen ? <div className="reader-searchbar"><Search size={16} /><input autoFocus aria-label="搜索正文内容" onChange={(event) => setSearchQuery(event.target.value)} placeholder="搜索正文内容" type="search" value={searchQuery} /><span>{visibleBlocks.length} 个匹配段落</span></div> : null}
      <div ref={readerLayoutRef} className={`reader-layout ${!leftOpen ? "left-collapsed" : ""} ${!rightOpen ? "right-collapsed" : ""} ${outlineActive ? "outline-mode" : ""}`} style={layoutStyle}>
        {leftOpen ? <aside className="reader-outline">
          <div className="outline-label">论文目录</div>
          {outline.length ? <nav className="outline-sections" aria-label="论文目录">
            {outline.map(({ block, level }) => <button className="outline-heading" data-heading-level={level} key={block.id} onClick={() => navigate(block)} style={{ "--outline-level": level } as CSSProperties} title={block.text}>{block.text}</button>)}
          </nav> : <p className="outline-empty">尚未识别出论文标题</p>}
        </aside> : null}
        {leftOpen ? <div className="reader-resizer reader-resizer-left" role="separator" aria-label="调整目录宽度" title="拖动调整目录宽度" aria-orientation="vertical" aria-valuemin={panelLimits.outline.min} aria-valuemax={clampWidth("outline", panelLimits.outline.max)} aria-valuenow={outlineWidth} tabIndex={0} onKeyDown={(event) => handleResizeKeyDown("outline", event)} onPointerDown={(event) => startResize("outline", event)} /> : null}
        <main className={`reader-document ${paper.sourceFormat && paper.sourceFormat !== "pdf" ? "is-deck" : "is-pdf"}`}>
          {paper.sourceFormat && paper.sourceFormat !== "pdf" ? <DeckView
            paper={paper}
            selectedBlockId={selectedBlock?.id ?? null}
            navigationTarget={navigationTarget}
            readingPage={page}
            onSelect={(block) => { select(block); props.onSelectBlock(block); }}
            onAnalyzeParagraph={(block) => {
              setPage(block.pageNumber);
              exitOutlineMode();
              setRightOpen(true);
              props.onPosition({ mode: "pdf", page: block.pageNumber, blockId: block.id });
              if (props.aiAvailable) props.onAnalyzeParagraph(block);
              else onOpenSettings();
            }}
            onPosition={(pageNumber) => { setPage(pageNumber); props.onPosition({ mode: "pdf", page: pageNumber }); }}
            loadImage={(block) => loadChartImage(paper.originalId, block)}
            onSelectText={(block, text) => {
              select(block);
              props.onSelectText(block, text);
              setRightOpen(true);
            }}
          /> : <PdfPreview deckMode={paper.readingMode === "deck"} paperId={paper.id} originalId={paper.originalId} page={page} onPage={original} navigationTarget={navigationTarget}
            onAnalyzeParagraph={(block, pageNumber = block.pageNumber, regionId) => {
              setPage(pageNumber);
              exitOutlineMode();
              setRightOpen(true);
              props.onPosition({ mode: "pdf", page: pageNumber, blockId: block.id, ...(regionId ? { regionId } : {}) });
              if (props.aiAvailable) props.onAnalyzeParagraph(block);
              else { select(block, pageNumber, regionId); onOpenSettings(); }
            }}
            onAnalyzeChart={(block, pageNumber = block.pageNumber, regionId) => {
              setChartAnalysisRequestId((current) => (current ?? 0) + 1);
              setPage(pageNumber);
              exitOutlineMode();
              setRightOpen(true);
              props.onPosition({ mode: "pdf", page: pageNumber, blockId: block.id, ...(regionId ? { regionId } : {}) });
              if (props.aiAvailable) props.onAnalyzeChart?.(block);
              else { select(block, pageNumber, regionId); onOpenSettings(); }
            }}
            onAnalyzeEquation={(block, pageNumber = block.pageNumber, regionId) => {
              setEquationAnalysisRequestId((current) => (current ?? 0) + 1);
              setPage(pageNumber);
              exitOutlineMode();
              setRightOpen(true);
              props.onPosition({ mode: "pdf", page: pageNumber, blockId: block.id, ...(regionId ? { regionId } : {}) });
              if (props.aiAvailable) props.onAnalyzeEquation?.(block);
              else { select(block, pageNumber, regionId); onOpenSettings(); }
            }}
             onAddToConversation={props.researchPanel ? (block, pageNumber = block.pageNumber, regionId) => {
              select(block, pageNumber, regionId);
              exitOutlineMode();
              addToConversation(block, selectedBlock?.id === block.id ? props.selectionText || block.text : block.text);
            } : undefined}
            onVisiblePage={(visiblePage) => { setPage(visiblePage); props.onPosition({ mode: "pdf", page: visiblePage }); }}
            onReimport={props.onReimport} blocks={visibleBlocks} activeBlockId={selectedBlock?.id ?? null} onSelect={select} onSelectText={(block, text, pageNumber, regionId) => { select(block, pageNumber, regionId); props.onSelectText(block, text); }} focusTarget={focusTarget} onVisibleBlock={(block, pageNumber = block.pageNumber, regionId) => props.onPosition({ mode: "pdf", page: pageNumber, blockId: block.id, ...(regionId ? { regionId } : {}) })} />}
        </main>
        {rightOpen ? <div className="reader-resizer reader-resizer-right" role="separator" aria-label={outlineActive ? "调整架构面板宽度" : "调整篇篇侧栏宽度"} title={outlineActive ? "拖动调整架构面板宽度" : "拖动调整篇篇侧栏宽度"} aria-orientation="vertical" aria-valuemin={rightLimits.min} aria-valuemax={clampWidth(rightSide, rightLimits.max)} aria-valuenow={rightWidth} tabIndex={0} onKeyDown={(event) => handleResizeKeyDown(rightSide, event)} onPointerDown={(event) => startResize(rightSide, event)} /> : null}
        {rightOpen && !outlineActive ? <ReaderAssistant deckMode={paper.readingMode === "deck" || Boolean(paper.sourceFormat && paper.sourceFormat !== "pdf")} chartAnalysisRequestId={chartAnalysisRequestId} equationAnalysisRequestId={equationAnalysisRequestId}
          researchPanel={props.researchPanel} radarPanel={<PaperRadar paper={paper} library={props.library} />} draftAppend={draftAppend}
          paragraphReadingMode={props.paragraphReadingMode ?? "standard"}
          onParagraphReadingModeChange={props.onParagraphReadingModeChange ?? (() => undefined)}
          vocabularyBlock={props.vocabularyBlock} onSaveTerm={props.onSaveTerm} isTermSaved={props.isTermSaved} originalId={paper.originalId}
          selectedBlock={selectedBlock} answer={props.streamingOutput?.operation === "qa" ? props.streamingOutput.text : answer}
          isBusy={isBusy} onTranslate={onTranslate} onReadChart={props.onReadChart} chartReading={props.chartReading}
          onReadEquation={props.onReadEquation} equationReading={props.equationReading}
          onExplain={props.onExplain} explanation={props.streamingOutput?.operation === "explain" ? props.streamingOutput.text : props.explanation}
          onAsk={props.aiAvailable ? onAsk : onOpenSettings}
          translation={props.streamingOutput?.operation === "translate" ? props.streamingOutput.text : props.translation}
          selectionText={props.selectionText} serviceLabel={props.serviceLabel} serviceModel={props.serviceModel} aiAvailable={props.aiAvailable}
          onOpenSettings={onOpenSettings} actionError={actionError} pendingAction={props.pendingAction}
          pendingParagraphActions={props.pendingParagraphActions} paragraphAnalysisRequestId={props.paragraphAnalysisRequestId}
          paragraphInsightText={props.paragraphInsightText} streamingOutput={props.streamingOutput} insight={props.insight}
          onInsight={props.aiAvailable ? props.onInsight : onOpenSettings} guide={props.guide}
          onGuide={props.aiAvailable ? props.onGuide : onOpenSettings} vocabulary={props.vocabulary}
          onJump={(id) => { const block = blocks.find((item) => item.id === id); if (block) navigate(block); }} /> : null}
        {rightOpen && outlineActive ? props.outlinePanel : null}
      </div>
    </div>
  );
}
