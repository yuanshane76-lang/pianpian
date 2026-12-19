import { ImportButton } from "./ImportReceipt";
import type { ImportHandler } from "../../app/useImportQueue";
import { FileText, Heart, Search, X } from "lucide-react";
import type { PaperRecord } from "../../domain/library";
import { canOpenPaper, type PaperPipelineState } from "../../domain/pipeline";
import { PaperPreparation } from "./PaperPreparation";

interface PaperListProps {
  papers: PaperRecord[];
  selectedId: string | null;
  query: string;
  errorMessage: string | null;
  /** 关闭导入/操作失败提示；不传则提示条不可手动关闭。 */
  onDismissError?: () => void;
  onQueryChange: (query: string) => void;
  onImport: ImportHandler;
  receipt?: React.ReactNode;
  onSelect: (paperId: string) => void;
  onToggleFavorite: (paperId: string) => void;
  onStartMineru: (paperId: string) => void;
  pipelineStates: Record<string, PaperPipelineState>;
  mineruConfigured: boolean;
  importing: boolean;
}

export function PaperList({
  papers,
  selectedId,
  query,
  errorMessage,
  onDismissError,
  onQueryChange,
  onImport,
  onSelect,
  onToggleFavorite,
  onStartMineru,
  pipelineStates,
  mineruConfigured,
  receipt,
}: PaperListProps) {
  return (
    <section className="paper-list-panel" onDragOver={(event) => event.preventDefault()} onDrop={(event) => {
      event.preventDefault();
      void onImport(Array.from(event.dataTransfer.files));
    }}>
      <div className="panel-heading">
        <div>
          <span className="eyebrow">文献库</span>
          <h1>文献库</h1>
        </div>
        <div className="paper-list-actions">
          <span className="result-count">{papers.length} 篇</span>
          <ImportButton onImport={onImport} primary />
        </div>
      </div>

      <label className="search-field">
        <Search size={16} aria-hidden="true" />
        <span className="sr-only">搜索文献</span>
        <input
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          placeholder="搜索标题、作者或分组"
          type="search"
        />
      </label>

      <p className="library-import-hint">{mineruConfigured ? "导入后自动上传到 MinerU 解析，会使用账号额度。" : "原件先保存在本机。配置 MinerU 后自动上传解析，会使用账号额度。"}</p>

      {receipt}
      {errorMessage ? (
        <div className="import-error" role="alert">
          <span className="import-error-text">{errorMessage}</span>
          {onDismissError ? (
            <button className="icon-button" type="button" aria-label="关闭导入失败提示" title="关闭" onClick={onDismissError}><X size={14} /></button>
          ) : null}
        </div>
      ) : null}

      <div className="paper-list" aria-label="论文列表">
        {papers.length === 0 ? (
          <div className="empty-list">
            <FileText size={24} />
            <p>暂时没有文献</p>
            <span>调整搜索条件，或导入 PDF、PPTX、PPT 开始阅读。</span>
          </div>
        ) : (
          papers.map((paper) => {
              const ready = canOpenPaper(paper, pipelineStates[paper.id]);
              return (
            <article
              className={`paper-row ${selectedId === paper.id ? "is-selected" : ""}`}
              key={paper.id}
              onClick={() => onSelect(paper.id)}
              onKeyDown={(event) => {
                if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) {
                  event.preventDefault();
                  onSelect(paper.id);
                }
              }}
              role="button"
              tabIndex={0}
            >
              <div className="paper-icon" aria-hidden="true">
                <FileText size={18} />
              </div>
              <div className="paper-row-copy">
                <h2>{paper.title}</h2>
                <p>{paper.authors.length ? paper.authors.join(", ") : "作者待补充"}</p>
                <div className="paper-meta">
                  <span>{paper.year ?? "未标注年份"}</span>
                  <span>{paper.recordType === "reference" ? "文献条目 · 全文待导入" : `${paper.blocks} 个阅读块`}</span>
                </div>
                {!ready && paper.recordType !== "reference" ? (
                  <PaperPreparation compact paper={paper} pipeline={pipelineStates[paper.id]}
                    configured={mineruConfigured} onStart={() => onStartMineru(paper.id)} />
                ) : null}
              </div>
              <button
                className={`icon-button favorite-button ${paper.favorite ? "is-favorite" : ""}`}
                aria-label={paper.favorite ? "取消收藏" : "收藏文献"}
                onClick={(event) => {
                  event.stopPropagation();
                  onToggleFavorite(paper.id);
                }}
                title={paper.favorite ? "取消收藏" : "收藏文献"}
                type="button"
              >
                <Heart size={16} fill={paper.favorite ? "currentColor" : "none"} />
              </button>
            </article>
              );
          })
        )}
      </div>
    </section>
  );
}
