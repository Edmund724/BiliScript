import { fetchBiliArticle, parseBiliArticleTarget, type BiliArticle } from "@biliscript/core/bilibili/article";
import type { GeneralPageAnchor } from "@biliscript/core/ai/conversation-types";
import { normalizeGeneralPageAnchor } from "@biliscript/core/ai/general-stream";
import { escapeCommunityContextText } from "@biliscript/core/shared/community-context";
import { formatCommunityCommentsForPrompt } from "@biliscript/core/shared/community-prompt";
import { isRecord } from "@biliscript/core/shared/record";
import { renderUiIcon } from "@biliscript/reader/ui/icon-registry";
import { contentFetchJson } from "../bilibili/content-transport.js";
import { detectActiveAtMentionQuery, stripAtMentionToken } from "../chat/at-mentions.js";
import { ALL_URLS_MATCH_PATTERN } from "../core/host-permissions.js";
import { formatPageMaterials } from "./page-body.js";
import { capturePageRegion, PageCaptureError } from "./page-capture.js";
import { automaticSharingOption, button, choose, pickPages } from "./page-dialog.js";
import {
  PAGE_COUNT_LIMIT, SHARING_KEY, articleKey, matchesPage, pageFromTab, withoutUrls, type GeneralPage, type PageText
} from "./page-source.js";

export type { GeneralPage };

export interface GeneralPageOptions {
  manualOnly?: boolean;
  pickCollection?: (source: "folders" | "watchlater", token: ReturnType<typeof detectActiveAtMentionQuery>) => void;
  root: HTMLElement;
  input: HTMLTextAreaElement;
  notice: (message: string) => void;
  onChange?: (pages: GeneralPage[]) => void;
  addImage: (file: File) => void;
}

const ALL_SITES = { origins: [ALL_URLS_MATCH_PATTERN] };
const NO_ACCESS = "无法读取，请在目标页点击扩展图标临时授权，或在「+ → @ 网页」开启自动共享";
const CHANGED = "网页已跳转，请在「+ → @ 网页」重新选择";
const CLOSED = "标签页已关闭，请移除或重新选择";
const FILE_ACCESS = "请在浏览器的扩展权限中开启本地文件访问，再重新选择文件";

async function sharingMode() {
  const mode = (await chrome.storage.local.get(SHARING_KEY))[SHARING_KEY];
  if (mode !== "auto") return mode === "manual" ? "manual" : "prompt";
  if (await chrome.permissions.contains(ALL_SITES)) return "auto";
  await chrome.storage.local.set({ [SHARING_KEY]: "manual" });
  return "manual";
}

type ReadResult = { page: GeneralPage; body: PageText; browserUrl?: string; resolvedArticle?: string } | { error: string };

function articleBody(article: BiliArticle): PageText {
  const text = [
    escapeCommunityContextText(withoutUrls([
      article.title, article.author && "作者 " + article.author, article.text
    ].filter(Boolean).join("\n"))),
    article.images.length ? "配图\n" + article.images.join("\n") : "",
    article.commentsError ? "未能读取该图文的评论。" : "",
    withoutUrls(formatCommunityCommentsForPrompt(article.comments))
  ].filter(Boolean).join("\n");
  return { text, length: text.length };
}

