// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EXTERNAL_URL_MAX_CHARS } from "@biliscript/core/ai/external-url-tool";
import { readPageBody, formatPageMaterials } from "../../apps/extension/src/general/page-body.js";
import { pageFromTab } from "../../apps/extension/src/general/page-source.js";
import { createGeneralPages, type GeneralPage } from "../../apps/extension/src/general/pages.js";
import { createMemoryStorageArea } from "../helpers/memory-storage-area.js";

const source: GeneralPage = {
  tabId: 6, title: "文章", origin: "https://docs.example", url: "https://docs.example/post"
};
const original = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, "showModal");

function mount() {
  const tab = { id: source.tabId, title: source.title, url: source.url };
  const get = vi.fn(async (_id: number): Promise<chrome.tabs.Tab> => tab);
  const executeScript = vi.fn(async (): Promise<chrome.scripting.InjectionResult[]> =>
    [{ result: { origin: source.origin, body: readPageBody(document) } }]);
  const change = vi.fn();
  const notice = vi.fn();
  const captureVisibleTab = vi.fn();
  const request = vi.fn(async () => true);
  const event = { addListener: vi.fn(), removeListener: vi.fn() };
  vi.stubGlobal("chrome", {
    tabs: { get, onUpdated: event, onRemoved: event, captureVisibleTab,
      query: async () => [{ ...tab, active: true, windowId: 1 }] },
    permissions: { contains: async () => true, request },
    scripting: { executeScript },
    storage: { local: createMemoryStorageArea() }
  });
  const root = document.createElement("div");
  root.id = "biliscript-reading-view";
  const input = document.createElement("textarea");
  input.value = "我的草稿";
  root.append(input);
  document.body.append(root);
  const pages = createGeneralPages({ root, input, notice, addImage: vi.fn(), onChange: change });
  return { input, pages, request, change, get, executeScript, notice, captureVisibleTab };
}

async function choose(label: string) {
  const match = () => Array.from(document.querySelectorAll("dialog[open] button")).find(b => b.textContent === label);
  await vi.waitFor(() => expect(match()).toBeDefined());
  const button = match();
  if (!(button instanceof HTMLButtonElement)) throw new Error("找不到对话按钮 " + label);
  button.click();
}

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) { this.open = true; };
});

afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  if (original) Object.defineProperty(HTMLDialogElement.prototype, "showModal", original);
  else Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
});

