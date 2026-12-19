// @vitest-environment node
import { createRequire } from "node:module";
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { inflateRawSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DOMParser } from "@xmldom/xmldom";

const require = createRequire(import.meta.url);
const { exportNotebook } = require("../../electron/notebook-export.cjs");
let dir: string;

beforeEach(async () => { dir = await mkdtemp(path.join(tmpdir(), "pp-notebook-")); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

const source = {
  title: "Close & News", authors: ["Chen", "Miller"], year: 2024, doi: "10.1234/news",
  page: 3, quote: "Return is positive, p < 0.05.", status: "located", verified: true,
};
const input = (format: string) => ({
  title: "新闻情感的预测期限", format,
  entries: [
    { kind: "source", text: "样本外系数 β > 0。[引用:p1::b1]", refs: [source, { ...source }] },
    { kind: "inference", text: "| 样本 | 期限 |\n| --- | --- |\n| A | 次日 |\n| B | 次月 |",
      refs: [source, { ...source, quote: "Monthly returns were negative.", title: "Monthly News", status: "stale" }] },
    { kind: "personal", text: "我的判断：先对齐 Δt，再看 R²。", refs: [] },
  ],
});

function dialogs(filePath: string, overwrite = false) {
  return {
    showSaveDialog: vi.fn(async () => ({ filePath, canceled: !filePath })),
    showMessageBox: vi.fn(async () => ({ response: overwrite ? 1 : 0 })),
  };
}

// Read parts back from the bytes on disk, independently of the writer.
function readWord(data: Buffer) {
  const files = new Map<string, string>();
  for (let offset = 0; data.readUInt32LE(offset) === 0x04034b50;) {
    const bytes = data.readUInt32LE(offset + 18);
    const nameSize = data.readUInt16LE(offset + 26);
    const name = data.toString("utf8", offset + 30, offset + 30 + nameSize);
    const start = offset + 30 + nameSize + data.readUInt16LE(offset + 28);
    const packed = data.subarray(start, start + bytes);
    const content = (data.readUInt16LE(offset + 8) === 8 ? inflateRawSync(packed) : packed).toString("utf8");
    new DOMParser({ onError: (_, message) => { throw Error(message); } }).parseFromString(content, "application/xml");
    files.set(name, content);
    offset = start + bytes;
  }
  return files;
}

describe("notebook export through the desktop save boundary", () => {
  it("exports readable footnotes in Markdown and reuses references without private block markers", async () => {
    const file = path.join(dir, "note.md");
    const dialog = dialogs(file);
    expect(await exportNotebook(dialog, input("markdown"))).toEqual({ saved: true, filePath: file });
    const text = await readFile(file, "utf8");
    expect(text.match(/\[\^1\]/g)).toHaveLength(3); // one marker in each entry, one definition
    expect(text.match(/\[\^\d+\]:/g)).toHaveLength(2);
    for (const line of ["β > 0", "Close & News", "Miller", "2024", "第 3 页", "10.1234/news",
      "p < 0.05", "待核对", "| B | 次月 |", "R²"]) expect(text).toContain(line);
    expect(text).not.toContain("p1::b1");
  });

  it("writes structured, editable Word content with a native table, footnotes and repeated note cross-reference", async () => {
    const file = path.join(dir, "note.docx");
    await exportNotebook(dialogs(file), input("docx"));
    const files = readWord(await readFile(file));
    const body = files.get("word/document.xml")!;
    const notes = files.get("word/footnotes.xml")!;
    expect(files.get("word/_rels/document.xml.rels")).toContain('Target="footnotes.xml"');
    expect(body).toContain("新闻情感的预测期限");
    expect(body).toContain("<w:tbl>");
    expect(body).toContain("<w:tblHeader");
    expect(body).toContain("Δt");
    expect(body).toContain("β &gt; 0");
    expect(body).toContain("次月");
    expect(body).not.toContain("p1::b1");
    expect(body.match(/<w:footnoteReference /g)).toHaveLength(2);
    expect(body).toContain("NOTEREF");
    expect(notes).toContain("p &lt; 0.05");
    expect(notes).toContain("Close &amp; News");
    expect(notes).toContain("待核对");
    expect(files.get("word/_rels/footnotes.xml.rels")).toContain("https://doi.org/10.1234/news");
  });

  it("keeps Obsidian source links readable after relocating the entire folder", async () => {
    const original = path.join(dir, "original");
    const relocated = path.join(dir, "relocated");
    await mkdir(original);
    await exportNotebook(dialogs(path.join(original, "笔记 #1.md")), input("obsidian"));
    await rename(original, relocated);
    const text = await readFile(path.join(relocated, "笔记 #1.md"), "utf8");
    const links = [...text.matchAll(/\]\(([^)]+\.md)\)/g)];
    expect(links.length).toBe(2);
    for (const [, relative] of links) {
      expect(relative).not.toMatch(/^(?:\.{2}|[\/\\]|[A-Z]:)/i);
      const page = await readFile(path.join(relocated, decodeURIComponent(relative)), "utf8");
      expect(page).toContain("10.1234/news");
      expect(page).not.toContain(dir);
    }
    expect(text).toContain("第 3 页");
  });

  it("cancels cleanly, ignores input path and needs confirmation to replace a file", async () => {
    expect(await exportNotebook(dialogs(""), { ...input("obsidian"), filePath: path.join(dir, "ignored.md") }))
      .toEqual({ saved: false });
    expect(await readdir(dir)).toEqual([]);
    const file = path.join(dir, "old.md");
    await writeFile(file, "unchanged");
    const dialog = dialogs(file);
    expect(await exportNotebook(dialog, input("obsidian"))).toEqual({ saved: false });
    expect(dialog.showMessageBox).toHaveBeenCalledOnce();
    expect(await readdir(dir)).toEqual(["old.md"]);
    expect(await readFile(file, "utf8")).toBe("unchanged");
    await exportNotebook(dialogs(file, true), input("markdown"));
    expect(await readFile(file, "utf8")).toContain("Δt");
  });

  it("rejects malformed inputs before opening dialogs, and never writes the wrong file type", async () => {
    const dialog = dialogs(path.join(dir, "wrong.exe"));
    for (const bad of [undefined, input("html"), { ...input("docx"), entries: [] },
      { ...input("markdown"), entries: [{ kind: "source", text: "Example", refs: [{ ...source, status: "guess" }] }] }]) {
      await expect(exportNotebook(dialog, bad)).rejects.toThrow();
    }
    expect(dialog.showSaveDialog).not.toHaveBeenCalled();
    await expect(exportNotebook(dialog, input("markdown"))).rejects.toThrow();
    expect(await readdir(dir)).toEqual([]);
  });

  it("does not overwrite concurrent edits during confirmation or leave source cards after failure", async () => {
    const file = path.join(dir, "changed.md");
    await writeFile(file, "old");
    const dialog = dialogs(file);
    dialog.showMessageBox.mockImplementationOnce(async () => {
      await writeFile(file, "different content");
      return { response: 1 };
    });
    await expect(exportNotebook(dialog, input("obsidian"))).rejects.toThrow("导出失败");
    expect(await readFile(file, "utf8")).toBe("different content");
    expect(await readdir(dir)).toEqual(["changed.md"]);
  });

  it("preserves public URL and DOI, withholds metadata-only quotes and page positions", async () => {
    const file = path.join(dir, "meta.md");
    const book = input("markdown");
    book.entries = [{ kind: "source", text: "See https://example.org/study", refs: [{
      ...source, doi: "https://doi.org/10.1234/news", status: "metadata",
    }] }];
    await exportNotebook(dialogs(file), book);
    const result = await readFile(file, "utf8");
    expect(result).toContain("https://example.org/study");
    expect(result).toContain("https://doi.org/10.1234/news");
    expect(result).not.toMatch(/第 3 页|Return is positive|已核对/);
  });

  it("does not promote stale references or leak application-only fields and local paths", async () => {
    const file = path.join(dir, "test.md");
    const book = input("markdown");
    book.entries = [{ kind: "inference", text: "按原说法 [引用:ghost::b9] [打开](file:///D:/papers/private.pdf)",
      refs: ["unverified", "missing", "stale", "metadata", "abstract"].map(status => ({
        ...source, status, title: "Example " + status, quote: "Check C:\\Users\\Test\\local.pdf", apiKey: "private-value",
      })) }];
    await exportNotebook(dialogs(file), book);
    const result = await readFile(file, "utf8");
    expect(result).not.toMatch(/private-value|ghost::b9|private\.pdf|C:\\|已核对/);
    expect(result).toContain("仅摘要");
    expect(result).toContain("待核对");
  });
});

it("does not export page or verification claims for unplaced slide text", async () => {
  const file=path.join(dir,"slide.md");
  await exportNotebook(dialogs(file),{title:"课件",format:"markdown",
    entries:[{kind:"source",text:"原文摘录",refs:[{...source,status:"unplaced"}]}]});
  const text=await readFile(file,"utf8");
  expect(text).toContain("未定位");
  expect(text).not.toMatch(/第 3 页|已核对原文/);
});
