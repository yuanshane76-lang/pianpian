import { ArrowDown, ArrowUp, BookOpen, Check, ChevronLeft, Download, FileText, PenLine, Plus, Trash2, Undo2, X } from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import type { EvidenceRef } from "../../domain/evidence";
import type { PaperRecord } from "../../domain/library";
import {
  createNotebookStore, exportNotebook, mayReplace, resolveEntries,
  type Format, type NotebookStore, type NoteEntry, type NoteInput,
} from "../../services/notebook";
import { MarkdownContent } from "../reader/MarkdownContent";
import "./Notebook.css";

export type { NoteInput };
interface Navigation {
  papers: PaperRecord[];
  onJump: (ref: EvidenceRef) => void;
}

interface Position {
  scroll: number;
  editing?: string;
  selection?: [number, number];
  preview?: boolean;
  format?: Format;
}

const labels = { source: "作者原文", inference: "篇篇推断", personal: "我的备注" };
const statuses = {
  unplaced: "幻灯片缺少坐标，未定位", located: "已定位原文，待核对", missing: "来源已移除", stale: "原文版本已变化",
  metadata: "仅书目信息", unverified: "未能核实出处", abstract: "仅摘要",
};

function reviewed(ref: EvidenceRef) { return ref.status === "located" && ref.verified === true; }

function References({ item, number, onJump, onCheck }: {
  item: NoteEntry;
  number: number;
  onJump: Navigation["onJump"];
  onCheck?: (index: number, verified: boolean) => void;
}) {
  if (!item.refs.length && item.kind !== "personal") return <small className="pp-note-warn">尚无原文依据，待核对</small>;
  return <>{item.refs.map((ref, i) => {
    const canJump = ref.status === "located";
    const checked = reviewed(ref);
    return <section key={i} className="pp-note-origin">
      <div className="pp-note-line">
        <button type="button" className="pp-note-link" disabled={!canJump}
          aria-label={`查看第 ${number} 段的原文 ${i + 1}`} onClick={() => onJump(ref)}>
          <BookOpen size={14} />{ref.title}{ref.page ? `，第 ${ref.page} 页` : ""}
        </button>
        <small className={checked ? "pp-note-checked" : "pp-note-warn"}>
          {checked ? "已核对原文" : statuses[ref.status]}
        </small>
      </div>
      {ref.quote && ref.status !== "metadata" ? <blockquote>{ref.quote}</blockquote> : null}
      <div className="pp-note-line">
        <small>{[ref.authors.join("、"), ref.year, ref.doi && `DOI ${ref.doi}`].filter(Boolean).join("，")}</small>
        {onCheck && canJump ? <label><input type="checkbox" checked={checked} onChange={event => onCheck(i, event.target.checked)} />
          我已确认原文支持这段话</label> : null}
      </div>
    </section>;
  })}</>;
}

function DraftPreview({ papers, store, onJump }: Navigation & { store: NotebookStore }) {
  const { book, library } = store.get();
  const pending = library.drafts[0];
  const [previous, proposed] = useMemo(() => pending
    ? [book.entries.filter(entry => mayReplace(entry, pending.title)), resolveEntries(pending.entries, papers)]
    : [[], []], [book.entries, pending, papers]);
  if (!pending) return null;
  return <section className="pp-note-proposal" aria-label="研究助手草稿">
    <small>研究助手草稿　尚未写入{library.drafts.length > 1 ? `，还有 ${library.drafts.length - 1} 份待处理` : ""}</small>
    <h3>{pending.title}</h3>
    {previous.length ? <>
      <h4>当前笔记中可替换的 {previous.length} 段</h4>
      {previous.map(old => <MarkdownContent key={old.id} text={old.text} />)}
      <h4>本次新内容</h4>
    </> : null}
    {proposed.map((entry, index) => <div key={entry.id}>
      <MarkdownContent text={entry.text} /><References item={entry} number={index + 1} onJump={onJump} />
    </div>)}
    <p>替换仅影响这份草稿中未编辑、未确认的推断。手改内容、原文与个人备注会保留。</p>
    <div className="pp-note-actions">
      <button className="pp-note-primary" onClick={() => store.draft("append")}>追加到当前笔记</button>
      {previous.length ? <button onClick={() => store.draft("replace")}>替换未编辑的模型段落</button> : null}
      <button onClick={() => store.draft("create")}>另存为新笔记</button>
      <button onClick={() => store.draft("dismiss")}>忽略这次草稿</button>
    </div>
  </section>;
}

