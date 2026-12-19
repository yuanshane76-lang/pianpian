import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PaperRecord } from "../../src/domain/library";
import { evidenceFrom } from "../../src/domain/evidence";
import { useNotebook, type NoteInput } from "../../src/features/notebook/Notebook";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const paper: PaperRecord = {
  id: "paper-a", title: "Study A", authors: ["Deng"], year: 2026, sourcePath: "local://synthetic",
  importedAt: "2026-10-01", groupId: "group-inbox", favorite: false, blocks: 1,
  blockData: [{ id: "b1", kind: "paragraph", pageNumber: 2, order: 0, text: "Changes in sentiment predict returns." }],
};
const second = { ...paper, id: "paper-b", title: "Study B" };
const quote = paper.blockData![0].text;
function source(item = paper): NoteInput {
  return { kind: "source", text: quote, refs: [evidenceFrom(item, "b1", quote)] };
}
const draft = (text: string): NoteInput => ({ ...source(), kind: "inference", text });

let api: ReturnType<typeof useNotebook>;
let root: Root;
let container: HTMLElement;
const onJump = vi.fn();
function Harness({ papers = [paper, second] }: { papers?: PaperRecord[] }) {
  api = useNotebook();
  return api.panel({ papers, onJump });
}
function button(label: string) {
  const result = Array.from(document.querySelectorAll("button")).find(el => (el.getAttribute("aria-label") ?? el.textContent)?.trim() === label);
  if (!result) throw Error(`Missing button ${label} in ${document.body.textContent}`);
  return result;
}
async function click(label: string) {
  await act(async () => button(label).click());
}
async function enter(text: string) {
  const area = document.querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(area, text);
    area.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function restart() {
  await act(async () => root.unmount());
  root = createRoot(container);
  await act(async () => root.render(<Harness />));
  await act(async () => api.show());
}

beforeEach(async () => {
  onJump.mockClear();
  window.localStorage.clear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(<Harness />));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.restoreAllMocks();
  container.remove();
  window.localStorage.clear();
  delete window.zhiyan;
});

