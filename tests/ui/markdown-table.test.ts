import { afterEach, describe, expect, it, vi } from "vitest";
import { createMarkdownCommitCursor, renderMarkdown } from "@biliscript/reader/ui/markdown";
import {
  enhanceMarkdownTables,
  refreshMarkdownTableLayouts,
  setMarkdownTableWindowOpener
} from "@biliscript/reader/ui/markdown-table";

function tableMarkdown(rows: string[]): string {
  return ["| 名称 | 说明 |", "| --- | --- |", ...rows].join("\n");
}

const originalClientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
const originalAnimate = HTMLElement.prototype.animate;
let stubbedClientWidth: number | null = null;

function installWidthStub(width: number | null): void {
  stubbedClientWidth = width;
  Object.defineProperty(HTMLElement.prototype, "clientWidth", {
    configurable: true,
    get() {
      if (stubbedClientWidth !== null && this.classList.contains("biliscript-md-table")) {
        return stubbedClientWidth;
      }
      return originalClientWidth?.get?.call(this) ?? 0;
    }
  });
}

afterEach(() => {
  stubbedClientWidth = null;
  if (originalClientWidth) {
    Object.defineProperty(HTMLElement.prototype, "clientWidth", originalClientWidth);
  }
  HTMLElement.prototype.animate = originalAnimate;
  setMarkdownTableWindowOpener(null);
  delete document.documentElement.dataset.biliscriptSidePanel;
  document.body.innerHTML = "";
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
});

describe("Markdown 表格横滑容器", () => {
  it("包装表格且重复增强不嵌套，默认文本表平铺换行不横滚", () => {
    const root = document.createElement("div");
    root.innerHTML = renderMarkdown(tableMarkdown(["| A | B |"]));

    enhanceMarkdownTables(root);
    const label = root.querySelector(".biliscript-md-table-cell-label")!;
    const text = label.firstChild;
    enhanceMarkdownTables(root);

    expect(label.firstChild).toBe(text);
    expect(root.querySelectorAll(".biliscript-md-table")).toHaveLength(1);
    expect(root.querySelectorAll(".biliscript-md-table-scroll")).toHaveLength(1);
    const shell = root.querySelector<HTMLElement>(".biliscript-md-table")!;
    expect(shell.dataset.tableLayout).toBe("wrap");
    const scroller = root.querySelector(".biliscript-md-table-scroll")!;
    expect(scroller.getAttribute("role")).toBeNull();
    expect(scroller.getAttribute("tabindex")).toBeNull();
    expect(root.querySelectorAll("table")).toHaveLength(1);
  });

  it("流式游标向已包装的原表继续追加行", () => {
    const root = document.createElement("div");
    const cursor = createMarkdownCommitCursor();
    cursor.commit(renderMarkdown(tableMarkdown(["| A | B |"])), root);
    enhanceMarkdownTables(root);
    const originalTable = root.querySelector("table");

    cursor.commit(renderMarkdown(tableMarkdown(["| C | D |"])), root);

    expect(root.querySelectorAll("table")).toHaveLength(1);
    expect(root.querySelector("table")).toBe(originalTable);
    expect(root.querySelectorAll("tbody tr")).toHaveLength(2);
    expect(root.querySelector("tbody")?.textContent).toContain("C");
  });

  it("流式游标重置后仍可从 .biliscript-md-table 包装层找回原表并续接新行", () => {
    const root = document.createElement("div");
    const cursor = createMarkdownCommitCursor();
    cursor.commit(renderMarkdown(tableMarkdown(["| A | B |"])), root);
    enhanceMarkdownTables(root);
    const originalTable = root.querySelector("table");

    cursor.reset();
    cursor.commit(renderMarkdown(tableMarkdown(["| C | D |"])), root);

    expect(root.querySelectorAll("table")).toHaveLength(1);
    expect(root.querySelector("table")).toBe(originalTable);
    expect(root.querySelectorAll("tbody tr")).toHaveLength(2);
    expect(root.querySelector("tbody")?.textContent).toContain("C");
  });

  it("流式表格续行中的 HTML 标签转义为文本而不注入 DOM 节点", () => {
    const root = document.createElement("div");
    const cursor = createMarkdownCommitCursor();
    cursor.commit(renderMarkdown(tableMarkdown(["| A | B |"])), root);

    const payload = "<img src=x onerror=alert(1)>";
    cursor.commit(renderMarkdown(`| C | ${payload} |`), root);

    const rows = root.querySelectorAll("tbody tr");
    expect(rows).toHaveLength(2);
    expect(root.querySelector("img")).toBeNull();
    const cells = rows[1].querySelectorAll("td");
    expect(cells[0]?.textContent).toBe("C");
    expect(cells[1]?.textContent).toBe(payload);
    expect(cells[1]?.innerHTML).toContain("&lt;img");
  });
});