export function createGeneralPages({ root, input, notice, onChange, addImage, pickCollection, manualOnly }: GeneralPageOptions) {
  let pages: GeneralPage[] = [];
  const paused = new Map<number, string>();
  let localPaths = new Map<number, string>();
  let view = new AbortController();
  let picking = false;
  let capturing = false;
  let currentTab = 0;
  let article: GeneralPage | null = null;
  let browserLocked = false;
  let followedTabId: number | null = null;

  const bar = document.createElement("div");
  bar.className = "general-page-bar";
  root.append(bar);

  function openPicker() {
    void pick(null);
  }

  async function startReading(target: GeneralPage) {
    const { signal } = view;
    const latest = await chrome.tabs.get(target.tabId).catch(() => null);
    if (signal.aborted) return;
    if (target.tabId !== currentTab || !latest?.active || latest.pendingUrl || !matchesPage(target, latest, undefined)) {
      notice("当前图文已变化，请重新选择。");
      return;
    }
    paused.delete(target.tabId);
    commit([...pages.filter(item => item.tabId !== target.tabId), target]);
    input.focus();
  }

  function draw() {
    bar.replaceChildren();
    const candidate = article;
    if (candidate && pages.length < PAGE_COUNT_LIMIT &&
        !pages.some(page => page.tabId === candidate.tabId && !paused.has(page.tabId))) {
      const chip = document.createElement("span");
      chip.className = "general-page-chip";
      const start = button("伴读本文和评论", "general-page-label", () => void startReading(candidate));
      start.title = "发送消息时附上这篇 B 站图文的正文、配图链接和评论";
      chip.append(start);
      bar.append(chip);
    }
    for (const page of pages) {
      const chip = document.createElement("span");
      chip.className = "general-page-chip";
      const reason = paused.get(page.tabId);
      const prefix = parseBiliArticleTarget(page.url) ? "图文和评论 · " : "";
      const label = button((reason ? "已暂停 · " : prefix) + page.title, "general-page-label", openPicker);
      label.title = [page.title, page.url, reason].filter(Boolean).join("\n");
      const remove = button("", "general-page-remove", () => {
        if (page.tabId === followedTabId) followedTabId = null;
        commit(pages.filter(item => item !== page));
        input.focus();
      });
      remove.setAttribute("aria-label", "移除网页 " + page.title);
      remove.innerHTML = renderUiIcon("close", { size: 12 });
      chip.append(label, remove);
      bar.append(chip);
    }
  }

  function setPages(next: GeneralPage[], keepPaused = false) {
    view.abort();
    view = new AbortController();
    pages = next.slice(0, PAGE_COUNT_LIMIT);
    if (!keepPaused) paused.clear();
    for (const id of paused.keys()) {
      if (!pages.some(page => page.tabId === id)) paused.delete(id);
    }
    for (const id of localPaths.keys()) {
      if (!pages.some(page => page.tabId === id && page.origin === "file:")) localPaths.delete(id);
    }
    for (const page of pages) {
      if (page.paused) paused.set(page.tabId, page.paused === "closed" ? CLOSED : CHANGED);
      else if (page.origin === "file:" && !localPaths.has(page.tabId)) paused.set(page.tabId, "请重新选择本地文件");
    }
    draw();
  }

  function commit(next: GeneralPage[]) {
    const changed = next.length !== pages.length || next.some((p, i) =>
      pages[i]?.tabId !== p.tabId || pages[i]?.title !== p.title || pages[i]?.url !== p.url ||
      pages[i]?.paused !== p.paused);
    setPages(next, true);
    if (changed) onChange?.([...pages]);
  }

  function update(tabId: number, tab?: chrome.tabs.Tab) {
    const page = pages.find(item => item.tabId === tabId);
    if (!page) return;
    const isAutoFollowedWebPage =
      tabId === followedTabId && !browserLocked && !parseBiliArticleTarget(page.url);
    if (isAutoFollowedWebPage) {
      if (!tab) {
        followedTabId = null;
        paused.delete(tabId);
        commit(pages.filter(item => item !== page));
        return;
      }
      const latest = pageFromTab(tab);
      if (!latest || latest.origin === "file:" || parseBiliArticleTarget(latest.url)) {
        followedTabId = null;
        paused.delete(tabId);
        commit(pages.filter(item => item !== page));
        return;
      }
      if (latest.title !== page.title || latest.url !== page.url || page.paused) {
        paused.delete(tabId);
        commit(pages.map(item => item === page ? latest : item));
      }
      return;
    }
    if (paused.has(tabId)) return;
    if (!tab || !matchesPage(page, tab, localPaths.get(tabId))) {
      paused.set(tabId, tab ? CHANGED : CLOSED);
      pages = pages.map(item => item === page ? { ...page, paused: tab ? "changed" : "closed" } : item);
      draw();
      onChange?.([...pages]);
      return;
    }
    const latest = pageFromTab(tab);
    if (latest && (latest.title !== page.title || latest.url !== page.url)) {
      pages = pages.map(item => item === page ? latest : item);
      draw();
      onChange?.([...pages]);
    }
  }

  async function askSharing(signal: AbortSignal, allowOnce: boolean) {
    const option = allowOnce ? automaticSharingOption(true) : undefined;
    const answer = await choose(root, signal, allowOnce ? "允许共享网页内容？" : "允许新对话自动共享当前页？",
      "发送消息时，所选网页的标题和正文会发给当前模型。自动共享需要所有网站访问权限。" +
        (allowOnce ? "取消勾选可仅在本次对话中共享。" : ""),
      [{
        label: "允许共享",
        run: () => option && !option.toggle.checked ? "once" :
          chrome.permissions.request(ALL_SITES).then(granted => granted ? "auto" : "denied", () => "denied")
      }], "暂不开启", option?.label);
    if (signal.aborted) return false;
    await chrome.storage.local.set({ [SHARING_KEY]: answer === "auto" ? "auto" : "manual" });
    if (answer === "denied") notice("未开启自动共享。可在目标页点击扩展图标临时授权，再用 @ 选择。");
    return answer === "auto" || answer === "once";
  }

  function offerArticle(tab?: chrome.tabs.Tab) {
    const page = tab?.active && pageFromTab(tab);
    const next = page && parseBiliArticleTarget(page.url) ? page : null;
    if (article?.tabId === next?.tabId && article?.url === next?.url && article?.title === next?.title) return;
    article = next;
    draw();
  }

  async function followTab(tabId: number, promptIfUnset = false) {
    if (tabId !== currentTab) offerArticle();
    currentTab = tabId;
    const { signal } = view;
    const tab = await chrome.tabs.get(tabId).catch(() => undefined);
    if (signal.aborted || tabId !== currentTab) return;
    offerArticle(tab);
    if (browserLocked) return;
    const page = tab && pageFromTab(tab);
    const mode = await sharingMode();
    if (signal.aborted || tabId !== currentTab) return;
    if (mode === "manual") return;
    if (mode === "prompt") {
      if (!promptIfUnset || !page || page.origin === "file:" || article || pages.length) return;
      if (!await askSharing(signal, true)) return;
      if (signal.aborted || tabId !== currentTab || browserLocked) return;
    }
    const pinned = followedTabId === null ? pages : pages.filter(item => item.tabId !== followedTabId);
    if (!page || page.origin === "file:") {
      followedTabId = null;
      if (pinned.length !== pages.length) commit(pinned);
      return;
    }
    const latest = await chrome.tabs.get(tabId).catch(() => null);
    if (!latest || signal.aborted || tabId !== currentTab || browserLocked) return;
    const fresh = pageFromTab(latest);
    if (!fresh || fresh.origin === "file:") {
      followedTabId = null;
      if (pinned.length !== pages.length) commit(pinned);
      return;
    }
    if (pinned.some(item => item.tabId === fresh.tabId)) {
      followedTabId = null;
      if (pinned.length !== pages.length) commit(pinned);
      return;
    }
    if (pinned.length >= PAGE_COUNT_LIMIT) return;
    followedTabId = fresh.tabId;
    commit([fresh, ...pinned]);
  }

  function addCurrent(tabId: number, offerOnly = false) {
    return followTab(tabId, !offerOnly);
  }

  function setBrowserLocked(locked: boolean) {
    if (browserLocked === locked) return;
    browserLocked = locked;
    if (!locked && currentTab) {
      void followTab(currentTab, false);
    }
  }

  function getPrimaryPageAnchor(): GeneralPageAnchor | undefined {
    const primary = (followedTabId !== null
      ? pages.find(item => item.tabId === followedTabId && !paused.has(item.tabId))
      : undefined) ?? pages.find(item => !paused.has(item.tabId));
    if (!primary) return undefined;
    return normalizeGeneralPageAnchor({ url: primary.url, title: primary.title, origin: primary.origin });
  }

  async function pick(token: ReturnType<typeof detectActiveAtMentionQuery>) {
    const { signal } = view;
    if (signal.aborted || picking) return;
    picking = true;
    const original = input.value;
    try {
      const picked = await pickPages({
        root, signal,
        collections: !!pickCollection,
        chosen: pages.filter(p => !paused.has(p.tabId)),
        query: token?.query ?? "",
        automatic: manualOnly ? undefined : await sharingMode() !== "manual",
        async setAutomatic(active) {
          if (active) return askSharing(signal, false);
          await chrome.storage.local.set({ [SHARING_KEY]: "manual" });
          return false;
        }
      });
      if (!picked || signal.aborted) return;
      if (typeof picked === "string") {
        pickCollection?.(picked, input.value === original ? token : null);
        return;
      }
      const next = picked.pages;
      if (!manualOnly && next.length && await sharingMode() === "prompt" && !await askSharing(signal, true)) return;
      const available = await Promise.all(next.map(page => chrome.tabs.get(page.tabId).catch(() => null)));
      if (signal.aborted) return;
      const material: GeneralPage[] = [];
      for (const page of next) {
        const tab = available.find(t => t?.id === page.tabId);
        const current = tab && pageFromTab(tab);
        if (!tab || !current || !matchesPage(page, tab, picked.files.get(page.tabId))) {
          notice("所选标签页已变化，请重新选择。");
          return;
        }
        material.push(current);
      }
      if (token && input.value === original && material.length) {
        const stripped = stripAtMentionToken(original, token.triggerStart, token.triggerEnd);
        input.value = stripped.value;
        input.setSelectionRange(stripped.caret, stripped.caret);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }
      paused.clear();
      followedTabId = null;
      localPaths = picked.files;
      commit(material);
    } catch {
      if (!signal.aborted) notice("无法获取网页列表，请重新打开侧栏后重试。");
    } finally {
      picking = false;
      input.focus({ preventScroll: true });
    }
  }

  async function read(page: GeneralPage, signal: AbortSignal, shared: Set<string>): Promise<ReadResult> {
    const reason = paused.get(page.tabId);
    if (reason) return { error: reason };
    const tab = await chrome.tabs.get(page.tabId).catch(() => null);
    if (signal.aborted) return { error: CHANGED };
    update(page.tabId, tab ?? undefined);
    if (!tab?.url) return { error: CLOSED };
    if (!matchesPage(page, tab, localPaths.get(page.tabId))) return { error: CHANGED };
    if (tab.pendingUrl || tab.discarded || tab.status === "loading") return { error: "请打开标签页并等待加载完成" };
    const target = parseBiliArticleTarget(page.url);
    let body: PageText;
    let resolvedArticle: string | undefined;
    if (target) {
      const result = await fetchBiliArticle(contentFetchJson, target, { signal }, next => {
        shared.add(articleKey(next));
      }).catch(() => null);
      if (!result) return { error: "未能读取 B 站图文，请检查原文是否可访问后重试" };
      body = articleBody(result);
      resolvedArticle = articleKey(result);
    } else {
      if (page.origin === "file:" && !await chrome.extension.isAllowedFileSchemeAccess()) return { error: FILE_ACCESS };
      if (signal.aborted) return { error: CHANGED };
      const [hit] = await chrome.scripting.executeScript({
        target: { tabId: page.tabId }, files: ["general/page-extract.js"]
      }).catch(() => []);
      if (!isRecord(hit?.result)) return { error: NO_ACCESS };
      if (hit.result.origin !== page.origin) return { error: CHANGED };
      const extracted = hit.result.body;
      if (!isRecord(extracted) || typeof extracted.text !== "string" || !extracted.text || typeof extracted.length !== "number") {
        return { error: "没有可读取的正文，请改用框选截图或粘贴文字" };
      }
      body = { text: extracted.text, length: extracted.length };
    }
    if (signal.aborted) return { error: CHANGED };
    const latest = await chrome.tabs.get(page.tabId).catch(() => null);
    const current = latest && pageFromTab(latest);
    if (signal.aborted || paused.has(page.tabId) || !latest || !current || latest.pendingUrl || latest.url !== tab.url) {
      return { error: CHANGED };
    }
    update(page.tabId, latest);
    if (resolvedArticle) return { page: current, body, resolvedArticle };
    return { page: current, body, ...(current.url ? { browserUrl: tab.url } : {}) };
  }

  async function prepare(browser = false, links: readonly string[] = []) {
    const { signal } = view;
    const shared = new Set<string>();
    while (!signal.aborted) {
      const selection = new Map<number | string, GeneralPage>();
      for (const page of pages) {
        const target = parseBiliArticleTarget(page.url);
        const article = target && articleKey(target);
        if (article) shared.add(article);
        const key = article && !paused.has(page.tabId) ? article : page.tabId;
        const previous = selection.get(key);
        if (!previous || (previous.origin !== page.origin && target?.url.startsWith("https://t.bilibili.com/"))) {
          selection.set(key, page);
        }
      }
      const selected = [...selection.values()];
      const results = await Promise.all(selected.map(page => read(page, signal, shared)));
      if (signal.aborted) return null;
      const failures = results.flatMap((result, i) =>
        "error" in result ? [selected[i]?.title + " · " + result.error] : []);
      if (failures.length) {
        const answer = await choose(root, signal, "以下网页无法附上", failures.join("\n"), [
          { label: "本次跳过", run: () => "skip" },
          { label: "重试", run: () => "retry" }
        ]);
        if (!answer || signal.aborted) return null;
        if (answer === "retry") continue;
      }
      const resolved = new Set<string>();
      const materials = results.flatMap(result => {
        if ("error" in result) return [];
        if (result.resolvedArticle) {
          if (resolved.has(result.resolvedArticle)) return [];
          resolved.add(result.resolvedArticle);
        }
        return [result];
      });
      const { prompt, sources, clipped } = formatPageMaterials(materials);
      if (clipped.length && !await choose(root, signal, "正文过长，将截取部分内容", clipped.join("\n"), [
        { label: "按此范围发送", run: () => "send" }
      ])) return null;
      if (signal.aborted) return null;
      if (results.some(r => "body" in r && paused.has(r.page.tabId))) continue;
      const targets = results.flatMap(result => "browserUrl" in result && result.browserUrl
        ? [{ ...result.page, url: result.browserUrl }] : []);
      const remainingLinks = links.filter(link => {
        const target = parseBiliArticleTarget(link);
        return !target || !shared.has(articleKey(target));
      });
      return {
        prompt, sources,
        ...(links.length ? { links: remainingLinks } : {}),
        ...(remainingLinks.length && shared.size ? { excludedBiliArticles: [...shared] } : {}),
        ...(browser ? { targets } : {})
      };
    }
    return null;
  }

  async function screenshot() {
    const { signal } = view;
    if (capturing || signal.aborted) return;
    capturing = true;
    try {
      const file = await capturePageRegion(signal);
      if (file && !signal.aborted) addImage(file);
    } catch (error) {
      if (!signal.aborted) notice(error instanceof PageCaptureError
        ? error.message : "截图失败，请在当前页点击扩展图标授权后重试。");
    } finally {
      capturing = false;
    }
  }

  const onUpdated = (id: number, change: { title?: string; status?: string; url?: string }, tab: chrome.tabs.Tab) => {
    if (change.url || change.title !== undefined || change.status === "complete") {
      if (id === currentTab) offerArticle(tab);
      update(id, tab);
    }
  };
  const onRemoved = (id: number) => {
    if (id === currentTab) offerArticle();
    update(id);
  };
  const onInput = (event: Event) => {
    if (event instanceof InputEvent && event.isComposing) return;
    const token = detectActiveAtMentionQuery(input.value, input.selectionStart);
    if (token) void pick(token);
  };
  if (!manualOnly) input.addEventListener("input", onInput);
  chrome.tabs.onUpdated.addListener(onUpdated);
  chrome.tabs.onRemoved.addListener(onRemoved);
  draw();
  return {
    setPages: (next: GeneralPage[]) => {
      if (!next.length) followedTabId = null;
      setPages(next);
    },
    addCurrent,
    followTab,
    setBrowserLocked,
    getPrimaryPageAnchor,
    selectionKey: () => JSON.stringify(pages.map(page => [
      page.tabId, localPaths.get(page.tabId) ?? page.url, paused.has(page.tabId)
    ])),
    prepare,
    screenshot,
    openPicker,
    dispose() {
      view.abort();
      input.removeEventListener("input", onInput);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      chrome.tabs.onRemoved.removeListener(onRemoved);
      bar.remove();
      localPaths.clear();
    }
  };
}
