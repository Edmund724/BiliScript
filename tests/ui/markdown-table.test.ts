import { afterEach, describe, expect, it, vi } from "vitest";
import { resetActiveReaderHost, setActiveReaderHost } from "@biliscript/reader/shared/active-host";
import { createMarkdownCommitCursor, renderMarkdown } from "@biliscript/reader/ui/markdown";
import {
  enhanceMarkdownTables,
  refreshMarkdownTableLayouts,
  setMarkdownTableWindowOpener
} from "@biliscript/reader/ui/markdown-table";
import {
  selectSidePanelTableViewerPlan,
  shouldOpenDetachedTableInOpener
} from "@biliscript/reader/ui/table-viewer-opener";
import {
  destroyShadowTableDialogForDocument,
  openShadowTableDialog,
  rewriteCssForShadowTableViewer
} from "@biliscript/reader/ui/table-viewer-shadow";
import { openSidePanelTableViewerWithDeps } from "../../apps/extension/src/reader/table-viewer-window";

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
  resetActiveReaderHost();
  destroyShadowTableDialogForDocument(document);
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

  it("弹窗卡片 max-width 为 100% 时按 dialog 可用宽度平铺而非退化为卡片", () => {
    HTMLDialogElement.prototype.showModal = vi.fn();
    HTMLDialogElement.prototype.close = vi.fn(function (this: HTMLDialogElement) {
      this.dispatchEvent(new Event("close"));
    });
    const view = document.createElement("div");
    view.id = "biliscript-reading-view";
    const root = document.createElement("div");
    view.appendChild(root);
    document.body.appendChild(view);
    const md = [
      "| 列1 | 列2 | 列3 | 列4 |",
      "| --- | --- | --- | --- |",
      "| 内容一较长说明 | 内容二较长说明 | 内容三较长说明 | 内容四较长说明 |"
    ].join("\n");
    root.innerHTML = renderMarkdown(md);
    Object.defineProperty(HTMLElement.prototype, "clientWidth", {
      configurable: true,
      get() {
        if (this.classList.contains("biliscript-md-table-dialog")) return 1400;
        if (this.classList.contains("biliscript-md-table")) return 320;
        return originalClientWidth?.get?.call(this) ?? 0;
      }
    });
    enhanceMarkdownTables(root);
    expect(root.querySelector<HTMLElement>(".biliscript-md-table")!.dataset.tableLayout).toBe("cards");

    root.querySelector<HTMLButtonElement>(".biliscript-md-table-expand")!.click();
    const dialog = view.querySelector<HTMLDialogElement>(".biliscript-md-table-dialog")!;
    const card = dialog.querySelector<HTMLElement>(".biliscript-md-table-dialog-card")!;
    dialog.style.paddingLeft = "24px";
    dialog.style.paddingRight = "24px";
    card.style.maxWidth = "100%";
    refreshMarkdownTableLayouts(dialog);
    expect(dialog.querySelector<HTMLElement>(".biliscript-md-table")!.dataset.tableLayout).toBe("wrap");
  });
});