describe("Markdown 表格三态与按列宽自适应布局", () => {
  it("窄容器多列文本表走卡片并注入完整字段标签，宽容器同表走平铺换行", () => {
    const md = [
      "| A | B | C |",
      "| --- | --- | --- |",
      "| 甲 | 乙 | 丙 |",
      "| 丁 | 戊 | 己 |"
    ].join("\n");
    const root = document.createElement("div");
    root.innerHTML = renderMarkdown(md);

    installWidthStub(320);
    enhanceMarkdownTables(root);
    const shell = root.querySelector<HTMLElement>(".biliscript-md-table")!;
    expect(shell.dataset.tableLayout).toBe("cards");
    expect(shell.classList.contains("biliscript-md-table-cards")).toBe(true);
    expect(shell.querySelectorAll("tbody td .biliscript-md-table-cell-label")).toHaveLength(6);
    expect(shell.querySelector("thead")).not.toBeNull();

    installWidthStub(960);
    refreshMarkdownTableLayouts(root);
    expect(shell.dataset.tableLayout).toBe("wrap");

    installWidthStub(320);
    shell.querySelector<HTMLButtonElement>('[data-table-display-mode="wrap"]')!.click();
    expect(shell.dataset.tableLayout).toBe("cards");
  });

  it("平铺换行在列宽足够时使用 wrap 布局且不标横滚 region", () => {
    const md = ["| A | B |", "| --- | --- |", "| 短甲 | 短乙 |"].join("\n");
    const root = document.createElement("div");
    root.innerHTML = renderMarkdown(md);
    installWidthStub(420);
    enhanceMarkdownTables(root);

    const shell = root.querySelector<HTMLElement>(".biliscript-md-table")!;
    expect(shell.dataset.tableLayout).toBe("wrap");
    expect(shell.querySelector(".biliscript-md-table-scroll")?.getAttribute("role")).toBeNull();
  });

  it("自动横滚的短数值矩阵在续行后限制离群列宽，切到换行后卡片化", () => {
    const headers = Array.from({ length: 8 }, (_, i) => `指标${i + 1}`).join(" | ");
    const values = Array.from({ length: 8 }, (_, i) => String(10000 + i)).join(" | ");
    const md = `| ${headers} |\n| --- | --- | --- | --- | --- | --- | --- | --- |\n| ${values} |\n| ${values} |`;
    const root = document.createElement("div");
    const cursor = createMarkdownCommitCursor();
    cursor.commit(renderMarkdown(md), root);
    installWidthStub(340);

    enhanceMarkdownTables(root);
    const shell = root.querySelector<HTMLElement>(".biliscript-md-table")!;
    expect(shell.dataset.tableLayout).toBe("scroll");
    const scroller = root.querySelector(".biliscript-md-table-scroll")!;
    expect(scroller.getAttribute("role")).toBe("region");
    expect(scroller.getAttribute("tabindex")).toBe("0");

    const [row] = cursor.commit(renderMarkdown(`| ${"长".repeat(30)} | 2 | 3 | 4 | 5 | 6 | 7 | 8 |`), root).newNodes;
    enhanceMarkdownTables(row);
    expect(shell.dataset.tableLayout).toBe("scroll");
    expect(shell.querySelector("th")?.style.getPropertyValue("--biliscript-table-col-max-width")).toBe("18em");
    expect(row.querySelector("td")?.style.getPropertyValue("--biliscript-table-col-max-width")).toBe("18em");

    shell.querySelector<HTMLButtonElement>('[data-table-display-mode="wrap"]')!.click();
    expect(shell.dataset.tableLayout).toBe("cards");
    expect(shell.querySelector(".biliscript-md-table-scroll")?.getAttribute("role")).toBeNull();

    shell.querySelector<HTMLButtonElement>('[data-table-display-mode="scroll"]')!.click();
    expect(shell.dataset.tableLayout).toBe("scroll");
    expect(shell.dataset.tableDisplayOverride).toBe("scroll");
  });

  it("五列长文本表不再被旧 2～4 列门槛拦截，全局档位只作用未覆盖的表格", () => {
    const long = "这是一段足够长的说明文字内容用来判断列宽压缩";
    const md = [
      "| 甲列 | 乙列 | 丙列 | 丁列 | 戊列 |",
      "| --- | --- | --- | --- | --- |",
      `| ${long} | ${long} | ${long} | ${long} | ${long} |`
    ].join("\n");
    const root = document.createElement("div");
    const view = document.createElement("div");
    view.id = "biliscript-reading-view";
    view.appendChild(root);
    root.innerHTML = renderMarkdown(md);
    installWidthStub(340);
    enhanceMarkdownTables(root);

    const shell = root.querySelector<HTMLElement>(".biliscript-md-table")!;
    expect(shell.dataset.tableLayout).toBe("cards");

    shell.querySelector<HTMLButtonElement>('[data-table-display-mode="scroll"]')!.click();
    expect(shell.dataset.tableLayout).toBe("scroll");

    view.dataset.biliscriptTableDisplay = "wrap";
    refreshMarkdownTableLayouts(view);
    expect(shell.dataset.tableLayout).toBe("scroll");

    shell.querySelector<HTMLButtonElement>('[data-table-display-mode="auto"]')!.click();
    expect(shell.dataset.tableLayout).toBe("cards");
  });

  it("横滚模式的离群列宽度上限在切换换行后清理内联变量，流式变长再切回横滚也不残留", () => {
    const root = document.createElement("div");
    const cursor = createMarkdownCommitCursor();
    const md = [
      "| 派系 | 状态 | 代表 |",
      "| --- | --- | --- |",
      "| 视频生成 | 像素/视频帧 | Sora（自称「世界模拟器」，参考文献引用了 2018 那篇论文，UP 主形容为「稍稍擦个边」） |",
      "| 互动视频生成 | 像素 + 动作 | 谷歌 Genie 系列（1 到 4） |",
      "| 三维几何 | 高斯点云/网格 | 李飞飞 Marble 与 Atlas |",
      "| 潜空间 | 一个很长的向量 | 杨立昆 JEPA 与 LeWorldModel |"
    ].join("\n");
    cursor.commit(renderMarkdown(md), root);
    installWidthStub(340);
    enhanceMarkdownTables(root);

    const shell = root.querySelector<HTMLElement>(".biliscript-md-table")!;
    shell.querySelector<HTMLButtonElement>('[data-table-display-mode="scroll"]')!.click();

    const headerCells = root.querySelectorAll<HTMLTableCellElement>("thead th");
    expect(headerCells[0]?.style.getPropertyValue("--biliscript-table-col-max-width")).toBe("");
    const cap = headerCells[2]?.style.getPropertyValue("--biliscript-table-col-max-width") ?? "";
    expect(cap).toMatch(/^\d+em$/);
    expect(Number.parseInt(cap, 10)).toBeLessThan(28);

    shell.querySelector<HTMLButtonElement>('[data-table-display-mode="wrap"]')!.click();
    expect(headerCells[2]?.style.getPropertyValue("--biliscript-table-col-max-width")).toBe("");

    const [row] = cursor.commit(renderMarkdown(`| 新增 | 状态 | ${"长".repeat(56)} |`), root).newNodes;
    enhanceMarkdownTables(row);
    shell.querySelector<HTMLButtonElement>('[data-table-display-mode="scroll"]')!.click();
    expect(shell.dataset.tableLayout).toBe("scroll");
    expect(headerCells[2]?.style.getPropertyValue("--biliscript-table-col-max-width")).toBe("");
    const lastCell = row.querySelector<HTMLTableCellElement>("td:last-child");
    expect(lastCell?.style.getPropertyValue("--biliscript-table-col-max-width")).toBe("");
  });
});

