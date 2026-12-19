// Keep a small local receipt. Paper records and main-process snapshots are
// authoritative for parsing. Never store File objects or the document text here.
const KEY = "zhiyan-workbench.imports.v1";

export type ImportEntry = {
  key: string;
  name: string;
  phase: "waiting" | "saving" | "saved" | "failed" | "duplicate";
  paperId?: string;
  duplicateOf?: string;
  error?: string;
};

export function readImports(): ImportEntry[] {
  try {
    const value = JSON.parse(window.localStorage.getItem(KEY) ?? "[]") as ImportEntry[];
    if (!Array.isArray(value)) return [];
    return value.filter(row => row && typeof row.key === "string" && typeof row.name === "string"
      && ["waiting", "saving", "saved", "failed", "duplicate"].includes(row.phase)
      && (row.paperId === undefined || typeof row.paperId === "string")
      && (row.error === undefined || typeof row.error === "string")
      && (row.duplicateOf === undefined || typeof row.duplicateOf === "string"))
      .map(row => row.phase === "waiting" || row.phase === "saving"
        ? { ...row, phase: "failed", error: "上次本地保存中断，请重新选择文件" } : row);
  } catch { return []; }
}

export function writeImports(entries: ImportEntry[]): boolean {
  try {
    if (entries.length) window.localStorage.setItem(KEY, JSON.stringify(entries));
    else window.localStorage.removeItem(KEY);
    return true;
  } catch { return false; }
}
