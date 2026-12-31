import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToString } from "katex";
import { MATH_BLOCK_ATTR, MATH_BLOCK_SELECTOR } from "@biliscript/reader/ui/markdown";
import {
  MathRenderLruCache,
  buildMathCacheKey,
  clearMathCache,
  getMathCacheSize,
  hydrateMathPlaceholders,
  MATH_CACHE_LIMIT
} from "@biliscript/reader/ui/math-render";

vi.mock("katex", { spy: true });

describe("math-render LRU 缓存与水合测试", () => {
  beforeEach(() => {
    clearMathCache();
    vi.mocked(renderToString).mockReset();
    document.body.innerHTML = "";
  });

  describe("Requirement 1: 缓存键完整包含公式源码与展示模式", () => {
    it("行内和块级结果具有不同的缓存键，不会串用", () => {
      const tex = "E = mc^2";
      const blockKey = buildMathCacheKey(tex, true);
      const inlineKey = buildMathCacheKey(tex, false);

      expect(blockKey).not.toBe(inlineKey);
      expect(blockKey).toContain("block");
      expect(blockKey).toContain(tex);
      expect(inlineKey).toContain("inline");
      expect(inlineKey).toContain(tex);

      const container = document.createElement("div");
      container.innerHTML = `
        <div class="biliscript-md-math biliscript-md-math-block" ${MATH_BLOCK_ATTR}="block" data-tex="${tex}">$$${tex}$$</div>
        <span class="biliscript-md-math biliscript-md-math-inline" ${MATH_BLOCK_ATTR}="inline" data-tex="${tex}">$${tex}$</span>
      `;

      hydrateMathPlaceholders(container);

      const [blockEl, inlineEl] = container.querySelectorAll(MATH_BLOCK_SELECTOR);
      expect(blockEl.getAttribute("data-biliscript-math-status")).toBe("done");
      expect(inlineEl.getAttribute("data-biliscript-math-status")).toBe("done");

      const blockMath = blockEl.querySelector("math");
      const inlineMath = inlineEl.querySelector("math");
      expect(blockMath?.getAttribute("display")).toBe("block");
      expect(inlineMath?.getAttribute("display")).toBeNull();
    });
  });

  describe("Requirement 2: 有界 LRU 缓存命中、未命中、最近使用顺序更新与淘汰", () => {
    it("MathRenderLruCache 基础未命中与命中行为", () => {
      const cache = new MathRenderLruCache(3);
      expect(cache.size).toBe(0);

      expect(cache.get("k1")).toBeUndefined();

      cache.set("k1", "v1");
      expect(cache.size).toBe(1);
      expect(cache.get("k1")).toBe("v1");
    });

    it("MathRenderLruCache 访问时更新最近使用顺序（MRU），淘汰最久未使用（LRU）", () => {
      const cache = new MathRenderLruCache(3);
      cache.set("k1", "v1");
      cache.set("k2", "v2");
      cache.set("k3", "v3");
      expect(cache.size).toBe(3);

      expect(cache.get("k1")).toBe("v1");

      cache.set("k4", "v4");
      expect(cache.size).toBe(3);
      expect(cache.get("k2")).toBeUndefined();
      expect(cache.get("k1")).toBe("v1");
      expect(cache.get("k3")).toBe("v3");
      expect(cache.get("k4")).toBe("v4");
    });

    it("更新已存在的键会更新值并提升为最新使用", () => {
      const cache = new MathRenderLruCache(2);
      cache.set("k1", "v1");
      cache.set("k2", "v2");

      cache.set("k1", "v1-updated");

      cache.set("k3", "v3");
      expect(cache.get("k2")).toBeUndefined();
      expect(cache.get("k1")).toBe("v1-updated");
      expect(cache.get("k3")).toBe("v3");
    });

    it("hydrateMathPlaceholders 在超出缓存上限时淘汰最久条目", () => {
      const smallCache = new MathRenderLruCache(2);
      const renderSpy = vi.mocked(renderToString);

      const createEl = (tex: string) => {
        const div = document.createElement("div");
        div.innerHTML = `<div class="biliscript-md-math biliscript-md-math-block" ${MATH_BLOCK_ATTR}="block" data-tex="${tex}">$$${tex}$$</div>`;
        return div;
      };

      hydrateMathPlaceholders(createEl("f1"), smallCache);
      hydrateMathPlaceholders(createEl("f2"), smallCache);
      expect(renderSpy).toHaveBeenCalledTimes(2);
      expect(smallCache.size).toBe(2);

      hydrateMathPlaceholders(createEl("f3"), smallCache);
      expect(renderSpy).toHaveBeenCalledTimes(3);
      expect(smallCache.size).toBe(2);
      expect(smallCache.has(buildMathCacheKey("f1", true))).toBe(false);
      expect(smallCache.has(buildMathCacheKey("f2", true))).toBe(true);
      expect(smallCache.has(buildMathCacheKey("f3", true))).toBe(true);

      hydrateMathPlaceholders(createEl("f2"), smallCache);
      expect(renderSpy).toHaveBeenCalledTimes(3);

      hydrateMathPlaceholders(createEl("f1"), smallCache);
      expect(renderSpy).toHaveBeenCalledTimes(4);
    });

    it("默认模块缓存导出容量限制为有界正数", () => {
      expect(MATH_CACHE_LIMIT).toBeGreaterThan(0);
      expect(typeof MATH_CACHE_LIMIT).toBe("number");
    });
  });

  describe("Requirement 3: 缓存命中与重新计算产生相同 HTML，失败处理保持现状", () => {
    it("缓存命中产生的 innerHTML 与首次计算完全一致", () => {
      const tex = "\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}";

      const container1 = document.createElement("div");
      container1.innerHTML = `<div class="biliscript-md-math biliscript-md-math-block" ${MATH_BLOCK_ATTR}="block" data-tex="${tex}"></div>`;
      hydrateMathPlaceholders(container1);

      const container2 = document.createElement("div");
      container2.innerHTML = `<div class="biliscript-md-math biliscript-md-math-block" ${MATH_BLOCK_ATTR}="block" data-tex="${tex}"></div>`;
      hydrateMathPlaceholders(container2);

      const html1 = container1.querySelector(MATH_BLOCK_SELECTOR)?.innerHTML;
      const html2 = container2.querySelector(MATH_BLOCK_SELECTOR)?.innerHTML;
      expect(html1).toBeTruthy();
      expect(html1).toBe(html2);
    });

    it("语法错误公式由 KaTeX 产出错误样式，缓存后表现一致", () => {
      const invalidTex = "\\invalid{\\macro";

      const container1 = document.createElement("div");
      container1.innerHTML = `<span class="biliscript-md-math biliscript-md-math-inline" ${MATH_BLOCK_ATTR}="inline" data-tex="${invalidTex}"></span>`;
      hydrateMathPlaceholders(container1);

      const el1 = container1.querySelector(MATH_BLOCK_SELECTOR);
      expect(el1?.getAttribute("data-biliscript-math-status")).toBe("done");
      expect(el1?.innerHTML).toContain("katex-error");

      const container2 = document.createElement("div");
      container2.innerHTML = `<span class="biliscript-md-math biliscript-md-math-inline" ${MATH_BLOCK_ATTR}="inline" data-tex="${invalidTex}"></span>`;
      hydrateMathPlaceholders(container2);

      const el2 = container2.querySelector(MATH_BLOCK_SELECTOR);
      expect(el2?.getAttribute("data-biliscript-math-status")).toBe("done");
      expect(el2?.innerHTML).toBe(el1?.innerHTML);
    });

    it("KaTeX 抛出硬异常时标记 error 且不污染缓存", () => {
      const tex = "boom";
      vi.mocked(renderToString).mockImplementationOnce(() => {
        throw new Error("KaTeX internal failure");
      });

      const container = document.createElement("div");
      container.innerHTML = `<div class="biliscript-md-math biliscript-md-math-block" ${MATH_BLOCK_ATTR}="block" data-tex="${tex}"></div>`;

      hydrateMathPlaceholders(container);

      const el = container.querySelector(MATH_BLOCK_SELECTOR);
      expect(el?.getAttribute("data-biliscript-math-status")).toBe("error");
      expect(getMathCacheSize()).toBe(0);
    });
  });

  describe("Requirement 4: 等号对齐在当前 DOM 下执行，不缓存过期几何", () => {
    it("缓存命中后，新的 DOM 节点仍独立完成等号对齐结构拆解与几何布局", () => {
      const eqTex = "f(x) = x^2 + 2x + 1";

      const c1 = document.createElement("div");
      c1.innerHTML = `<div class="biliscript-md-math biliscript-md-math-block" ${MATH_BLOCK_ATTR}="block" data-tex="${eqTex}"></div>`;
      hydrateMathPlaceholders(c1);

      const el1 = c1.querySelector(MATH_BLOCK_SELECTOR)!;
      const aligned1 = el1.querySelector(".biliscript-math-aligned");
      const lhs1 = el1.querySelector(".biliscript-math-lhs");
      const rhs1 = el1.querySelector(".biliscript-math-rhs");
      expect(aligned1).not.toBeNull();
      expect(lhs1).not.toBeNull();
      expect(rhs1).not.toBeNull();

      const c2 = document.createElement("div");
      c2.innerHTML = `<div class="biliscript-md-math biliscript-md-math-block" ${MATH_BLOCK_ATTR}="block" data-tex="${eqTex}"></div>`;
      hydrateMathPlaceholders(c2);

      const el2 = c2.querySelector(MATH_BLOCK_SELECTOR)!;
      const aligned2 = el2.querySelector(".biliscript-math-aligned");
      const lhs2 = el2.querySelector(".biliscript-math-lhs");
      const rhs2 = el2.querySelector(".biliscript-math-rhs");
      expect(aligned2).not.toBeNull();
      expect(lhs2).not.toBeNull();
      expect(rhs2).not.toBeNull();

      expect(aligned1).not.toBe(aligned2);
      expect(lhs1).not.toBe(lhs2);
      expect(rhs1).not.toBe(rhs2);
    });

    it("等号对齐使用外层 HTML flex 并在各词项保留 MathML 命名空间与括号完整性，不写入硬编码像素宽度", () => {
      const MATHML_NS = "http://www.w3.org/1998/Math/MathML";
      const HTML_NS = "http://www.w3.org/1999/xhtml";
      const eqTex = "L(\\theta) = (y_i - \\hat{y}_i)^2 + \\lambda_1 \\|\\theta\\|_1 + \\gamma R(\\theta)";
      const container = document.createElement("div");
      container.innerHTML = `<div class="biliscript-md-math biliscript-md-math-block" ${MATH_BLOCK_ATTR}="block" data-tex="${eqTex}"></div>`;

      hydrateMathPlaceholders(container);

      const aligned = container.querySelector(".biliscript-math-aligned");
      const lhs = container.querySelector(".biliscript-math-lhs");
      const rhs = container.querySelector(".biliscript-math-rhs");
      const terms = Array.from(container.querySelectorAll(".biliscript-math-term"));

      expect(aligned?.namespaceURI).toBe(HTML_NS);
      expect(aligned?.getAttribute("role")).toBe("math");
      expect(aligned?.getAttribute("aria-label")).toBe(eqTex);
      expect(lhs?.namespaceURI).toBe(HTML_NS);
      expect(rhs?.namespaceURI).toBe(HTML_NS);
      expect(terms.length).toBe(3);
      const lhsMath = lhs?.querySelector("math");
      expect(lhsMath?.namespaceURI).toBe(MATHML_NS);
      expect(lhsMath?.getAttribute("display")).toBe("block");
      expect(lhsMath?.getAttribute("aria-hidden")).toBe("true");
      expect(lhsMath?.querySelector("mstyle")?.getAttribute("displaystyle")).toBe("true");
      expect(lhs?.querySelector("annotation")?.textContent).toBe(eqTex);
      for (const term of terms) {
        expect(term.namespaceURI).toBe(HTML_NS);
        const termMath = term.querySelector("math");
        expect(termMath?.namespaceURI).toBe(MATHML_NS);
        expect(termMath?.getAttribute("display")).toBe("block");
        expect(termMath?.getAttribute("aria-hidden")).toBe("true");
        expect(termMath?.querySelector("mstyle")?.getAttribute("displaystyle")).toBe("true");
        expect(termMath?.querySelector("mrow")?.namespaceURI).toBe(MATHML_NS);
      }
      expect(aligned?.getAttribute("style")).toBeNull();
    });
  });

  describe("Requirement 5: 稳定区重复渲染场景下，KaTeX 计算次数不再随块边界数量增长", () => {
    it("模拟流式追加块重建 stableEl，唯一公式 KaTeX 计算次数为常数 1", () => {
      const renderSpy = vi.mocked(renderToString);

      const formulaA = "A = \\alpha + 1";
      const formulaB = "B = \\beta + 2";
      const formulaC = "C = \\gamma + 3";

      const stableEl = document.createElement("div");

      stableEl.innerHTML = `
        <p>段落 1</p>
        <div class="biliscript-md-math biliscript-md-math-block" ${MATH_BLOCK_ATTR}="block" data-tex="${formulaA}"></div>
      `;
      hydrateMathPlaceholders(stableEl);
      expect(renderSpy).toHaveBeenCalledTimes(1);

      stableEl.innerHTML = `
        <p>段落 1</p>
        <div class="biliscript-md-math biliscript-md-math-block" ${MATH_BLOCK_ATTR}="block" data-tex="${formulaA}"></div>
        <p>段落 2</p>
        <div class="biliscript-md-math biliscript-md-math-block" ${MATH_BLOCK_ATTR}="block" data-tex="${formulaB}"></div>
      `;
      hydrateMathPlaceholders(stableEl);
      expect(renderSpy).toHaveBeenCalledTimes(2);

      stableEl.innerHTML = `
        <p>段落 1</p>
        <div class="biliscript-md-math biliscript-md-math-block" ${MATH_BLOCK_ATTR}="block" data-tex="${formulaA}"></div>
        <p>段落 2</p>
        <div class="biliscript-md-math biliscript-md-math-block" ${MATH_BLOCK_ATTR}="block" data-tex="${formulaB}"></div>
        <p>段落 3</p>
        <div class="biliscript-md-math biliscript-md-math-block" ${MATH_BLOCK_ATTR}="block" data-tex="${formulaC}"></div>
      `;
      hydrateMathPlaceholders(stableEl);
      expect(renderSpy).toHaveBeenCalledTimes(3);

      stableEl.innerHTML = `
        <p>段落 1</p>
        <div class="biliscript-md-math biliscript-md-math-block" ${MATH_BLOCK_ATTR}="block" data-tex="${formulaA}"></div>
        <p>段落 2</p>
        <div class="biliscript-md-math biliscript-md-math-block" ${MATH_BLOCK_ATTR}="block" data-tex="${formulaB}"></div>
        <p>段落 3</p>
        <div class="biliscript-md-math biliscript-md-math-block" ${MATH_BLOCK_ATTR}="block" data-tex="${formulaC}"></div>
        <p>段落 4（纯文本）</p>
      `;
      hydrateMathPlaceholders(stableEl);
      expect(renderSpy).toHaveBeenCalledTimes(3);
    });
  });
});
