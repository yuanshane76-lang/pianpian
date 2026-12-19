import type { RelationReview } from "../domain/relations";

const storageKey = "zhiyan-workbench.relation-reviews.v1";

function validReview(input: unknown): input is RelationReview {
  if (!input || typeof input !== "object") return false;
  const item = input as Partial<RelationReview>;
  return typeof item.revision === "string" && typeof item.comment === "string" &&
    (item.action === "accept" || item.action === "reject" ||
      (item.action === "correct" && item.comment.trim().length > 0));
}

export function loadRelationReviews(): { reviews: Record<string, RelationReview>; error?: string } {
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (raw === null) return { reviews: {} };
    const data: unknown = JSON.parse(raw);
    if (!data || typeof data !== "object" || Array.isArray(data) || !Object.values(data).every(validReview)) {
      throw new Error("无效记录");
    }
    return { reviews: data as Record<string, RelationReview> };
  } catch {
    return { reviews: {}, error: "无法读取本地核对记录，已暂停写入。请检查本地存储后重新打开。" };
  }
}

/** Keep the user's decision and the version of its evidence, never the source text. */
export function saveRelationReview(key: string, review: RelationReview | null) {
  const { reviews, error } = loadRelationReviews();
  if (error) return { reviews, error };
  if (review) reviews[key] = review;
  else delete reviews[key];
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(reviews));
    return { reviews };
  } catch {
    return { reviews, error: "保存失败。请保留修改的文字，检查本地存储空间后再试。" };
  }
}
