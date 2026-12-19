import { useEffect, useState } from "react";
import { Check, FileText, X } from "lucide-react";
import "./knowledgeBatch.css";

export interface ExtractItem { id: string; title: string; cached: boolean; error?: string }
export interface BatchLog { time: string; requested: string[]; successful: string[]; failed: string[]; stopped: boolean }
const key = "zhiyan-workbench.extractions.v1";
export function readBatches(): BatchLog[] {
  try {
    const rows = JSON.parse(localStorage.getItem(key) || "[]");
    return Array.isArray(rows) ? rows.filter(row => row && ["requested", "successful", "failed"].every(k =>
      Array.isArray(row[k]) && row[k].every((id: unknown) => typeof id === "string"))).slice(0, 12) : [];
  } catch { return []; }
}
export function saveBatch(row: BatchLog) {
  try { localStorage.setItem(key, JSON.stringify([row, ...readBatches()].slice(0, 12))); return true; }
  catch { return false; }
}
interface Props {
  retry: boolean; model: string; items: ExtractItem[]; available: boolean;
  onClose(): void; onSettings(): void; onRun(ids: string[]): void;
}
export function KnowledgeBatch({ retry, model, items, available, onClose, onSettings, onRun }: Props) {
  const fresh = items.filter(item => !item.cached);
  const [selected, select] = useState(() => new Set(fresh.map(item => item.id)));
  const chosen = fresh.filter(item => selected.has(item.id));
  const logs = readBatches();
  useEffect(() => {
    const close = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [onClose]);
  return <div className="pp-shade"><section role="dialog" aria-modal="true" aria-label="核对知识提取范围" className="pp-batch">
    <header><strong>{retry ? "仅重试失败的论文" : "选择要提取的论文"}</strong>
      <button className="icon-button" type="button" aria-label="关闭" onClick={onClose}><X size={17}/></button></header>
    <p>{items.length - fresh.length} 篇已缓存，{fresh.length} 篇待提取。已缓存的内容无需重复发送。</p>
    <div><label><input type="checkbox" checked={!!fresh.length && chosen.length === fresh.length} disabled={!fresh.length}
      onChange={e => select(new Set(e.target.checked ? fresh.map(item => item.id) : []))}/> 全选待提取论文</label></div>
    <div className="pp-batch-list">{items.map(item => <label key={item.id}>
      <input type="checkbox" disabled={item.cached} checked={!item.cached && selected.has(item.id)}
        onChange={e => { const next = new Set(selected); if(e.target.checked) next.add(item.id); else next.delete(item.id); select(next); }}/>
      <FileText size={15}/><span>{item.title}{item.error && <small>{item.error}</small>}</span>
      {item.cached && <Check size={15}/>}</label>)}
      {!items.length && <p>暂无可处理的正文，请先在文献库完成解析。</p>}</div>
    <p>{chosen.length} 篇 · 预计 {chosen.length} 次模型请求。将向 {model} 发送所选论文的标题和正文片段，可能产生费用。停止或离开会中止后续发送，已发出的请求仍可能计费。已完成的结果会保留。</p>
    {!!logs.length && <details><summary>最近批次</summary>{logs.map((row, i) => <p key={i}>
      {new Date(row.time).toLocaleString("zh-CN")} · 已请求 {row.requested.length} · 完成 {row.successful.length} · 失败 {row.failed.length}{row.stopped ? " · 已停止" : ""}
    </p>)}</details>}
    <footer><button type="button" onClick={onClose} className="text-button">取消</button>
      {available ? <button type="button" className="primary-button" disabled={!chosen.length} onClick={() => onRun(chosen.map(item=>item.id))}>确认提取</button>
      : <button type="button" onClick={onSettings} className="secondary-button">配置模型服务</button>}</footer>
  </section></div>;
}
