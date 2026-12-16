import { afterEach, describe, expect, it, vi } from "vitest";
import { createMarkdownCommitCursor, renderMarkdown } from "../../packages/reader/src/ui/markdown.js";
import { enhanceMarkdownTables } from "../../packages/reader/src/ui/markdown-table.js";

function tableMarkdown(rows: string[]): string {
  return ["| 名称 | 说明 |", "| --- | --- |", ...rows].join("\n");
}

describe("Markdown 表格横滑容器", () => {
  it("包装表格且重复增强不嵌套", () => {
    const root = document.createElement("div");
    root.innerHTML = renderMarkdown(tableMarkdown(["| A | B |"]));

    enhanceMarkdownTables(root);
    const label = root.querySelector(".biliscript-md-table-cell-label")!;
    const text = label.firstChild;
    enhanceMarkdownTables(root);

    expect(label.firstChild).toBe(text);
    expect(root.querySelectorAll(".biliscript-md-table")).toHaveLength(1);
    expect(root.querySelectorAll(".biliscript-md-table-scroll")).toHaveLength(1);
    expect(root.querySelector(".biliscript-md-table-scroll")?.getAttribute("role")).toBe("region");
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

describe("Markdown 长文本表格卡片布局", () => {
  it("2～4 列长文本表格使用卡片候选布局并注入真实字段标签", () => {
    const root = document.createElement("div");
    root.innerHTML = renderMarkdown(tableMarkdown([`| OpenAI | ${"加密且不可读的压缩内容。".repeat(4)} |`]));

    enhanceMarkdownTables(root);
    enhanceMarkdownTables(root);

    expect(root.querySelector(".biliscript-md-table")?.classList.contains("biliscript-md-table-cards")).toBe(true);
    const cells = root.querySelectorAll("tbody td");
    expect(cells[0].querySelectorAll(".biliscript-md-table-cell-label")).toHaveLength(1);
    expect(cells[0].querySelector(".biliscript-md-table-cell-label")?.textContent).toBe("名称");
    expect(cells[0].querySelector(".biliscript-md-table-cell-label-wide")).toBeNull();
    expect(cells[1].querySelectorAll(".biliscript-md-table-cell-label")).toHaveLength(1);
    expect(cells[1].querySelector(".biliscript-md-table-cell-label")?.textContent).toBe("说明");
    expect(cells[1].querySelector(".biliscript-md-table-cell-label-wide")).not.toBeNull();
  });

  it("长表头搭配短正文时同样切换为上下堆叠标签，避免窄栏折行挤压", () => {
    const root = document.createElement("div");
    const md = [
      "| Category | 一线（纽约、旧金山、迈阿密） | 二线/中部（Dallas、Atlanta） |",
      "| --- | --- | --- |",
      `| 竞争 | ${"AI 公司是最有钱最有资源的一批。".repeat(3)} | 当地公司大多没接触过几家 AI 公司 |`,
      "| 人口 | 因远程办公在下降 | 人口流入、经济越来越发达 |"
    ].join("\n");
    root.innerHTML = renderMarkdown(md);

    enhanceMarkdownTables(root);

    expect(root.querySelector(".biliscript-md-table")?.classList.contains("biliscript-md-table-cards")).toBe(true);
    const secondRowCells = root.querySelectorAll("tbody tr")[1]?.querySelectorAll("td");
    expect(secondRowCells?.[0]?.querySelector(".biliscript-md-table-cell-label-wide")).toBeNull();
    expect(secondRowCells?.[1]?.querySelector(".biliscript-md-table-cell-label-wide")).not.toBeNull();
    expect(secondRowCells?.[2]?.querySelector(".biliscript-md-table-cell-label-wide")).not.toBeNull();
  });

  it("短文本表格和五列表格保留标准布局", () => {
    const root = document.createElement("div");
    const wide = ["| A | B | C | D | E |", "| --- | --- | --- | --- | --- |", `| ${"长文本".repeat(20)} | 2 | 3 | 4 | 5 |`].join("\n");
    root.innerHTML = `${renderMarkdown(tableMarkdown(["| A | B |"]))}${renderMarkdown(wide)}`;

    enhanceMarkdownTables(root);

    expect(root.querySelectorAll(".biliscript-md-table-cards")).toHaveLength(0);
  });

  it("仅个别行超长且其余行较短的列设置提前换行宽度上限，流式变长后自动撤销", () => {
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
    enhanceMarkdownTables(root);

    const headerCells = root.querySelectorAll<HTMLTableCellElement>("thead th");
    expect(headerCells[0]?.style.getPropertyValue("--biliscript-table-col-max-width")).toBe("");
    expect(headerCells[1]?.style.getPropertyValue("--biliscript-table-col-max-width")).toBe("");
    const cap = headerCells[2]?.style.getPropertyValue("--biliscript-table-col-max-width");
    expect(cap).toMatch(/^\d+em$/);
    expect(Number.parseInt(cap, 10)).toBeLessThan(28);

    const longCell = "这段说明在流式续接后每一行都很长，用来验证整列普遍超长时不再额外收紧宽度。";
    cursor.commit(
      renderMarkdown(
        [
          "| 派系 | 状态 | 代表 |",
          "| --- | --- | --- |",
          `| 扩展1 | 状态1 | ${longCell} |`,
          `| 扩展2 | 状态2 | ${longCell} |`,
          `| 扩展3 | 状态3 | ${longCell} |`
        ].join("\n")
      ),
      root
    );
    enhanceMarkdownTables(root);

    expect(headerCells[2]?.style.getPropertyValue("--biliscript-table-col-max-width")).toBe("");
  });
});

describe("Markdown 表格展开视图", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
    Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
  });

  it("复制表格到全页弹层，移除复制内容中的按钮并在关闭后清理", () => {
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
    enhanceMarkdownTables(root);
    const originalTable = root.querySelector("table");

    root.querySelector<HTMLButtonElement>(".biliscript-md-table-expand")!.click();

    const dialog = view.querySelector<HTMLDialogElement>(".biliscript-md-table-dialog");
    expect(dialog).not.toBeNull();
    expect(showModal).toHaveBeenCalledOnce();
    expect(dialog?.querySelector("table")).not.toBe(originalTable);
    expect(dialog?.querySelector("table button")).toBeNull();
    expect(dialog?.textContent).toContain("09:39");
    expect(root.querySelector("table")).toBe(originalTable);

    dialog?.querySelector<HTMLButtonElement>(".biliscript-md-table-dialog-close")!.click();
    expect(close).toHaveBeenCalledOnce();
    expect(view.querySelector(".biliscript-md-table-dialog")).toBeNull();
  });

  it("退场动效结束后先 close/remove 再归还焦点给触发按钮", () => {
    const events: string[] = [];
    const finishCallbacks: Array<() => void> = [];
    const origAnimate = HTMLElement.prototype.animate;
    HTMLElement.prototype.animate = vi.fn(() => ({
      cancel: vi.fn(),
      addEventListener: vi.fn((type: string, cb: () => void) => {
        if (type === "finish") finishCallbacks.push(cb);
      })
    })) as unknown as typeof HTMLElement.prototype.animate;

    try {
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
    } finally {
      HTMLElement.prototype.animate = origAnimate;
    }
  });
});