describe("notebook", () => {
  it("recovers personal notes, reorders and undoes removal without calling a model", async () => {
    await act(async () => api.add([source()]));
    await click("写备注");
    await enter("明天复查样本。");
    await click("完成编辑");
    await click("上移第 2 段");
    expect(document.body.textContent!.indexOf("明天复查样本")).toBeLessThan(document.body.textContent!.indexOf(quote));
    await click("移除第 1 段");
    expect(document.body.textContent).not.toContain("明天复查样本");
    await click("撤销");
    await restart();
    expect(document.body.textContent).toContain("明天复查样本");
    await click("新建笔记");
    expect(document.body.textContent).not.toContain("明天复查样本");
    const select = document.querySelector<HTMLSelectElement>('[aria-label="切换笔记"]')!;
    await act(async () => {
      select.selectedIndex = Array.from(select.options).findIndex(option => option.textContent?.includes("研究笔记"));
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(document.body.textContent).toContain("明天复查样本");
  });

  it("shows a draft diff and only replaces pristine inferences of that draft", async () => {
    await act(async () => api.add([draft("原来的推断"), draft("旧段落")], { draftTitle: "草稿 A" }));
    expect(document.body.textContent).toContain("草稿 A");
    await click("追加到当前笔记");
    await click("编辑第 1 段");
    await enter("手工修改");
    await click("完成编辑");
    await act(async () => api.add([draft("新的判断")], { draftTitle: "草稿 A" }));
    await restart();
    expect(document.body.textContent).toContain("旧段落");
    expect(document.body.textContent).toContain("新的判断");
    await click("替换未编辑的模型段落");
    expect(document.body.textContent).toContain("手工修改");
    expect(document.body.textContent).not.toContain("旧段落");
    expect(document.body.textContent).toContain("新的判断");
    await click("撤销");
    expect(document.body.textContent).toContain("旧段落");
  });

  it("tracks actual paper identity across navigation, version changes and deletion", async () => {
    await act(async () => api.add([source(), source(second)]));
    await click("查看第 2 段的原文 1");
    expect(onJump).toHaveBeenCalledWith(expect.objectContaining({ paperId: "paper-b", blockId: "b1" }));
    expect(api.open).toBe(false);
    await act(async () => api.show());
    const changed = { ...paper, blockData: [{ ...paper.blockData![0], text: "Different text." }] };
    await act(async () => root.render(<Harness papers={[changed, second]} />));
    expect(document.body.textContent).toContain("版本已变化");
    expect(api.hasSource("paper-b")).toBe(true);
    await act(async () => { api.removeSource("paper-b", true); });
    expect(document.body.textContent).toContain("来源已移除");
    expect(button("查看第 2 段的原文 1").disabled).toBe(true);
    await restart();
    expect(document.body.textContent).toContain("来源已移除");
  });

  it("removes stored excerpts from entries, pending proposals and undo history on request", async () => {
    await act(async () => api.add([source(), { kind: "personal", text: "仍需对照", refs: [] }]));
    await act(async () => api.add([draft(quote)], { draftTitle: "新分析" }));
    await act(async () => { expect(api.removeSource("paper-a", false)).toBe(true); });
    expect(JSON.stringify(window.localStorage)).not.toContain(quote);
    expect(button("撤销").disabled).toBe(false);
    await click("撤销");
    expect(JSON.stringify(window.localStorage)).not.toContain(quote);
    expect(api.hasSource("paper-a")).toBe(false);
    await restart();
    expect(document.body.textContent).toContain("仍需对照");
    expect(document.body.textContent).not.toContain(quote);
  });

  it("previews missing evidence, skips private fields, confirms export through IPC, reports a cancelled save", async () => {
    const invoke = vi.fn(async () => ({ saved: false }));
    window.zhiyan = { invoke: invoke as never };
    const bad = source();
    bad.refs[0] = { ...bad.refs[0], status: "unverified", verified: true };
    await act(async () => api.add([source(), bad]));
    expect(invoke).not.toHaveBeenCalled();
    await click("预览导出");
    expect(document.body.textContent).toContain("待核对");
    expect(invoke).not.toHaveBeenCalled();
    const format = document.querySelector<HTMLSelectElement>('[aria-label="导出格式"]')!;
    await act(async () => { format.value = "docx"; format.dispatchEvent(new Event("change", { bubbles: true })); });
    await click("保存到本机");
    expect(invoke).toHaveBeenCalledWith("zhiyan:agent:export-notebook", expect.objectContaining({ format: "docx" }));
    expect(JSON.stringify(invoke.mock.calls)).not.toMatch(/paper-a|revision|blockId|verified":true/);
    expect(document.body.textContent).toContain("已取消");
  });

  it("persists unsaved text in memory when storage fails and shows an actionable warning", async () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw Error("quota"); });
    await act(async () => api.add([draft("我还在")]));
    expect(document.body.textContent).toContain("我还在");
    expect(document.body.textContent).toContain("未能保存");
  });

  it("restores the caret when returning from the original, and invalidates verification after editing", async () => {
    await act(async () => api.add([source()]));
    await act(async () => document.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    expect(document.body.textContent).toContain("已核对原文");
    await click("编辑第 1 段");
    await enter("修改原文概述后需重新核实。");
    expect(document.body.textContent).not.toContain("已核对原文");
    document.querySelector("textarea")!.setSelectionRange(1, 4);
    await click("查看第 1 段的原文 1");
    await act(async () => api.show());
    const area = document.querySelector("textarea")!;
    expect([area.selectionStart, area.selectionEnd]).toEqual([1, 4]);
  });

  it("sends only the active notebook after selecting each export format", async () => {
    const invoke = vi.fn(async (_channel: string, _input: any) => ({ saved: true, filePath: "out.md" }));
    window.zhiyan = { invoke: invoke as never };
    await act(async () => api.add([draft("旧内容")]));
    await click("新建笔记");
    await act(async () => api.add([draft("要保存的内容")]));
    await click("预览导出");
    const select = document.querySelector<HTMLSelectElement>('[aria-label="导出格式"]')!;
    for (const format of ["markdown", "docx", "obsidian"]) {
      await act(async () => { select.value = format; select.dispatchEvent(new Event("change", { bubbles: true })); });
      await click("保存到本机");
      expect(invoke.mock.lastCall![1]).toMatchObject({ format, entries: [{ text: "要保存的内容" }] });
    }
    expect(invoke).toHaveBeenCalledTimes(3);
    expect(JSON.stringify(invoke.mock.calls)).not.toContain("旧内容");
  });
});
