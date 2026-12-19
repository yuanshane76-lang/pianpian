import { resolveEvidence, type EvidenceRef } from "../domain/evidence";
import type { PaperRecord } from "../domain/library";
import { getDesktopBridge } from "../platform/electron";

export interface NoteInput {
  kind: "source" | "inference" | "personal";
  text: string;
  refs: EvidenceRef[];
}

export interface NoteEntry extends NoteInput {
  id: string;
  draftTitle?: string;
  edited?: boolean;
}

export interface Notebook {
  id: string;
  title: string;
  entries: NoteEntry[];
}

interface Draft {
  title: string;
  entries: NoteEntry[];
}

interface Library {
  active: string;
  books: Notebook[];
  drafts: Draft[];
}

export type Format = "markdown" | "docx" | "obsidian";
const KEY = "zhiyan-workbench.notebooks.v1";
const newId = () => crypto.randomUUID();
const newBook = (title: string): Notebook => ({ id: newId(), title, entries: [] });

function isEntry(entry: NoteEntry) {
  return entry && typeof entry.id === "string" && typeof entry.text === "string"
    && ["source", "inference", "personal"].includes(entry.kind)
    && Array.isArray(entry.refs) && entry.refs.every(ref => ref && typeof ref.paperId === "string"
      && typeof ref.title === "string" && typeof ref.quote === "string" && typeof ref.blockId === "string"
      && typeof ref.revision === "string" && Array.isArray(ref.authors) && ref.authors.every(name => typeof name === "string")
      && ["located", "stale", "missing", "metadata", "abstract", "unverified", "unplaced"].includes(ref.status));
}

function load(): Library {
  const raw = window.localStorage.getItem(KEY);
  if (!raw) {
    const book = newBook("研究笔记");
    return { active: book.id, books: [book], drafts: [] };
  }
  const data: Library = JSON.parse(raw);
  if (!Array.isArray(data.books) || !Array.isArray(data.drafts)
    || !data.books.every(book => book && typeof book.id === "string")
    || !data.books.some(book => book.id === data.active)
    || ![...data.books, ...data.drafts].every(book => book && typeof book.title === "string"
      && Array.isArray(book.entries) && book.entries.every(isEntry))) {
    throw new Error("笔记存档格式无效");
  }
  return data;
}

export function resolveEntries(entries: NoteEntry[], papers: PaperRecord[]) {
  return entries.map(item => ({ ...item, refs: item.refs.map(ref => resolveEvidence(ref, papers)) }));
}

export async function exportNotebook(book: Notebook, format: Format, papers: PaperRecord[]) {
  const bridge = getDesktopBridge();
  if (!bridge) throw new Error("请使用篇篇桌面版保存笔记。");
  const entries = resolveEntries(book.entries, papers).map(({ kind, text, refs }) => ({
    kind, text,
    refs: refs.map(({ title, authors, year, doi, page, quote, status, verified }) =>
      ({ title, authors, year, doi, page, quote, status, verified: status === "located" && verified === true })),
  }));
  return bridge.invoke<{ saved: boolean; filePath?: string }>("zhiyan:agent:export-notebook", {
    title: book.title, entries, format,
  });
}

export function mayReplace(entry: NoteEntry, title: string) {
  return entry.kind === "inference" && entry.draftTitle === title && !entry.edited && !entry.refs.some(ref => ref.verified);
}

function removeExcerpt(entry: NoteEntry, paperId: string, keep: boolean): NoteEntry {
  let text = entry.text;
  const refs = entry.refs.map(ref => {
    if (ref.paperId !== paperId) return ref;
    if (!keep && ref.quote) text = text.replaceAll(ref.quote, "〔原文摘录已移除〕");
    return { ...ref, status: "missing" as const, verified: false, quote: keep ? ref.quote : "" };
  });
  return { ...entry, refs, text };
}

