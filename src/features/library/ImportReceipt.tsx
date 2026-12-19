import { FilePlus2, FolderOpen } from "lucide-react";
import type { ImportHandler, ImportQueue } from "../../app/useImportQueue";
import type { ImportEntry } from "../../services/importJournal";
import { canOpenPaper, getLibraryPreparation, type PaperPipelineState } from "../../domain/pipeline";
import type { PaperRecord } from "../../domain/library";
import { hasPageBounds } from "../../domain/pdfLayout";
import "./importReceipt.css";

const accept = "application/pdf,.pdf,.pptx,.ppt";
export function ImportButton({ onImport, primary }: { onImport: ImportHandler; primary?: boolean }) {
  return <label className={primary ? "import-button" : "secondary-button"}>
    {primary ? <FilePlus2 size={16} /> : <FolderOpen size={17} />}
    <span>导入文件</span>
    <input type="file" hidden multiple accept={accept} onChange={event => {
      const files = Array.from(event.currentTarget.files ?? []);
      event.currentTarget.value = "";
      if (files.length) void onImport(files);
    }} />
  </label>;
}

function status(entry: ImportEntry, paper: PaperRecord | undefined, state: PaperPipelineState | undefined, configured: boolean) {
  if (entry.phase === "waiting") return { kind: "pending", label: "等待本地保存" };
  if (entry.phase === "saving") return { kind: "pending", label: "正在保存原件" };
  if (entry.phase === "failed") return { kind: "failed", label: `保存失败 · ${entry.error}` };
  if (!paper) return { kind: "failed", label: "文献记录缺失，请重新选择文件" };
  if (entry.phase === "duplicate") return { kind: "duplicate", label: `与 ${entry.duplicateOf || paper.title} 重复，未再次上传` };
  if (canOpenPaper(paper, state)) {
    const missing = paper.blockData?.filter(block => !hasPageBounds(block)).length ?? 0;
    return { kind: "ready", label: missing ? `已就绪 · ${missing} 处未定位内容列于幻灯片下方` : "已就绪" };
  }
  const prep = getLibraryPreparation(paper, state, configured);
  if (prep.failed) return { kind: "failed", label: `本地已保存 · ${state?.error || paper.parseError || prep.detail}` };
  if (!configured && !prep.active) return { kind: "settings", label: "本地已保存 · 等待配置 MinerU" };
  const message = state?.stage === "mineru-uploading" ? "正在上传到 MinerU"
    : prep.active ? prep.detail : "等待上传解析";
  return { kind: "pending", label: `本地已保存 · ${message}${prep.percent === undefined ? "" : ` ${prep.percent}%`}` };
}

type ReceiptProps = {
  queue: ImportQueue;
  papers: PaperRecord[];
  states: Record<string, PaperPipelineState>;
  configured: boolean;
  onParse: (id: string) => void;
  onSelect: (id: string) => void;
  onConfigure: () => void;
};
export function ImportReceipt({ queue, papers, states, configured, onParse, onSelect, onConfigure }: ReceiptProps) {
  if (!queue.entries.length) return null;
  const docs = new Map(papers.map(paper => [paper.id, paper]));
  const rows = queue.entries.map(entry => {
    const paper = entry.paperId ? docs.get(entry.paperId) : undefined;
    const { kind, label } = status(entry, paper, paper && states[paper.id], configured);
    const retry = kind !== "failed" ? undefined : paper
      ? configured ? () => onParse(paper.id) : undefined
      : queue.canRetry(entry.key) ? () => queue.retry(entry.key) : undefined;
    return { entry, paper, kind, label, retry };
  });
  const count = (kind: string) => rows.filter(row => row.kind === kind).length;
  const retryable = rows.filter(row => row.retry);
  const removable = rows.filter(row => row.kind !== "settings" && row.kind !== "pending");
  const pending = rows.length - removable.length;
  return <details className="import-queue" key={rows[0].entry.key}>
    <summary><strong>导入记录 · {rows.length}</strong>
      <span aria-live="polite">就绪 {count("ready")}　重复 {count("duplicate")}　失败 {count("failed")}{pending > 0 ? `　待处理 ${pending}` : ""}</span>
    </summary>
    {queue.unsaved && <p role="alert">记录保存失败，重启后可能丢失。请检查本地存储空间。</p>}
    <ol aria-label="逐份导入状态">
      {rows.map(({entry, paper, kind, label, retry}) => <li key={entry.key} data-status={kind}>
        <div><b title={entry.name}>{entry.name}</b><small>{label}</small></div>
        {kind === "settings" || (kind === "failed" && paper && !configured)
          ? <button type="button" onClick={onConfigure}>去配置</button>
          : retry ? <button type="button" onClick={retry}>重试</button>
          : paper && (kind === "ready" || kind === "duplicate") ? <button type="button" onClick={() => onSelect(paper.id)}>查看</button> : null}
        {kind === "failed" && !paper && <label>重选<input hidden type="file" accept={accept} onChange={event => {
          const file = event.currentTarget.files?.[0];
          if (file) queue.retry(entry.key, file);
          event.currentTarget.value = "";
        }} /></label>}
      </li>)}
    </ol>
    <div className="receipt-actions">
      {retryable.length > 0 && <button type="button" onClick={() => retryable.forEach(row => row.retry?.())}>仅重试失败</button>}
      {removable.length > 0 && <button type="button" title="仅清除已结束的记录，保留文献" onClick={() => queue.clear(new Set(removable.map(row => row.entry.key)))}>清除已结束记录</button>}
    </div>
  </details>;
}
