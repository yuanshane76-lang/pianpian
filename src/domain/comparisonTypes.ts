import type { EvidenceRef } from "./evidence";

export const dimensions = ["研究问题", "研究对象", "样本与时间", "数据来源", "方法", "预测目标与期限", "信息可用时间", "指标", "检验条件", "样本外验证", "结论", "局限", "方法来源"] as const;

export interface EvidenceFact {
  dimension: string;
  statement: string;
  /** Compact value stated in the source, for comparing like with like. */
  value: string;
  ref: EvidenceRef;
  direction?: "positive" | "negative" | "neutral" | "uncertain";
  lineage?: { relation: "cites" | "reuses" | "extends"; title: string };
}

export interface EvidenceColumn {
  paperId: string;
  revision: string;
  status: "ready" | "abstract" | "metadata" | "unavailable" | "failed" | "partial";
  facts: EvidenceFact[];
  missing: string[];
  /** Number of input segments checked, including valid empty results. */
  covered: number;
  /** Candidate citations discarded independently of reading coverage. */
  rejected?: number;
  total: number;
  error?: string;
}
