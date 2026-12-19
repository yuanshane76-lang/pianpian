import { useEffect, useRef, useState } from "react";
import type { PaperRecord } from "../domain/library";
import { readImports, writeImports, type ImportEntry } from "../services/importJournal";

type ImportResult = { paperId: string; duplicateOf?: string };
type FileJob = { key: string; file: File };
export type ImportHandler = (files: File | File[]) => Promise<void>;

// One local writer keeps ordering and content deduplication deterministic.
// Processing a new drop appends to the same list even during asynchronous saves.
export function useImportQueue(
  save: (file: File, focus: boolean) => Promise<ImportResult>,
  onBusy: (busy: boolean) => void,
  onError: (message: string | null) => void,
) {
  const [entries, setEntries] = useState(readImports);
  const [unsaved, setUnsaved] = useState(false);
  const pending = useRef<FileJob[]>([]);
  const failed = useRef(new Map<string, File>());
  const working = useRef(false);
  const mounted = useRef(true);
  const latest = useRef(save);
  latest.current = save;
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => { setUnsaved(!writeImports(entries)); }, [entries]);

  function patch(key: string, changes: Partial<ImportEntry>) {
    setEntries(items => items.map(row => row.key === key ? { ...row, ...changes } : row));
  }

  async function drain() {
    if (working.current) return;
    working.current = true;
    onBusy(true);
    let focus = true;
    try {
      while (mounted.current && pending.current.length) {
        const { key, file } = pending.current.shift()!;
        patch(key, { phase: "saving", error: undefined });
        try {
          if (!/\.(pdf|pptx?)$/i.test(file.name)) throw Error("仅支持 PDF、PPTX 和 PPT");
          const { paperId, duplicateOf } = await latest.current(file, focus);
          if (!mounted.current) return;
          focus = false;
          failed.current.delete(key);
          setEntries(items => items.map(row => row.key !== key ? row : ({
            ...row, paperId, phase: duplicateOf ? "duplicate" : "saved",
            duplicateOf: duplicateOf ? items.find(it => it.phase === "saved" && it.paperId === paperId)?.name ?? duplicateOf : undefined,
          })));
        } catch (cause) {
          if (!mounted.current) return;
          const error = cause instanceof Error ? cause.message : "保存失败，请检查原件后重试";
          failed.current.set(key, file);
          patch(key, { phase: "failed", error });
          onError(`导入失败 ${file.name}：${error}`);
        }
      }
    } finally {
      working.current = false;
      if (mounted.current) onBusy(false);
    }
  }

  const enqueue: ImportHandler = async files => {
    const jobs = (Array.isArray(files) ? files : [files]).map(file => ({ key: crypto.randomUUID(), file }));
    if (!jobs.length) return;
    onError(null);
    setEntries(items => [...items, ...jobs.map(({ key, file }) => ({ key, name: file.name, phase: "waiting" as const }))]);
    pending.current.push(...jobs);
    await drain();
  };
  function retry(key: string, file?: File) {
    const source = file ?? failed.current.get(key);
    if (!source) return;
    failed.current.delete(key);
    patch(key, { name: source.name, phase: "waiting", error: undefined });
    pending.current.push({ key, file: source });
    onError(null);
    void drain();
  }
  function clear(keys: Set<string>) {
    for (const key of keys) failed.current.delete(key);
    setEntries(items => items.filter(item => !keys.has(item.key)));
  }
  function forgetPaper(paperId: string) {
    setEntries(items => items.filter(entry => entry.paperId !== paperId));
  }
  return { entries, enqueue, unsaved, retry, canRetry: (key: string) => failed.current.has(key), clear, forgetPaper };
}

export type ImportQueue = ReturnType<typeof useImportQueue>;

// Hold one slot per document until the whole upload/poll operation finishes.
// Existing main-process tasks can resume polling without a fresh upload.
export function useParseQueue(
  run: (paper: PaperRecord) => Promise<void>,
  resolve: (id: string) => PaperRecord | undefined,
) {
  const active = useRef(new Set<string>());
  const waiting = useRef(new Set<string>());
  const alive = useRef(true);
  const current = useRef({ run, resolve });
  current.current = { run, resolve };
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; waiting.current.clear(); };
  }, []);
  function drain() {
    while (alive.current && active.current.size < 3 && waiting.current.size) {
      const id = waiting.current.values().next().value!;
      waiting.current.delete(id);
      const paper = current.current.resolve(id);
      if (!paper) continue;
      active.current.add(id);
      void current.current.run(paper).finally(() => {
        active.current.delete(id);
        drain();
      });
    }
  }
  return (paper: PaperRecord) => {
    if (!active.current.has(paper.id)) waiting.current.add(paper.id);
    drain();
  };
}