describe("Markdown 表格展开视图", () => {
  it("页内模式打开全视口卡片弹层，克隆表内按钮转文本，模式切换回写原表并在关闭后清理", () => {
    const showModal = vi.fn();
    const close = vi.fn(function (this: HTMLDialogElement) {
      this.dispatchEvent(new Event("close"));
    });
    HTMLDialogElement.prototype.showModal = showModal;
    HTMLDialogElement.prototype.close = close;
    const view = document.createElement("div");
    view.id = "biliscript-reading-view";
    const root = document.createElement("div");
    view.appendChild(root);
    document.body.appendChild(view);
    root.innerHTML = renderMarkdown(tableMarkdown(["| A | B |"]));
    root.querySelector("tbody td")!.appendChild(Object.assign(document.createElement("button"), { textContent: "09:39" }));
    installWidthStub(340);
    enhanceMarkdownTables(root);
    const originalTable = root.querySelector("table");

    root.querySelector<HTMLButtonElement>(".biliscript-md-table-expand")!.click();

    const dialog = view.querySelector<HTMLDialogElement>(".biliscript-md-table-dialog")!;
    expect(dialog).not.toBeNull();
    expect(dialog.querySelector(".biliscript-md-table-dialog-card")).not.toBeNull();
    expect(showModal).toHaveBeenCalledOnce();
    expect(dialog.querySelector("table")).not.toBe(originalTable);
    expect(dialog.querySelector("table button")).toBeNull();
    expect(dialog.textContent).toContain("09:39");
    expect(root.querySelector("table")).toBe(originalTable);

    dialog.querySelector<HTMLButtonElement>('.biliscript-md-table-dialog [data-table-display-mode="scroll"]')!.click();
    const sourceShell = root.querySelector<HTMLElement>(".biliscript-md-table")!;
    expect(sourceShell.dataset.tableLayout).toBe("scroll");
    expect(dialog.querySelector<HTMLElement>(".biliscript-md-table")?.dataset.tableLayout).toBe("scroll");

    dialog.querySelector<HTMLButtonElement>(".biliscript-md-table-dialog-close")!.click();
    expect(close).toHaveBeenCalledOnce();
    expect(view.querySelector(".biliscript-md-table-dialog")).toBeNull();
  });

  it("点击空白遮罩关闭表格弹窗，从卡片内拖选划出边界松手不误关", () => {
    const showModal = vi.fn();
    const close = vi.fn(function (this: HTMLDialogElement) {
      this.dispatchEvent(new Event("close"));
    });
    HTMLDialogElement.prototype.showModal = showModal;
    HTMLDialogElement.prototype.close = close;
    const view = document.createElement("div");
    view.id = "biliscript-reading-view";
    const root = document.createElement("div");
    view.appendChild(root);
    document.body.appendChild(view);
    root.innerHTML = renderMarkdown(tableMarkdown(["| A | B |"]));
    enhanceMarkdownTables(root);

    root.querySelector<HTMLButtonElement>(".biliscript-md-table-expand")!.click();
    const dialog = view.querySelector<HTMLDialogElement>(".biliscript-md-table-dialog")!;
    const cell = dialog.querySelector("tbody td")!;

    cell.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    dialog.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(view.querySelector(".biliscript-md-table-dialog")).toBe(dialog);

    dialog.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    dialog.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(close).toHaveBeenCalledOnce();
    expect(view.querySelector(".biliscript-md-table-dialog")).toBeNull();
  });

  it("退场动效结束后先 close/remove 再归还焦点给触发按钮", () => {
    const events: string[] = [];
    const finishCallbacks: Array<() => void> = [];
    HTMLElement.prototype.animate = vi.fn(() => ({
      cancel: vi.fn(),
      addEventListener: vi.fn((type: string, cb: () => void) => {
        if (type === "finish") finishCallbacks.push(cb);
      })
    })) as unknown as typeof HTMLElement.prototype.animate;

    HTMLDialogElement.prototype.showModal = vi.fn();
    HTMLDialogElement.prototype.close = vi.fn(function (this: HTMLDialogElement) {
      events.push("close");
      this.dispatchEvent(new Event("close"));
    });
    const view = document.createElement("div");
    view.id = "biliscript-reading-view";
    const root = document.createElement("div");
    view.appendChild(root);
    document.body.appendChild(view);
    root.innerHTML = renderMarkdown(tableMarkdown(["| A | B |"]));
    enhanceMarkdownTables(root);

    const expandBtn = root.querySelector<HTMLButtonElement>(".biliscript-md-table-expand")!;
    const origFocus = expandBtn.focus.bind(expandBtn);
    expandBtn.focus = vi.fn((opts?: FocusOptions) => {
      events.push("focus");
      origFocus(opts);
    });

    expandBtn.click();
    const dialog = view.querySelector<HTMLDialogElement>(".biliscript-md-table-dialog")!;
    dialog.querySelector<HTMLButtonElement>(".biliscript-md-table-dialog-close")!.click();

    expect(events).toEqual([]);
    finishCallbacks.at(-1)!();
    expect(events).toEqual(["close", "focus"]);
    expect(view.querySelector(".biliscript-md-table-dialog")).toBeNull();
  });

  it("原生侧边栏优先走注入的独立窗口打开器并接收模式回写，打开失败回退侧边栏内弹层", async () => {
    const showModal = vi.fn();
    HTMLDialogElement.prototype.showModal = showModal;
    const close = vi.fn(function (this: HTMLDialogElement) {
      this.dispatchEvent(new Event("close"));
    });
    HTMLDialogElement.prototype.close = close;

    document.documentElement.dataset.biliscriptSidePanel = "1";
    const view = document.createElement("div");
    view.id = "biliscript-reading-view";
    const root = document.createElement("div");
    view.appendChild(root);
    document.body.appendChild(view);
    root.innerHTML = renderMarkdown(tableMarkdown(["| A | B |"]));
    enhanceMarkdownTables(root);

    const viewerCallbacks: Array<(mode: "auto" | "wrap" | "scroll") => void> = [];
    const opener = vi.fn(async (_request: { tableHtml: string; mode: "auto" | "wrap" | "scroll" }, cb: (mode: "auto" | "wrap" | "scroll") => void) => {
      viewerCallbacks.push(cb);
      return true;
    });
    setMarkdownTableWindowOpener(opener);

    const sourceShell = root.querySelector<HTMLElement>(".biliscript-md-table")!;
    root.querySelector<HTMLButtonElement>(".biliscript-md-table-expand")!.click();
    await vi.waitFor(() => expect(opener).toHaveBeenCalledOnce());

    expect(showModal).not.toHaveBeenCalled();
    expect(view.querySelector(".biliscript-md-table-dialog")).toBeNull();
    viewerCallbacks.at(-1)?.("scroll");
    expect(sourceShell.dataset.tableLayout).toBe("scroll");

    const failingOpener = vi.fn(async () => false);
    setMarkdownTableWindowOpener(failingOpener);
    root.querySelector<HTMLButtonElement>(".biliscript-md-table-expand")!.click();
    await vi.waitFor(() => expect(showModal).toHaveBeenCalledOnce());
    expect(view.querySelector(".biliscript-md-table-dialog")).not.toBeNull();
  });
});