function NotebookPanel({ store, papers, onJump, onClose, position }: Navigation & {
  store: NotebookStore;
  onClose: () => void;
  position: Position;
}) {
  const { book, library, warning, canUndo } = useSyncExternalStore(store.subscribe, store.get);
  const [editing, setEditing] = useState(position.editing);
  const [preview, setPreview] = useState(Boolean(position.preview));
  const [format, setFormat] = useState<Format>(position.format ?? "markdown");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const editorScroll = useRef(position.scroll);
  const dialog = useRef<HTMLDialogElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const entries = useMemo(() => resolveEntries(book.entries, papers), [book.entries, papers]);
  const unresolved = entries.reduce((count, item) => count + (item.refs.length
    ? item.refs.filter(ref => !reviewed(ref)).length : item.kind === "personal" ? 0 : 1), 0);
  const incomplete = !book.title.trim() || !entries.length || entries.some(entry => !entry.text.trim());

  useLayoutEffect(() => {
    const element = dialog.current!;
    if (typeof element.showModal === "function") element.showModal();
    else element.open = true;
    const scroller = scroll.current!;
    scroller.scrollTop = position.scroll;
    return () => {
      position.scroll = scroller.scrollTop;
      element.close?.();
    };
  }, [position]);

  useLayoutEffect(() => {
    const area = input.current;
    if (!area) return;
    area.focus({ preventScroll: true });
    if (position.selection) {
      area.setSelectionRange(...position.selection);
      position.selection = undefined;
    } else area.scrollIntoView?.({ block: "nearest" });
  }, [editing, preview, position]);

  function edit(id?: string) {
    setMessage("");
    store.finishEdit();
    position.editing = id;
    setEditing(id);
  }

  function togglePreview(next: boolean) {
    setMessage("");
    store.finishEdit();
    if (next) {
      editorScroll.current = scroll.current?.scrollTop ?? 0;
      position.selection = input.current ? [input.current.selectionStart, input.current.selectionEnd] : undefined;
    }
    position.preview = next;
    setPreview(next);
    if (scroll.current) scroll.current.scrollTop = next ? 0 : editorScroll.current;
  }

  function close() {
    if (input.current) position.selection = [input.current.selectionStart, input.current.selectionEnd];
    store.finishEdit();
    onClose();
  }

  function jump(ref: EvidenceRef) {
    close();
    onJump(ref);
  }

  async function save() {
    if (busy || incomplete) return;
    setBusy(true);
    setMessage("");
    try {
      const result = await exportNotebook(book, format, papers);
      setMessage(result.saved ? `笔记已保存${result.filePath ? `　${result.filePath}` : ""}` : "已取消，笔记未导出。");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "导出失败，请重试。");
    } finally { setBusy(false); }
  }

  return createPortal(<dialog ref={dialog} className="pp-notebook" aria-label="研究笔记"
    onCancel={event => { event.preventDefault(); if (!busy) close(); }}>
    <header className="pp-note-line">
      <div><FileText size={18} /><strong>{preview ? "导出预览" : "研究笔记"}</strong><small>{entries.length} 段</small></div>
      <div>
        {!preview ? <>
          <select aria-label="切换笔记" value={book.id} onChange={event => {
            edit();
            store.select(event.target.value);
            if (scroll.current) scroll.current.scrollTop = 0;
          }}>
            {library.books.map(item => <option key={item.id} value={item.id}>{item.title || "未命名笔记"}</option>)}
          </select>
          <button aria-label="新建笔记" title="新建笔记" onClick={() => { edit(); store.create(); }}><Plus size={16} /></button>
        </> : null}
        <button disabled={busy} aria-label="关闭研究笔记" title="关闭" onClick={close}><X size={17} /></button>
      </div>
    </header>
    {warning ? <p className="pp-note-warning" role="alert">{warning}</p> : null}
    <div className="pp-note-scroll" ref={scroll}>
      {!preview && <DraftPreview store={store} papers={papers} onJump={jump} />}
      {preview ? <h2>{book.title}</h2> : <input className="pp-note-title" aria-label="笔记标题" maxLength={500}
        value={book.title} placeholder="为笔记命名" onBlur={store.finishEdit} onChange={event => store.rename(event.target.value)} />}
      {preview && <p className={unresolved ? "pp-note-warning" : "pp-note-checked"}>
        {unresolved ? `有 ${unresolved} 项待核对。可以继续导出，脚注会保留各项来源状态。` : "没有待核对的来源。"}
      </p>}
      {!entries.length && !library.drafts.length ? <div className="pp-note-empty">
        <BookOpen size={28} /><h3>把读到的证据放在一起</h3>
        <p>从原文、研究对话或对比表加入内容，也可以先写自己的想法。</p>
      </div> : null}
      {entries.map((item, index) => {
        const n = index + 1;
        return <article key={item.id} className="pp-note-item" data-kind={item.kind}>
          <div className="pp-note-line">
            <div><small>{String(n).padStart(2, "0")}</small><strong>{labels[item.kind]}</strong>
              {item.edited && item.kind !== "personal" && <small>已编辑</small>}</div>
            {!preview && <div>
              {editing === item.id ? <button onClick={() => edit()}><Check size={14} />完成编辑</button>
                : <button aria-label={`编辑第 ${n} 段`} title="编辑" onClick={() => edit(item.id)}><PenLine size={14} /></button>}
              <button disabled={!index} aria-label={`上移第 ${n} 段`} title="上移" onClick={() => store.move(item.id, -1)}><ArrowUp size={14} /></button>
              <button disabled={n === entries.length} aria-label={`下移第 ${n} 段`} title="下移" onClick={() => store.move(item.id, 1)}><ArrowDown size={14} /></button>
              <button aria-label={`移除第 ${n} 段`} title="移除" onClick={() => { edit(); store.remove(item.id); }}><Trash2 size={14} /></button>
            </div>}
          </div>
          {!preview && editing === item.id ? <textarea ref={input} aria-label={`第 ${n} 段正文`} value={item.text}
            placeholder="写下你的判断，支持 Markdown" rows={Math.min(14, Math.max(4, item.text.split("\n").length + 1))}
            onChange={event => store.edit(item.id, event.target.value)} />
            : <MarkdownContent text={item.text || "这段还没写完，可编辑或移除。"} />}
          <References item={item} number={n} onJump={jump}
            onCheck={preview ? undefined : (index, checked) => store.check(item.id, index, checked)} />
        </article>;
      })}
    </div>
    <footer>
      {message && <p role="status">{message}</p>}
      {preview && format === "obsidian" && <p>在库目录中保存。移动时请一并复制旁边的 Sources 来源文件夹。</p>}
      {!preview && incomplete && entries.length > 0 && <p>请补齐标题与空白段落后再导出。</p>}
      <div className="pp-note-line">
        {preview ? <>
          <button disabled={busy} onClick={() => togglePreview(false)}><ChevronLeft size={14} />返回编辑</button>
          <div>
            <select aria-label="导出格式" value={format} disabled={busy}
              onChange={event => { setMessage(""); position.format = event.target.value as Format; setFormat(position.format); }}>
              <option value="markdown">Markdown</option><option value="docx">Word (.docx)</option><option value="obsidian">Obsidian</option>
            </select>
            <button className="pp-note-primary" disabled={busy || incomplete} onClick={save}><Download size={14} />{busy ? "正在保存…" : "保存到本机"}</button>
          </div>
        </> : <>
          <div>
            <button onClick={() => edit(store.personal())}><Plus size={14} />写备注</button>
            <button disabled={!canUndo} onClick={() => { edit(); store.undo(); }}><Undo2 size={14} />撤销</button>
          </div>
          <div>{!warning && entries.length > 0 && <small>已存本机</small>}
            <button disabled={incomplete} className="pp-note-primary" onClick={() => togglePreview(true)}>预览导出</button>
          </div>
        </>}
      </div>
    </footer>
  </dialog>, document.body);
}

export function useNotebook() {
  const [store] = useState(createNotebookStore);
  const [open, setOpen] = useState(false);
  const position = useRef<Position>({ scroll: 0 });
  const show = () => setOpen(true);
  const close = () => setOpen(false);
  return {
    open, show, close, hasStorageError: () => Boolean(store.get().warning),
    add: (entries: NoteInput[], options?: { draftTitle?: string }) => {
      if (!entries.length) return;
      store.add(entries, options);
    position.current = { scroll: options?.draftTitle ? 0 : Number.MAX_SAFE_INTEGER, format: position.current.format };
      show();
    },
    removeSource: store.removeSource,
    prepareSourceRemoval: store.prepareSourceRemoval,
    hasSource: store.hasSource,
    panel: (props: Navigation) => open
      ? <NotebookPanel {...props} onClose={close} position={position.current} store={store} />
      : null,
  };
}
