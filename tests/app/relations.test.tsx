import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Relations } from "../../src/features/wiki/Relations";
import { fixture } from "../domain/relationFixtures";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: Root;
let container: HTMLDivElement;
type Props = ComponentProps<typeof Relations>;

function props(...ids: Parameters<typeof fixture>): Props {
  return { ...fixture(...ids), onJump: vi.fn(), onCompare: vi.fn(), onNote: vi.fn(), mode: "opinions" };
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  window.localStorage.clear();
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  window.localStorage.clear();
});

function render(input: Props) {
  act(() => root.render(<Relations {...input} />));
}

function restart(input: Props) {
  act(() => root.unmount());
  root = createRoot(container);
  render(input);
}

function button(text: string) {
  const hit = Array.from(container.querySelectorAll("button")).find((b) => b.textContent?.includes(text));
  if (!hit) throw new Error(`找不到按钮 ${text}`);
  return hit;
}

function click(text: string) {
  act(() => button(text).click());
}

describe("relation review and evidence transfer", () => {
  it("keeps paper IDs separate, opens the pair, and sends checked evidence with a distinct personal correction", () => {
    const p = props("A", "D");
    render(p);
    const links = container.querySelectorAll<HTMLButtonElement>(".pp-rel-excerpt button");
    expect(links).toHaveLength(2);
    act(() => { links[0].click(); links[1].click(); });
    expect(p.onJump).toHaveBeenNthCalledWith(1, expect.objectContaining({ paperId: "A", blockId: "result" }));
    expect(p.onJump).toHaveBeenNthCalledWith(2, expect.objectContaining({ paperId: "D", blockId: "result" }));
    click("打开两篇对比");
    expect(p.onCompare).toHaveBeenCalledWith(["A", "D"]);
    expect(button("加入笔记").disabled).toBe(true);
    click("修正");
    expect(button("保存修正").disabled).toBe(true);
    const textarea = container.querySelector("textarea")!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, "仍需核对抽样口径。");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    click("保存修正");
    const other = props("D", "A", "B");
    restart(other);
    click("已修正");
    expect(container.textContent).toContain("仍需核对抽样口径。");
    click("加入笔记");
    expect(other.onNote).toHaveBeenCalledWith([
      expect.objectContaining({ kind: "source", text: expect.stringContaining("positive") }),
      expect.objectContaining({ kind: "source", text: expect.stringContaining("negative") }),
      expect.objectContaining({ kind: "personal", text: "仍需核对抽样口径。" }),
    ]);
    click("拒绝");
    expect(button("加入笔记").disabled).toBe(true);
    click("撤销判断");
    expect(container.textContent).not.toContain("已拒绝");
  });

  it("keeps missing evidence unavailable and switches to the field selected by the reader", () => {
    const p = props("A", "B", "C");
    render(p);
    expect(container.textContent).toContain("next-month");
    const field = container.querySelector("select")!;
    act(() => {
      field.value = "结论";
      field.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(container.textContent).toContain("Out-of-sample");
    click("接受判断");
    click("加入笔记");
    expect(p.onNote).toHaveBeenCalledWith([
      expect.objectContaining({ text: expect.stringContaining("Out-of-sample") }),
      expect.objectContaining({ text: expect.stringContaining("Out-of-sample") }),
      expect.objectContaining({ kind: "inference", text: expect.stringContaining("条件不同") }),
    ]);
    click("信息不足");
    expect(container.textContent).toContain("仅有书目信息");
    click("接受判断");
    expect(button("加入笔记").disabled).toBe(true);
    expect(p.onNote).toHaveBeenCalledTimes(1);
  });

  it("removes an unsupported arrow and never carries decisions across a source change", () => {
    const p = { ...props("A", "E"), mode: "evolution" as const };
    render(p);
    expect(container.querySelector('[aria-label="有原文依据的关联"]')).not.toBeNull();
    click("接受判断");
    click("加入笔记");
    expect(p.onNote).toHaveBeenCalledWith(expect.arrayContaining([expect.objectContaining({ kind: "inference" })]));
    restart(p);
    expect(container.textContent).toContain("已接受");
    const e = { ...p.papers[1], blockData: p.papers[1].blockData!.slice(1) };
    render({ ...p, papers: [p.papers[0], e] });
    expect(container.textContent).toContain("旧判断未沿用");
    expect(container.querySelector('[aria-label="有原文依据的关联"]')).toBeNull();
    expect(button("加入笔记").disabled).toBe(true);
    render({ ...p, papers: [p.papers[0]] });
    expect(container.textContent).toContain("至少两篇文献");
  });

  it("keeps unreadable stored data intact", () => {
    const key = "zhiyan-workbench.relation-reviews.v1";
    window.localStorage.setItem(key, "broken");
    render(props("A", "D"));
    click("接受判断");
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("暂停写入");
    expect(window.localStorage.getItem(key)).toBe("broken");
  });
});
