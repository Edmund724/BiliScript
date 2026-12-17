import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  COPY_ICON_CHECK_CLASS,
  COPY_ICON_ORIGINAL_CLASS,
  COPY_ICON_STACK_CLASS,
  COPY_SWEEP_CLASS,
  DEFAULT_COPY_FEEDBACK_MS,
  DEFAULT_COPY_SWEEP_MS,
  flashCopyFailure,
  flashCopySuccess,
  flashCopySweep
} from "../../packages/reader/src/ui/copy-feedback.js";
import { enhanceMarkdownCodeBlocks } from "../../packages/reader/src/ui/markdown.js";
import { READING_CHECK_ICON } from "../../packages/reader/src/ui/reading-icons.js";
import { renderUiIcon } from "../../packages/reader/src/ui/icon-registry.js";

const READING_COPY_ICON = renderUiIcon("copy");

describe("复制成功反馈控制器 (flashCopySuccess / flashCopySweep)", () => {
  let button: HTMLButtonElement;

  beforeEach(() => {
    vi.useFakeTimers();
    button = document.createElement("button");
    button.type = "button";
    button.innerHTML = READING_COPY_ICON;
    button.setAttribute("aria-label", "复制回复");
    button.setAttribute("title", "复制回复");
    document.body.appendChild(button);
  });

  afterEach(() => {
    vi.useRealTimers();
    button.remove();
  });

  it("点击复制成功：挂载双图标叠层并添加 .is-copied 状态类", () => {
    flashCopySuccess(button, {
      originalSvg: READING_COPY_ICON,
      originalLabel: "复制回复"
    });

    const stack = button.querySelector(`.${COPY_ICON_STACK_CLASS}`);
    const originalLayer = stack?.querySelector(`.${COPY_ICON_ORIGINAL_CLASS}`);
    const checkLayer = stack?.querySelector(`.${COPY_ICON_CHECK_CLASS}`);
    expect(stack).not.toBeNull();
    expect(originalLayer?.innerHTML.trim()).toBe(READING_COPY_ICON.trim());
    expect(checkLayer?.innerHTML.trim()).toBe(READING_CHECK_ICON.trim());
    expect(button.getAttribute("aria-label")).toBe("已复制");
    expect(button.getAttribute("title")).toBe("已复制");
    expect(button.classList.contains("is-copied")).toBe(true);
  });

  it("默认在 2000ms 后移除 .is-copied 并保留双图标叠层以完成双向回弹，恢复无障碍标签", () => {
    flashCopySuccess(button, {
      originalSvg: READING_COPY_ICON,
      originalLabel: "复制回复"
    });

    vi.advanceTimersByTime(DEFAULT_COPY_FEEDBACK_MS - 1);
    expect(button.classList.contains("is-copied")).toBe(true);

    vi.advanceTimersByTime(1);
    expect(button.classList.contains("is-copied")).toBe(false);
    expect(button.querySelectorAll(`.${COPY_ICON_STACK_CLASS}`)).toHaveLength(1);
    expect(button.querySelector(`.${COPY_ICON_ORIGINAL_CLASS}`)?.innerHTML.trim()).toBe(
      READING_COPY_ICON.trim()
    );
    expect(button.getAttribute("aria-label")).toBe("复制回复");
    expect(button.getAttribute("title")).toBe("复制回复");
  });

  it("倒计时期间快速连点：复用唯一叠层、重置计时器且不损坏原始 aria-label", () => {
    flashCopySuccess(button, {
      originalSvg: READING_COPY_ICON
    });

    vi.advanceTimersByTime(1500);
    flashCopySuccess(button, {
      originalSvg: READING_COPY_ICON
    });

    expect(button.querySelectorAll(`.${COPY_ICON_STACK_CLASS}`)).toHaveLength(1);
    vi.advanceTimersByTime(600);
    expect(button.classList.contains("is-copied")).toBe(true);

    vi.advanceTimersByTime(1400);
    expect(button.classList.contains("is-copied")).toBe(false);
    expect(button.getAttribute("aria-label")).toBe("复制回复");
    expect(button.getAttribute("title")).toBe("复制回复");
  });

  it("带文字标签的图标按钮：仅替换 SVG 为双图标叠层，保留按钮文案", () => {
    const labeledBtn = document.createElement("button");
    labeledBtn.type = "button";
    labeledBtn.innerHTML = `${READING_COPY_ICON}<span class="btn-label">复制代码</span>`;
    labeledBtn.setAttribute("aria-label", "复制代码");
    document.body.appendChild(labeledBtn);

    try {
      flashCopySuccess(labeledBtn, {
        originalSvg: READING_COPY_ICON,
        originalLabel: "复制代码"
      });
      expect(labeledBtn.querySelector(".btn-label")?.textContent).toBe("复制代码");
      expect(labeledBtn.querySelectorAll(`.${COPY_ICON_STACK_CLASS}`)).toHaveLength(1);
      expect(labeledBtn.classList.contains("is-copied")).toBe(true);

      vi.advanceTimersByTime(DEFAULT_COPY_FEEDBACK_MS);
      expect(labeledBtn.classList.contains("is-copied")).toBe(false);
      expect(labeledBtn.querySelector(".btn-label")?.textContent).toBe("复制代码");
    } finally {
      labeledBtn.remove();
    }
  });

  it("支持自定义文案与停留时长，并与失败态互斥切换", () => {
    flashCopySuccess(button, {
      originalSvg: READING_COPY_ICON,
      originalLabel: "复制该金句",
      copiedLabel: "金句已复制",
      durationMs: 1200
    });

    expect(button.getAttribute("aria-label")).toBe("金句已复制");
    expect(button.getAttribute("title")).toBe("金句已复制");

    flashCopyFailure(button, { failedLabel: "写入失败", durationMs: 800 });
    expect(button.classList.contains("is-copied")).toBe(false);
    expect(button.classList.contains("is-copy-failed")).toBe(true);
    expect(button.getAttribute("aria-label")).toBe("写入失败");

    vi.advanceTimersByTime(800);
    expect(button.classList.contains("is-copy-failed")).toBe(false);
    expect(button.getAttribute("aria-label")).toBe("复制该金句");
    expect(button.getAttribute("title")).toBe("复制该金句");
  });

  it("紧凑内容块扫光：添加 .is-copy-sweeping 并在结束后清理，连点可平滑重触发", () => {
    const block = document.createElement("div");
    document.body.appendChild(block);

    try {
      flashCopySuccess(button, {
        originalSvg: READING_COPY_ICON,
        originalLabel: "复制代码",
        sweepTarget: block
      });
      expect(block.classList.contains(COPY_SWEEP_CLASS)).toBe(true);

      vi.advanceTimersByTime(DEFAULT_COPY_SWEEP_MS - 100);
      flashCopySweep(block);
      expect(block.classList.contains(COPY_SWEEP_CLASS)).toBe(true);

      vi.advanceTimersByTime(150);
      expect(block.classList.contains(COPY_SWEEP_CLASS)).toBe(true);

      vi.advanceTimersByTime(DEFAULT_COPY_SWEEP_MS - 150);
      expect(block.classList.contains(COPY_SWEEP_CLASS)).toBe(false);
    } finally {
      block.remove();
    }
  });

  it("Markdown 代码块复制成功时同时触发源块扫光", async () => {
    const container = document.createElement("div");
    container.innerHTML = `<pre data-lang="ts"><code>const x = 1;</code></pre>`;
    document.body.appendChild(container);
    const writeText = vi.fn(async () => {});
    const prevClipboard = navigator.clipboard;
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true
    });

    try {
      enhanceMarkdownCodeBlocks(container);
      const wrapper = container.querySelector<HTMLElement>(".biliscript-md-code")!;
      const copyBtn = wrapper.querySelector<HTMLButtonElement>(".biliscript-md-code-copy")!;

      copyBtn.click();
      await Promise.resolve();
      await Promise.resolve();

      expect(writeText).toHaveBeenCalledWith("const x = 1;");
      expect(copyBtn.classList.contains("is-copied")).toBe(true);
      expect(wrapper.classList.contains(COPY_SWEEP_CLASS)).toBe(true);

      vi.advanceTimersByTime(DEFAULT_COPY_SWEEP_MS);
      expect(wrapper.classList.contains(COPY_SWEEP_CLASS)).toBe(false);
    } finally {
      Object.defineProperty(navigator, "clipboard", {
        value: prevClipboard,
        configurable: true
      });
      container.remove();
    }
  });

  it("独立子窗口提前关闭归位后，常驻宿主定时器仍按期复原状态且不持有子窗口定时器", () => {
    const childDoc = document.implementation.createHTMLDocument("Detached Copy");
    const childWin = {
      closed: false,
      setTimeout: vi.fn(() => {
        throw new Error("should not schedule timer on ephemeral child window");
      }),
      clearTimeout: vi.fn(() => {
        throw new Error("should not clear timer on ephemeral child window");
      })
    };
    Object.defineProperty(childDoc, "defaultView", {
      configurable: true,
      value: childWin
    });

    const childBtn = childDoc.createElement("button");
    childBtn.innerHTML = READING_COPY_ICON;
    childBtn.setAttribute("aria-label", "复制");
    const childBlock = childDoc.createElement("div");
    childDoc.body.append(childBtn, childBlock);

    flashCopySuccess(childBtn, {
      originalSvg: READING_COPY_ICON,
      originalLabel: "复制",
      sweepTarget: childBlock
    });
    expect(childBtn.classList.contains("is-copied")).toBe(true);
    expect(childBlock.classList.contains(COPY_SWEEP_CLASS)).toBe(true);
    expect(childWin.setTimeout).not.toHaveBeenCalled();

    document.body.append(childBtn, childBlock);
    childWin.closed = true;

    vi.advanceTimersByTime(DEFAULT_COPY_SWEEP_MS);
    expect(childBlock.classList.contains(COPY_SWEEP_CLASS)).toBe(false);

    vi.advanceTimersByTime(DEFAULT_COPY_FEEDBACK_MS);
    expect(childBtn.classList.contains("is-copied")).toBe(false);
    expect(childBtn.getAttribute("aria-label")).toBe("复制");

    expect(() => flashCopyFailure(childBtn, { durationMs: 500 })).not.toThrow();
    expect(childBtn.classList.contains("is-copy-failed")).toBe(true);
    vi.advanceTimersByTime(500);
    expect(childBtn.classList.contains("is-copy-failed")).toBe(false);
    expect(childWin.clearTimeout).not.toHaveBeenCalled();

    childBtn.remove();
    childBlock.remove();
  });
});
