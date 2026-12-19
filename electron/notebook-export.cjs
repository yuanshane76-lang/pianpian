const fs = require("node:fs/promises");
const { randomUUID } = require("node:crypto");
const path = require("node:path");
const { renderWord } = require("./notebook-word.cjs");

const FORMATS = {
  markdown: { extension: "md", name: "Markdown 文档" },
  docx: { extension: "docx", name: "Word 文档" },
  obsidian: { extension: "md", name: "Obsidian 笔记与来源文件夹" },
};
const KINDS = { source: "作者原文", inference: "篇篇推断", personal: "我的备注" };
const STATUS = {
  unplaced: "幻灯片缺少坐标，未定位",
  located: "已定位原文，待核对",
  stale: "原文版本已变化，待核对",
  missing: "来源已移除，待核对",
  unverified: "出处待核对",
  metadata: "仅书目信息，无正文证据",
  abstract: "仅摘要，待核对",
};

// Only public bibliographic fields enter the export. Free text may contain
// pasted private links or unresolved chat citations and is handled separately.
function clean(value) {
  return value.replace(/\r\n?/g, "\n")
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g, "")
    .replace(/\[引用[:：][^\]\r\n]*\]|【引用[:：][^】\r\n]*】/gu, "〔引用待核对〕")
    .replace(/(?:file|local|zhiyan):\/\/[^\n)>\]，。]+|(?<![a-z0-9])(?:[a-z]:[\\/]|\\\\[\w-]+\\)[^\n)>\]，。]+/gi, "〔本地路径已省略〕")
    .replace(/(^|[\s(="'<])\/(?:Users|home|private|mnt|var|opt|tmp|Volumes|root)\/[^\s)>\]，。]+/gm, "$1〔本地路径已省略〕")
    .replace(/\b(?:sk-[\w-]{12,}|ghp_\w{20,}|github_pat_\w{20,})\b|(?:api[_ -]?key|access[_ -]?token|authorization)\s*[:=]\s*(?:bearer\s+)?[^\s，。]+/gi, "〔凭据已省略〕")
    .trim();
}

function label(value, max) {
  if (typeof value !== "string" || value.length > max) throw new Error("笔记字段无效或过长，请检查后再导出。");
  return clean(value).replace(/\s+/g, " ");
}

function reference(item) {
  if (!item || typeof item.status !== "string" || !Object.hasOwn(STATUS, item.status) ||
      (item.authors != null && (!Array.isArray(item.authors) || item.authors.length > 500))) {
    throw new Error("笔记中的来源信息无效，请重新核对。");
  }
  const authors = (item.authors ?? []).map((name) => label(name, 500)).filter(Boolean);
  const title = label(item.title || "题名未提供", 2000);
  const year = Number.isInteger(item.year) && item.year > 0 ? String(item.year) : "";
  const page = !["metadata", "abstract", "unplaced"].includes(item.status) && Number.isInteger(item.page) && item.page > 0
    ? `第 ${item.page} 页` : "";
  const doi = label(item.doi ?? "", 1024).replace(/^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)/i, "");
  const citation = [authors.join("、"), year, `《${title}》`, page].filter(Boolean).join("，");
  const quote = item.status === "metadata" ? "" : label(item.quote ?? "", 100000);
  const excerpt = quote.length > 500 ? quote.slice(0, 500).replace(/[\uD800-\uDBFF]$/, "") + "…" : quote;
  const status = item.status === "located" && !quote ? STATUS.unverified
    : item.status === "located" && item.verified === true ? "已核对原文" : STATUS[item.status];
  return { title, citation, status, excerpt, doi: /^10\.\d{4,9}\/[^\s<>]+$/i.test(doi) ? doi : "" };
}

function prepare(input) {
  if (!input || typeof input.format !== "string" || !Object.hasOwn(FORMATS, input.format) || !Array.isArray(input.entries) ||
      !input.entries.length || input.entries.length > 1000) throw new Error("请选择笔记内容及导出格式。");
  const title = label(input.title, 500);
  if (!title) throw new Error("请填写笔记标题。");
  const refs = [];
  const seen = new Map();
  let size = 0;
  const entries = input.entries.map((entry) => {
    if (!entry || typeof entry.kind !== "string" || !Object.hasOwn(KINDS, entry.kind) || typeof entry.text !== "string" ||
        !entry.text.trim() || !Array.isArray(entry.refs) || entry.refs.length > 200) {
      throw new Error("存在空白或无效的笔记段落，请检查后再导出。");
    }
    size += entry.text.length;
    const numbers = new Set();
    for (const ref of entry.refs) {
      const note = reference(ref);
      const key = JSON.stringify(note);
      size += key.length;
      if (!seen.has(key)) seen.set(key, refs.push(note));
      numbers.add(seen.get(key));
    }
    if (size > 2_000_000) throw new Error("笔记内容过长，请拆分后导出。");
    const missing = entry.kind !== "personal" && !numbers.size;
    const text = clean(entry.text);
    if (!text) throw new Error("存在空白笔记段落，请检查后再导出。");
    return { label: KINDS[entry.kind] + (missing ? "（出处待核对）" : ""), text, numbers: [...numbers] };
  });
  return { title, entries, refs };
}

function escapeInline(value) {
  return value.replace(/([\\*_\[\]`])/g, "\\$1");
}

function markdown(book, folder) {
  const body = [`# ${escapeInline(book.title)}`];
  for (const entry of book.entries) {
    const markers = entry.numbers.map((n) => `[^${n}]`).join("");
    body.push(`## ${entry.label}${markers}`, entry.text);
  }
  const cards = [];
  for (const [index, ref] of book.refs.entries()) {
    const number = index + 1;
    const details = [
      escapeInline(ref.citation), ref.excerpt && `“${escapeInline(ref.excerpt)}”`,
      ref.doi && `DOI <https://doi.org/${ref.doi}>`, ref.status,
    ].filter(Boolean).join("　");
    const name = `source-${number}.md`;
    if (folder) cards.push({ name, text: `# ${escapeInline(ref.title)}\n\n${details}\n` });
    body.push(`[^${number}]: ${details}${folder ? `　[来源卡片](${folder}/${name})` : ""}`);
  }
  return { data: body.join("\n\n") + "\n", cards };
}

async function existing(filePath) {
  try {
    const stat = await fs.lstat(filePath);
    if (!stat.isFile()) throw new Error("请选择普通文件。");
    return stat;
  } catch (error) {
    if (error.code === "ENOENT") return undefined;
    throw error;
  }
}

async function save(filePath, book, format, previous) {
  const parent = path.dirname(filePath);
  const temp = path.join(parent, `.pianpian-${randomUUID()}.tmp`);
  let folder;
  let written = false;
  const created = [];
  try {
    if (format === "obsidian" && book.refs.length) folder = await fs.mkdtemp(path.join(parent, "Sources-"));
    const output = format === "docx" ? { data: renderWord(book), cards: [] } : markdown(book, folder && path.basename(folder));
    for (const card of output.cards) {
      const target = path.join(folder, card.name);
      created.push(target);
      await fs.writeFile(target, card.text, { flag: "wx" });
    }
    await fs.writeFile(temp, output.data, { flag: "wx" });
    if (previous) {
      const latest = await existing(filePath);
      if (!latest || ["dev", "ino", "size", "ctimeMs"].some((key) => latest[key] !== previous[key])) {
        throw new Error("文件已变更。");
      }
      await fs.rename(temp, filePath);
    } else {
      await fs.copyFile(temp, filePath, fs.constants.COPYFILE_EXCL);
    }
    written = true;
  } finally {
    await fs.unlink(temp).catch(() => {});
    if (folder && !written) {
      for (const card of created) await fs.unlink(card).catch(() => {});
      await fs.rmdir(folder).catch(() => {});
    }
  }
}

async function exportNotebook(dialog, input) {
  const book = prepare(input);
  const { extension, name } = FORMATS[input.format];
  const basename = book.title.replace(/[\\/:*?"<>|]/g, "_").slice(0, 100).trim().replace(/\.+$/, "") || "研究笔记";
  const { canceled, filePath } = await dialog.showSaveDialog({
    title: `保存${name}`,
    defaultPath: `${basename}.${extension}`,
    filters: [{ name, extensions: [extension] }],
  });
  if (canceled || !filePath) return { saved: false };
  if (path.extname(filePath).toLowerCase() !== `.${extension}`) throw new Error(`请选择 .${extension} 格式的文件名。`);
  try {
    const previous = await existing(filePath);
    if (previous) {
      const result = await dialog.showMessageBox({
        type: "warning", buttons: ["取消", "替换"], defaultId: 0, cancelId: 0,
        message: `“${path.basename(filePath)}”已存在，确定替换吗？`,
        detail: "原文件的内容将被替换。保留两个版本可以选择其他文件名。",
      });
      if (result.response !== 1) return { saved: false };
    }
    await save(filePath, book, input.format, previous);
    return { saved: true, filePath };
  } catch {
    throw new Error("导出失败。请检查文件是否被占用或已变更，确认目录可写后换一个文件名重试。");
  }
}

module.exports = { exportNotebook };