// Keep edits independent of the reader's render cycle. One storage write contains
// all books and pending proposals, so switching views cannot lose a pending draft.
export function createNotebookStore() {
  const listeners = new Set<() => void>();
  const undo: Library[] = [];
  let library: Library;
  let locked = false;
  let lastEdit = "";
  try {
    library = load();
  } catch {
    locked = true;
    const book = newBook("研究笔记");
    library = { active: book.id, books: [book], drafts: [] };
  }
  const current = () => library.books.find(book => book.id === library.active)!;
  const snapshot = (warning = "") => ({ library, warning, book: current(), canUndo: Boolean(undo.length) });
  let state = snapshot(locked ? "读取笔记失败。原档案未覆盖，当前编辑未能保存，请先导出。" : "");

  function publish(next: Library, editKey = "", record = true, warning = "") {
    if (record && (!editKey || editKey !== lastEdit)) {
      undo.push(library);
      if (undo.length > 30) undo.shift();
    }
    lastEdit = editKey;
    library = next;
    state = snapshot(warning);
    for (const notify of listeners) notify();
  }

  function change(next: Library, editKey = "", record = true) {
    let warning = locked ? "原档案读取失败。当前编辑未能保存，请先导出。" : "";
    if (!locked) {
      try {
        window.localStorage.setItem(KEY, JSON.stringify(next));
      } catch {
        warning = "未能保存本地笔记。请立即导出，并检查本地存储空间。";
      }
    }
    publish(next, editKey, record, warning);
  }

  // Stage the storage write before deleting the file. Keep the editor and its
  // undo snapshots intact until the main process confirms the deletion.
  function prepareSourceRemoval(paperId: string, keepExcerpts: boolean) {
    const clean = <T extends Draft>(book: T) => ({
      ...book, entries: book.entries.map(entry => removeExcerpt(entry, paperId, keepExcerpts)),
    });
    const scrub = (old: Library) => ({ ...old, books: old.books.map(clean), drafts: old.drafts.map(clean) });
    const next = scrub(library);
    let previous: string | null;
    try {
      if (locked) throw Error();
      previous = window.localStorage.getItem(KEY);
      window.localStorage.setItem(KEY, JSON.stringify(next));
    } catch {
      throw Error("无法保存笔记中的引用变更，文献尚未删除。请检查本机存储空间。");
    }
    return {
      commit() {
        for (let i = 0; i < undo.length; i++) undo[i] = scrub(undo[i]);
        publish(next, "", false);
      },
      rollback() {
        if (previous === null) window.localStorage.removeItem(KEY);
        else window.localStorage.setItem(KEY, previous);
      },
    };
  }

  function update(book: Notebook, editKey = "") {
    change({ ...library, books: library.books.map(item => item.id === book.id ? book : item) }, editKey);
  }

  function append(entries: NoteEntry[]) {
    update({ ...current(), entries: [...current().entries, ...entries] });
  }

  return {
    get: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    undo() {
      const previous = undo.pop();
      if (previous) change(previous, "", false);
    },
    finishEdit() { lastEdit = ""; },
    select(id: string) {
      if (library.books.some(book => book.id === id)) change({ ...library, active: id }, "", false);
    },
    create() {
      const book = newBook(`新笔记 ${library.books.length + 1}`);
      change({ ...library, books: [book, ...library.books], active: book.id });
    },
    rename(title: string) { update({ ...current(), title }, `rename-${library.active}`); },
    add(items: NoteInput[], options?: { draftTitle?: string }) {
      const title = options?.draftTitle?.trim();
      const entries: NoteEntry[] = items.map(item => ({
        ...item, id: newId(), draftTitle: title, refs: item.refs.map(ref => ({ ...ref })),
      }));
      if (!entries.length) return;
      if (title) change({ ...library, drafts: [{ title, entries }, ...library.drafts] });
      else append(entries);
    },
    draft(action: "dismiss" | "append" | "replace" | "create") {
      const [pending, ...drafts] = library.drafts;
      if (!pending) return;
      const book = current();
      if (action === "dismiss") return change({ ...library, drafts });
      if (action === "create") {
        const fresh = { ...newBook(pending.title), entries: pending.entries };
        return change({ ...library, books: [fresh, ...library.books], active: fresh.id, drafts });
      }
      const kept = action === "replace" ? book.entries.filter(entry => !mayReplace(entry, pending.title)) : book.entries;
      const next = { ...book, entries: [...kept, ...pending.entries] };
      return change({ ...library, drafts, books: library.books.map(item => item === book ? next : item) });
    },
    personal() {
      const entry: NoteEntry = { id: newId(), kind: "personal", text: "", refs: [] };
      append([entry]);
      return entry.id;
    },
    edit(id: string, value: string) {
      const book = current();
      update({ ...book, entries: book.entries.map(entry => entry.id === id ? {
        ...entry, edited: true, text: value, refs: entry.refs.map(ref => ({ ...ref, verified: false })),
      } : entry) }, `edit-${id}`);
    },
    check(id: string, index: number, verified: boolean) {
      const book = current();
      update({ ...book, entries: book.entries.map(entry => entry.id === id ? {
        ...entry, refs: entry.refs.map((ref, i) => i === index && ref.status === "located" ? { ...ref, verified } : ref),
      } : entry) });
    },
    remove(id: string) {
      const book = current();
      update({ ...book, entries: book.entries.filter(entry => entry.id !== id) });
    },
    move(id: string, step: -1 | 1) {
      const book = current();
      const entries = [...book.entries];
      const index = entries.findIndex(entry => entry.id === id);
      if (index < 0 || !entries[index + step]) return;
      [entries[index], entries[index + step]] = [entries[index + step], entries[index]];
      update({ ...book, entries });
    },
    hasSource(paperId: string) {
      return [...library.books, ...library.drafts, ...undo.flatMap(old => [...old.books, ...old.drafts])]
        .some(book => book.entries.some(entry => entry.refs.some(ref => ref.paperId === paperId && ref.status !== "missing")));
    },
    prepareSourceRemoval,
    removeSource(paperId: string, keepExcerpts: boolean) {
      try { prepareSourceRemoval(paperId, keepExcerpts).commit(); return true; }
      catch { return false; }
    },
  };
}

export type NotebookStore = ReturnType<typeof createNotebookStore>;
