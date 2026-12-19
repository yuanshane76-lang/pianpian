import { hasPageBounds } from "./pdfLayout";
import { getDocumentSourceSignature } from "./documentBlocks";
import type { PaperRecord } from "./library";

export interface EvidenceRef {
  paperId: string;
  revision: string;
  blockId: string;
  title: string;
  authors: string[];
  year: number | null;
  doi?: string;
  page?: number;
  quote: string;
  status: "located" | "stale" | "missing" | "metadata" | "unverified" | "abstract" | "unplaced";
  /** Only an explicit human check can set this flag. */
  verified?: boolean;
}

export const normalizeQuote = (text: string) => text.replace(/\s+/g, " ").trim();

// Parsed blocks are immutable snapshots. Re-parsing always supplies a new array.
const signatures = new WeakMap<NonNullable<PaperRecord["blockData"]>, string>();
export function versionOf(paper: PaperRecord) {
  if (paper.blockData?.length) {
    let version = signatures.get(paper.blockData);
    if (!version) {
      version = getDocumentSourceSignature(paper.blockData);
      signatures.set(paper.blockData, version);
    }
    return version;
  }
  return getDocumentSourceSignature([{ id: "abstract", pageNumber: 0, kind: "paragraph", text: paper.abstract || "" }]);
}

export function evidenceFrom(paper: PaperRecord, blockId: string, quote: string, revision = versionOf(paper)): EvidenceRef {
  const block = paper.blockData?.find(block => block.id === blockId);
  const base: EvidenceRef = {
    paperId: paper.id, revision, blockId, title: paper.title, authors: paper.authors,
    year: paper.year, doi: paper.doi, quote: normalizeQuote(quote), page: block?.pageNumber,
    status: "unverified",
  };
  if (!base.quote || revision !== versionOf(paper)) return base;
  if (block && normalizeQuote(block.text).includes(base.quote)) {
    if ((paper.sourceFormat==="pptx" || paper.sourceFormat==="ppt") && !hasPageBounds(block)) {
      return {...base,page:undefined,status:"unplaced"};
    }
    return { ...base, status: "located" };
  }
  if (!paper.blockData?.length && blockId === "@abstract" && normalizeQuote(paper.abstract ?? "").includes(base.quote)) {
    return { ...base, status: "abstract", page: undefined };
  }
  return base;
}

export function resolveEvidence(ref: EvidenceRef, papers: PaperRecord[]): EvidenceRef {
  const paper = papers.find(item => item.id === ref.paperId);
  if (ref.status === "unverified") return { ...ref, verified: false };
  if (!paper || ref.status === "missing") return { ...ref, status: "missing", verified: false };
  if (ref.status === "metadata") return { ...ref, page: undefined, quote: "", verified: false };
  const fresh = evidenceFrom(paper, ref.blockId, ref.quote);
  if (ref.status === "stale" || ref.revision !== fresh.revision || fresh.status !== ref.status || fresh.page !== ref.page) {
    return { ...ref, status: "stale", verified: false };
  }
  return { ...fresh, verified: fresh.status==="located" && ref.verified };
}