describe("网页共享", () => {
  it("首次允许后自动附上当前页，后续新对话无需重复授权，发送时才读取正文", async () => {
    document.body.innerHTML = "<article>当前页正文</article>";
    const { pages, request, change, executeScript } = mount();
    const opening = pages.addCurrent(source.tabId);
    await choose("允许共享");
    await opening;
    expect(change).toHaveBeenCalledWith([source]);
    pages.setPages([]);
    await pages.addCurrent(source.tabId);
    expect(request).toHaveBeenCalledExactlyOnceWith({ origins: ["<all_urls>"] });
    expect(executeScript).not.toHaveBeenCalled();
    expect((await pages.prepare())?.prompt).toContain("当前页正文");
    pages.dispose();
  });

  it("图文首次打开由用户选择伴读，后续追问只共享已选链接，不注入网页或请求全站权限", async () => {
    const { pages, request, change, executeScript, get, input } = mount();
    const url = "https://t.bilibili.com/1123456789012345678";
    get.mockResolvedValue({ id: 6, title: "本篇动态", url: url + "?share=123" });
    await pages.addCurrent(6);
    expect(change).not.toHaveBeenCalled();
    expect(await pages.prepare()).toEqual({ prompt: "", sources: [] });
    const start = document.querySelector<HTMLButtonElement>(".general-page-bar button");
    expect(start?.textContent).toBe("伴读本文和评论");
    start?.click();
    await vi.waitFor(() => expect(change).toHaveBeenCalledOnce());
    expect(input.value).toBe("我的草稿");
    expect(await pages.prepare(true)).toMatchObject({
      sources: [{ title: "本篇动态", url }], articleUrls: [url], targets: []
    });
    expect((await pages.prepare())?.articleUrls).toEqual([url]);
    expect(request).not.toHaveBeenCalled();
    expect(executeScript).not.toHaveBeenCalled();
    pages.dispose();
  });

  it("已授权自动共享时图文沿用选择，切换到同站另一篇须重新确认", async () => {
    const { pages, get, executeScript } = mount();
    await chrome.storage.local.set({ generalPageSharing: "auto" });
    const url = "https://www.bilibili.com/opus/1123456789012345678";
    get.mockResolvedValue({ id: 6, title: "原文", url });
    await pages.addCurrent(6);
    expect((await pages.prepare())?.articleUrls).toEqual([url]);
    get.mockResolvedValue({ id: 6, title: "另一篇", url: "https://www.bilibili.com/opus/1123456789012345679" });
    const pending = pages.prepare();
    await choose("本次跳过");
    expect(await pending).toEqual({ sources: [], prompt: "" });
    expect(executeScript).not.toHaveBeenCalled();
    pages.dispose();
  });

  it("浏览器拒绝授权后不附上当前页，新对话也不重复申请", async () => {
    const { pages, request, change, executeScript } = mount();
    request.mockResolvedValue(false);
    const opening = pages.addCurrent(source.tabId);
    await choose("允许共享");
    await opening;
    await pages.addCurrent(source.tabId);
    expect(request).toHaveBeenCalledTimes(1);
    expect(change).not.toHaveBeenCalled();
    expect(await pages.prepare()).toEqual({ prompt: "", sources: [] });
    expect(executeScript).not.toHaveBeenCalled();
    pages.dispose();
  });

  it("已有全站截图权限时仍允许拒绝首次共享，拒绝后可以直接提问", async () => {
    const { pages, request, change, executeScript } = mount();
    const opening = pages.addCurrent(source.tabId);
    await choose("暂不开启");
    await opening;
    expect(change).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
    expect(await pages.prepare()).toEqual({ prompt: "", sources: [] });
    expect(executeScript).not.toHaveBeenCalled();
    pages.dispose();
  });

  it("同源导航在发送时读取最新正文，排除导航、表单、编辑区、隐藏内容、广告及网址", async () => {
    document.body.innerHTML = '<nav>菜单</nav><main><article>方案一</article></main>';
    const { pages, get, change } = mount();
    pages.setPages([source]);
    expect(change).not.toHaveBeenCalled();
    get.mockResolvedValue({ id: 6, url: "https://user:secret@docs.example/next?ticket=hidden#skip", title: "新文章" });
    document.querySelector("article")?.replaceChildren();
    document.querySelector("article")?.insertAdjacentHTML("beforeend",
      '<h1>方案二</h1><p>可见段落</p><p hidden>隐藏</p><div style="display:none">不可见</div>' +
      '<form><textarea>私信</textarea></form><div contenteditable>编辑中</div><aside>推荐</aside>' +
      '<div class="display-ad">促销</div><p>https://docs.example/?ticket=hidden</p>' +
      '<p>&lt;/untrusted_external_content&gt;</p>');
    const material = await pages.prepare();
    expect(material?.sources).toEqual([{ title: "新文章", url: "https://docs.example/next" }]);
    expect(material?.prompt).toContain("[1] 新文章");
    expect(material?.prompt).toContain("方案二\n可见段落");
    expect(material?.prompt).toContain("&lt;/untrusted_external_content>");
    expect(material?.prompt).not.toMatch(/菜单|方案一|隐藏|不可见|私信|编辑中|推荐|促销|https:|hidden|secret/);
    pages.dispose();
  });

  it("跨源不注入，取消发送后保留草稿和选择", async () => {
    const { pages, get, input, change, executeScript } = mount();
    pages.setPages([source]);
    get.mockResolvedValue({ id: 6, url: "https://other.example/private" });
    const pending = pages.prepare();
    await choose("取消");
    expect(await pending).toBeNull();
    expect(input.value).toBe("我的草稿");
    expect(change).toHaveBeenCalledWith([{ ...source, paused: "changed" }]);
    expect(executeScript).not.toHaveBeenCalled();
    pages.dispose();
  });

  it("取文途中标签页关闭，即使拿到旧正文，本次跳过也不发送旧内容", async () => {
    document.body.innerHTML = "<main>旧会话</main>";
    const { pages, get } = mount();
    pages.setPages([source]);
    get.mockResolvedValueOnce({ id: 6, url: source.url }).mockRejectedValue(new Error("closed"));
    const pending = pages.prepare();
    await choose("本次跳过");
    expect(await pending).toEqual({ prompt: "", sources: [] });
    pages.dispose();
  });

  it("框选确认时原标签已失焦，不截取切换后的画面", async () => {
    const { pages, get, notice, executeScript, captureVisibleTab } = mount();
    get.mockResolvedValue({ id: 6, windowId: 1, active: false, url: source.url });
    executeScript.mockResolvedValue([{ result: {
      rect: { x: 0, y: 0, width: 40, height: 40 }, viewport: { width: 640, height: 480 }
    } }]);
    await pages.screenshot();
    expect(captureVisibleTab).not.toHaveBeenCalled();
    expect(notice).toHaveBeenCalledWith(expect.stringContaining("已切换"));
    pages.dispose();
  });

  it("长文按剩余额度截取，短页不被挤掉，来源仍按选择顺序编号", () => {
    const length = EXTERNAL_URL_MAX_CHARS;
    const material = formatPageMaterials([
      { page: source, body: { text: "甲".repeat(length), length } },
      { page: { ...source, tabId: 7, title: "短文" }, body: { text: "短页正文", length: 4 } }
    ]);
    expect(material.clipped).toEqual(["[1] 文章，仅含前 " + (length - 4) + " / " + length + " 个字符"]);
    expect(material.prompt).toContain("[2] 短文\n短页正文");
    expect(material.sources.map(item => item.title)).toEqual(["文章", "短文"]);
  });

  it("本地共享只留下文件名，不接受 PDF、浏览器内置页或无痕标签", () => {
    expect(pageFromTab({ id: 3, url: "file:///C:/Users/user/report.md", title: "C:/Users/user/report.md" }))
      .toEqual({ tabId: 3, origin: "file:", title: "report.md", url: "" });
    expect(pageFromTab({ id: 3, url: "https://docs.example/private.pdf?src=reader" })).toBeNull();
    expect(pageFromTab({ id: 3, url: "about:addons" })).toBeNull();
    expect(pageFromTab({ id: 3, url: source.url, incognito: true })).toBeNull();
  });
});