describe("表格放大选边与跨宿主页 Shadow 查看器", () => {
  it("原生侧边栏选边裁决按宽度、720px 门槛与网页可挂载性生成优先级链路", () => {
    expect(selectSidePanelTableViewerPlan({ panelWidth: 420, page: { width: 1200, canMount: true } }))
      .toEqual(["page", "window", "inline"]);
    expect(selectSidePanelTableViewerPlan({ panelWidth: 960, page: { width: 640, canMount: true } }))
      .toEqual(["inline"]);
    expect(selectSidePanelTableViewerPlan({ panelWidth: 420, page: { width: 680, canMount: true } }))
      .toEqual(["window", "page", "inline"]);
    expect(selectSidePanelTableViewerPlan({ panelWidth: 680, page: { width: 420, canMount: true } }))
      .toEqual(["window", "inline"]);
    expect(selectSidePanelTableViewerPlan({ panelWidth: 420, page: null }))
      .toEqual(["window", "inline"]);
    expect(selectSidePanelTableViewerPlan({ panelWidth: 900, page: { width: 1200, canMount: false } }))
      .toEqual(["window", "inline"]);
  });

  it("独立窗口选边仅在原视频页可见且更宽时转向原视频页", () => {
    expect(shouldOpenDetachedTableInOpener({ detachedWidth: 460, openerWidth: 1280, openerVisible: true })).toBe(true);
    expect(shouldOpenDetachedTableInOpener({ detachedWidth: 1280, openerWidth: 1280, openerVisible: true })).toBe(false);
    expect(shouldOpenDetachedTableInOpener({ detachedWidth: 960, openerWidth: 640, openerVisible: true })).toBe(false);
    expect(shouldOpenDetachedTableInOpener({ detachedWidth: 460, openerWidth: 1280, openerVisible: false })).toBe(false);
  });

  it("Shadow 查看器改写 :root 规则、同步主题与模式回调、复用宿主并在关闭后彻底移除", () => {
    HTMLDialogElement.prototype.showModal = vi.fn(function (this: HTMLDialogElement) {
      this.setAttribute("open", "");
    });
    HTMLDialogElement.prototype.close = vi.fn(function (this: HTMLDialogElement) {
      this.removeAttribute("open");
      this.dispatchEvent(new Event("close"));
    });

    expect(rewriteCssForShadowTableViewer(':root[data-theme="dark"] { color: #fff; }'))
      .toBe('.biliscript-table-viewer-shadow-root[data-theme="dark"] { color: #fff; }');

    const onModeChange = vi.fn();
    const onClose = vi.fn();
    const tableHtml = "<table><thead><tr><th>列A</th><th>列B</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>";
    const handle = openShadowTableDialog({
      doc: document,
      tableHtml,
      mode: "wrap",
      appearance: { theme: "dark", palette: "editorial", fontSizeScale: 115, reduceTransparency: true },
      cssTexts: [":root { --test-token: 1; }"],
      onModeChange,
      onClose
    })!;

    expect(handle).not.toBeNull();
    expect(document.documentElement.querySelectorAll("[data-biliscript-table-viewer-host]")).toHaveLength(1);
    const shadowRoot = handle.host.shadowRoot!;
    const rootEl = shadowRoot.querySelector<HTMLElement>(".biliscript-table-viewer-shadow-root")!;
    expect(rootEl.getAttribute("data-theme")).toBe("dark");
    expect(rootEl.getAttribute("data-palette")).toBe("editorial");
    expect(rootEl.getAttribute("data-biliscript-reduce-transparency")).toBe("1");
    expect(rootEl.style.getPropertyValue("--biliscript-reader-font-scale")).toBe("1.15");

    shadowRoot.querySelector<HTMLButtonElement>('[data-table-display-mode="scroll"]')!.click();
    expect(onModeChange).toHaveBeenCalledWith("scroll");

    const updated = openShadowTableDialog({
      doc: document,
      tableHtml: "<table><thead><tr><th>新列</th></tr></thead><tbody><tr><td>新值</td></tr></tbody></table>",
      mode: "auto",
      appearance: { theme: "light", palette: "flyme", fontSizeScale: 100, reduceTransparency: false },
      cssTexts: [],
      onModeChange,
      onClose
    });
    expect(updated).toBe(handle);
    expect(document.documentElement.querySelectorAll("[data-biliscript-table-viewer-host]")).toHaveLength(1);
    expect(rootEl.getAttribute("data-theme")).toBe("light");
    expect(rootEl.textContent).toContain("新值");

    shadowRoot.querySelector<HTMLButtonElement>(".biliscript-md-table-dialog-close")!.click();
    expect(onClose).toHaveBeenCalledOnce();
    expect(document.documentElement.querySelector("[data-biliscript-table-viewer-host]")).toBeNull();
  });

  it("独立窗口模式下原视频页更宽时在原视频页展开并回写模式，归位后自动清理", () => {
    const showModal = vi.fn(function (this: HTMLDialogElement) {
      this.setAttribute("open", "");
    });
    const close = vi.fn(function (this: HTMLDialogElement) {
      this.removeAttribute("open");
      this.dispatchEvent(new Event("close"));
    });
    HTMLDialogElement.prototype.showModal = showModal;
    HTMLDialogElement.prototype.close = close;

    const detachedDoc = document.implementation.createHTMLDocument("detached");
    const detachedWin = { closed: false, innerWidth: 460, focus: vi.fn(), getComputedStyle: window.getComputedStyle.bind(window) } as unknown as Window;
    Object.defineProperty(detachedDoc, "defaultView", { configurable: true, value: detachedWin });
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1440 });
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });

    setActiveReaderHost(detachedDoc, detachedWin);

    const view = detachedDoc.createElement("div");
    view.id = "biliscript-reading-view";
    view.setAttribute("data-theme", "dark");
    const root = detachedDoc.createElement("div");
    view.appendChild(root);
    detachedDoc.body.appendChild(view);
    root.innerHTML = renderMarkdown(tableMarkdown(["| A | B |"]));
    enhanceMarkdownTables(root);

    root.querySelector<HTMLButtonElement>(".biliscript-md-table-expand")!.click();

    const hostInOpener = document.documentElement.querySelector<HTMLElement>("[data-biliscript-table-viewer-host]")!;
    expect(hostInOpener).not.toBeNull();
    expect(detachedDoc.querySelector(".biliscript-md-table-dialog")).toBeNull();

    hostInOpener.shadowRoot!.querySelector<HTMLButtonElement>('[data-table-display-mode="scroll"]')!.click();
    expect(root.querySelector<HTMLElement>(".biliscript-md-table")!.dataset.tableLayout).toBe("scroll");

    resetActiveReaderHost();
    expect(document.documentElement.querySelector("[data-biliscript-table-viewer-host]")).toBeNull();
  });

  it("独立窗口更宽时留在独立窗口内打开表格弹窗", () => {
    const showModal = vi.fn();
    HTMLDialogElement.prototype.showModal = showModal;

    const detachedDoc = document.implementation.createHTMLDocument("detached-wide");
    const detachedWin = { closed: false, innerWidth: 1200, focus: vi.fn(), getComputedStyle: window.getComputedStyle.bind(window) } as unknown as Window;
    Object.defineProperty(detachedDoc, "defaultView", { configurable: true, value: detachedWin });
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 900 });
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });

    setActiveReaderHost(detachedDoc, detachedWin);

    const view = detachedDoc.createElement("div");
    view.id = "biliscript-reading-view";
    const root = detachedDoc.createElement("div");
    view.appendChild(root);
    detachedDoc.body.appendChild(view);
    root.innerHTML = renderMarkdown(tableMarkdown(["| A | B |"]));
    enhanceMarkdownTables(root);

    root.querySelector<HTMLButtonElement>(".biliscript-md-table-expand")!.click();

    expect(document.documentElement.querySelector("[data-biliscript-table-viewer-host]")).toBeNull();
    expect(detachedDoc.querySelector(".biliscript-md-table-dialog")).not.toBeNull();
    expect(showModal).toHaveBeenCalledOnce();
  });

  it("原生侧边栏调度器按选边顺序执行并在网页失败时降级独立窗口、侧边栏更宽时回落内联", async () => {
    const req = { tableHtml: "<table><tr><td>x</td></tr></table>", mode: "auto" as const };
    const cb = vi.fn();

    const openInPageOk = vi.fn(async () => true);
    const openWindowUnused = vi.fn(async () => true);
    expect(
      await openSidePanelTableViewerWithDeps(req, cb, {
        getPanelWidth: () => 420,
        probeTargetPage: async () => ({ tabId: 7, width: 1360, canMount: true, installed: false }),
        openInPage: openInPageOk,
        openStandaloneWindow: openWindowUnused
      })
    ).toBe(true);
    expect(openInPageOk).toHaveBeenCalledOnce();
    expect(openWindowUnused).not.toHaveBeenCalled();

    const openInPageFail = vi.fn(async () => false);
    const openWindowFallback = vi.fn(async () => true);
    expect(
      await openSidePanelTableViewerWithDeps(req, cb, {
        getPanelWidth: () => 420,
        probeTargetPage: async () => ({ tabId: 7, width: 1360, canMount: true, installed: false }),
        openInPage: openInPageFail,
        openStandaloneWindow: openWindowFallback
      })
    ).toBe(true);
    expect(openInPageFail).toHaveBeenCalledOnce();
    expect(openWindowFallback).toHaveBeenCalledOnce();

    const openInPageSkipped = vi.fn(async () => true);
    const openWindowSkipped = vi.fn(async () => true);
    expect(
      await openSidePanelTableViewerWithDeps(req, cb, {
        getPanelWidth: () => 960,
        probeTargetPage: async () => ({ tabId: 7, width: 640, canMount: true, installed: false }),
        openInPage: openInPageSkipped,
        openStandaloneWindow: openWindowSkipped
      })
    ).toBe(false);
    expect(openInPageSkipped).not.toHaveBeenCalled();
    expect(openWindowSkipped).not.toHaveBeenCalled();

    const openWindowNarrow = vi.fn(async () => true);
    expect(
      await openSidePanelTableViewerWithDeps(req, cb, {
        getPanelWidth: () => 420,
        probeTargetPage: async () => ({ tabId: 7, width: 580, canMount: true, installed: false }),
        openInPage: vi.fn(async () => true),
        openStandaloneWindow: openWindowNarrow
      })
    ).toBe(true);
    expect(openWindowNarrow).toHaveBeenCalledOnce();

    const openWindowBlocked = vi.fn(async () => true);
    expect(
      await openSidePanelTableViewerWithDeps(req, cb, {
        getPanelWidth: () => 420,
        probeTargetPage: async () => null,
        openInPage: vi.fn(async () => true),
        openStandaloneWindow: openWindowBlocked
      })
    ).toBe(true);
    expect(openWindowBlocked).toHaveBeenCalledOnce();
  });
});
