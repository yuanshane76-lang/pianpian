import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import App from "../../src/app/App";
import { DEFAULT_SERVICE_SETTINGS, toPublicServiceSettings } from "../../src/domain/serviceSettings";
import { loadPapers } from "../../src/services/library";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

// Synthetic bytes. Keep the real app, import service, storage and IPC scheduling.
// Only PDF.js page metadata and the desktop service responses are substituted.
vi.mock("../../src/services/document", () => ({
  openPdf: async () => ({
    numPages: 2, getMetadata: async () => ({ info: { Producer: "PowerPoint" } }),
    getPage: async () => ({ getViewport: () => ({ width: 800, height: 600 }) }),
    destroy: async () => undefined,
  }),
}));
let root: Root | undefined;
let panel: HTMLDivElement;
const files = (names: string[]) => names.map((name) => {
  const file = new File([], name);
  const data = new TextEncoder().encode(name === "bad.pdf" ? "%PDF-1.4"
    : name.endsWith(".pdf") ? "%PDF-1.4 " + (name === "copy.pdf" ? "0.pdf" : name) + " %%EOF"
      : (name.endsWith(".pptx") ? "PK\u0003\u0004" : "\u00d0\u00cf") + name);
  Object.defineProperty(file, "arrayBuffer", { value: async () => data.buffer });
  return file;
});
const original = new Map<string, string>();
const starts: string[] = [];
const done = new Map<string, object>();
const blocks = [
  { id: "one", pageNumber: 1, kind: "paragraph", order: 0, text: "Evidence", bbox: [.1,.1,.7,.2] },
  { id: "two", pageNumber: 1, kind: "paragraph", order: 1, text: "Unknown position" },
];
async function mount(configured = true, opts: { desktop?: boolean; partial?: boolean; beforeSave?: () => Promise<void>; fail?: string; gate?: () => Promise<void> } = {}) {
  const settings = toPublicServiceSettings({ ...DEFAULT_SERVICE_SETTINGS,
    mineru: { ...DEFAULT_SERVICE_SETTINGS.mineru, apiKey: configured ? "offline-test" : "" } });
  window.zhiyan = { isDesktop: opts.desktop, stream: vi.fn() as never, invoke: vi.fn(async (channel, arg) => {
    if (channel === "zhiyan:settings:get") return settings;
    if (channel === "zhiyan:documents:states") return arg.map(({ paperId }: {paperId:string}) =>
      ({ paperId, result: done.get(paperId), task: done.has(paperId) ? { state: "done" } : null }));
    if (channel === "zhiyan:documents:save") {
      await opts.beforeSave?.();
      const bytes = String(arg.data);
      const duplicate = original.has(bytes);
      if (!duplicate) original.set(bytes, arg.name);
      return { id: original.get(bytes), duplicate };
    }
    if (channel === "zhiyan:mineru:start") {
      starts.push(arg);
      await opts.gate?.();
      if (arg === opts.fail && starts.filter((x) => x === arg).length === 1) throw Error("暂时不可用");
      return { batchId: "job" + arg };
    }
    if (channel === "zhiyan:mineru:status") {
      const result = { blocks: opts.partial ? blocks : [blocks[0]] };
      done.set(arg, result);
      return { state:"done", result };
    }
  }) as never };
  panel = document.createElement("div");
  document.body.append(panel);
  root = createRoot(panel);
  await act(async () => root!.render(<App />));
}
async function close() {
  await act(async () => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
}
afterEach(async () => {
  await close();
  window.localStorage.clear(); delete window.zhiyan;
  done.clear(); original.clear(); starts.length = 0;
});
async function add(names: string[], drop = false) {
  const input = panel.querySelector<HTMLInputElement>(".import-button input")!;
  const event = new Event(drop ? "drop" : "change", { bubbles: true });
  if (drop) Object.defineProperty(event, "dataTransfer", { value: { files: files(names) } });
  else Object.defineProperty(input, "files", { value: files(names), configurable: true });
  await act(async () => { input.dispatchEvent(event); });
}
const queue = () => panel.querySelector(".import-queue")!;
const ready = () => !panel.querySelector<HTMLButtonElement>('[aria-label="打开阅读"]')!.disabled;
it("拖入混合 15 份，逐项对账，重复和损坏不发起上传", async () => {
  await mount();
  await add([...Array.from({length:10}, (_,i) => i + ".pdf"),"A.pptx","B.pptx","C.ppt","copy.pdf","bad.pdf"], true);
  expect(starts).toHaveLength(13);
  expect(new Set(starts).size).toBe(13);
  expect(loadPapers().filter(p => p.parseStatus === "ready")).toHaveLength(13);
  expect(queue().querySelectorAll("li")).toHaveLength(15);
  expect(queue().textContent).toContain("就绪 13");
  expect(queue().textContent).toContain("重复 1");
  expect(queue().textContent).toContain("失败 1");
  expect(queue().textContent).toContain("与 0.pdf 重复");
  expect(queue().textContent).toContain("文件不完整");
  await close(); await mount();
  expect(queue().textContent).toContain("文件不完整");
  expect(queue().textContent).toContain("重复 1");
  expect(queue().textContent).toContain("就绪 13");
  expect(starts).toHaveLength(13);
});
it("统一空库、主入口与详情导入器，多选、忙时追加、未配置重开后才上传", async () => {
  let release!: () => void;
  const pending = new Promise<void>(resolve => release = resolve);
  await mount(false, { beforeSave: () => pending });
  const check = () => {
    const inputs = panel.querySelectorAll<HTMLInputElement>('input[type="file"]');
    expect(inputs.length).toBe(2);
    for (const input of inputs) {
      expect(input.multiple).toBe(true);
      expect(input.accept).toContain(".pptx,.ppt");
      expect(input.closest("label")!.textContent).toContain("导入文件");
    }
  };
  check();
  await add(["1.pdf","2.pptx"]); await add(["3.ppt"], true);
  await act(async () => release());
  check();
  expect(loadPapers()).toHaveLength(3);
  expect(starts).toHaveLength(0);
  expect(queue().textContent).toContain("等待配置");
  await close(); await mount();
  expect(starts).toHaveLength(3);
  expect(queue().textContent).toContain("就绪 3");
});
it("部分坐标 PPTX 首次即开放阅读，重启一致，未定位内容可见且不伪造坐标", async () => {
  await mount(true, { partial:true });
  await add(["sample.pptx"]);
  expect(ready()).toBe(true);
  await close(); await mount();
  expect(ready()).toBe(true);
  await act(async () => panel.querySelector<HTMLButtonElement>('[aria-label="打开阅读"]')!.click());
  expect(panel.querySelector(".deck-loose")?.textContent).toContain("未定位");
  expect(panel.querySelector(".deck-loose")?.textContent).toContain("Unknown position");
  expect(panel.querySelector(".deck-canvas")?.textContent).not.toContain("Unknown position");
  expect(starts).toHaveLength(1);
});
it("幻灯片模式 PDF 缺坐标首次、重开均不解锁，补齐后可读", async () => {
  await mount(true, { partial:true });
  await add(["deck.pdf"]);
  expect(loadPapers()[0].readingMode).toBe("deck");
  expect(ready()).toBe(false);
  await close(); await mount();
  expect(ready()).toBe(false);
  await close(); done.set("deck.pdf", {blocks: [blocks[0]]}); await mount();
  expect(ready()).toBe(true);
});
it("上传限并发，重试仅针对失败项", async () => {
  let release!: () => void;
  const pending = new Promise<void>(resolve => release = resolve);
  await mount(true, {fail:"2.ppt", gate: () => pending});
  await add(["1.pdf","2.ppt","3.pptx","4.pdf","5.pdf"]);
  expect(starts.length).toBe(3);
  await act(async () => release());
  expect(starts).toHaveLength(5);
  expect(queue().textContent).toContain("暂时不可用");
  await close(); await mount();
  expect(starts).toHaveLength(5);
  expect(queue().textContent).toContain("暂时不可用");
  await act(async () => [...queue().querySelectorAll("button")].find(b => b.textContent === "仅重试失败")!.click());
  expect(starts).toHaveLength(6);
  expect(starts.at(-1)).toBe("2.ppt");
  expect(queue().textContent).toContain("就绪 5");
});

it("本地保存中断不伪报成功，重选文件恢复同一项", async () => {
  let release!: () => void;
  const pending = new Promise<void>(resolve => release = resolve);
  await mount(true, { beforeSave: () => pending });
  await add(["original.pdf"]);
  await close(); await mount();
  await act(async () => release());
  expect(queue().textContent).toContain("上次本地保存中断");
  expect(starts).toHaveLength(0);
  const reselect = queue().querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(reselect, "files", { value: files(["original.pdf"]) });
  await act(async () => { reselect.dispatchEvent(new Event("change", { bubbles: true })); });
  expect(starts).toEqual(["original.pdf"]);
  expect(queue().querySelectorAll("li")).toHaveLength(1);
  expect(queue().textContent).toContain("就绪 1");
});

it("桌面空档案允许先整理本地文献，未配置零上传，可从记录再开配置", async () => {
  await mount(false, { desktop: true });
  const button = [...panel.querySelectorAll("button")].find(b => b.textContent === "先整理本地文献");
  expect(button).toBeDefined();
  await act(async () => button!.click());
  expect(panel.querySelector(".settings-overlay")).toBeNull();
  expect(panel.querySelector(".workspace-shell")!.hasAttribute("inert")).toBe(false);
  await add(["offline.pptx"]);
  expect(queue().textContent).toContain("等待配置");
  expect(starts).toEqual([]);
  await act(async () => [...queue().querySelectorAll("button")].find(b => b.textContent === "去配置")!.click());
  expect(panel.querySelector(".settings-overlay")).not.toBeNull();
  expect(starts).toEqual([]);
});
