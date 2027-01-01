import { parseBvid } from "@biliscript/core/shared/brand";
import { getErrorMessage } from "@biliscript/core/shared/error-helpers";
import { initTextSelect, rebuildCustomSelectOptions, setCustomSelectValue } from "@biliscript/reader/ui/custom-select";
import { renderMarkdown } from "@biliscript/reader/ui/markdown";
import { button, pageLookup } from "./controls.js";
import {
  createTopic, deleteTopic, loadLibrary, loadRecentVideoChats, readLibraryChatMessages, readLibraryItem, searchLibrary,
  toggleFavorite, updateTopicItems, updateVideoMeta, watchVideoChats, type LibraryChatMessage, type LibraryItem,
  type LibrarySnapshot, type RecentVideoChat
} from "./library.js";
import { buildMaterialFile } from "./materials.js";
import { fetchBiliVideoSummary } from "./video-meta.js";

interface LibraryActions {
  openGeneralChat(segmentId: string): void;
  openVideoChat(conversationId: string): void;
  videoChatsChanged?(chats: readonly RecentVideoChat[]): void;
  attach(file: File): void;
  notify(message: string): void;
}

const labels = { video: "视频", note: "笔记", highlight: "高亮", chat: "对话" };
const pageSize = 40;

export function mountLibrary(root: HTMLElement, actions: LibraryActions) {
  const element = pageLookup(root);
  let disposed = false;
  const scope = element<HTMLSelectElement>("scope");
  const kind = element<HTMLSelectElement>("kind");
  const query = element<HTMLInputElement>("query");
  const list = element("entries");
  const results = element("results");
  const summary = element("summary");
  const detail = element<HTMLDialogElement>("detail");
  const cite = element<HTMLButtonElement>("cite");
  const ask = element<HTMLButtonElement>("ask");
  const dialog = element<HTMLDialogElement>("topic-dialog");
  const destination = element<HTMLSelectElement>("destination");
  const destinationField = element("destination-field");
  initTextSelect(scope);
  initTextSelect(kind);
  initTextSelect(destination);
  const name = element<HTMLInputElement>("topic-name");
  const form = element<HTMLFormElement>("topic-form");
  const submit = element<HTMLButtonElement>("submit-topic");
  const clear = element<HTMLButtonElement>("clear");
  const more = element<HTMLButtonElement>("more");
  const removeTopic = element<HTMLButtonElement>("remove-topic");
  const ungroup = element<HTMLButtonElement>("ungroup");
  const selected = new Set<string>();
  const renderedRows = new Map<string, () => void>();
  const pendingMeta = new Map<string, Promise<void>>();
  const requestedMeta = new Set<string>();
  const metaQueue: Array<() => void> = [];
  let activeMetaRequests = 0;
  let data: LibrarySnapshot = { items: [], topics: [], favorites: [] };
  let matches: LibraryItem[] = [];
  let loading = 0;
  let videoRevision = 0;
  let search: AbortController | undefined;
  let debounce: number;
  let preview = 0;

  const currentTopic = () => data.topics.find(item => item.id === scope.value);
  const selection = () => matches.filter(item => selected.has(item.id));

  function errorText(error: unknown) {
    return getErrorMessage(error, "资料读取失败，请刷新资料后重试。");
  }

  function updateSelection() {
    const items = selection();
    element("selection").hidden = !items.length;
    clear.textContent = "取消选择（" + items.length + "）";
    ask.disabled = !items.length || items.some(item => !item.available);
    ungroup.hidden = !currentTopic();
  }

  async function attach(items: LibraryItem[]) {
    ask.disabled = cite.disabled = true;
    try {
      const file = await buildMaterialFile(items);
      if (disposed) return;
      actions.attach(file);
      if (detail.open) detail.close();
      selected.clear();
      render();
    } catch (error) {
      if (detail.open) detail.close();
      actions.notify(errorText(error));
    } finally {
      updateSelection();
      cite.disabled = false;
    }
  }

  function renderChatPreview(container: HTMLElement, messages: LibraryChatMessage[]) {
    container.className = "detail-messages";
    container.replaceChildren(...messages.map(message => {
      const article = document.createElement("article");
      article.className = "detail-message";
      const role = document.createElement("div");
      role.className = "detail-role";
      role.textContent = message.role === "user" ? "用户" : "助手";
      const body = document.createElement("div");
      if (message.role === "assistant") {
        body.className = "markdown-body";
        body.innerHTML = renderMarkdown(message.text, { dropHeadingAdjacentHr: true });
      } else {
        body.className = "detail-message-plain";
        body.textContent = message.text;
      }
      article.append(role, body);
      return article;
    }));
  }

  function openDetail(item: LibraryItem) {
    const id = ++preview;
    const title = element("detail-title");
    title.textContent = item.title;
    title.title = item.title;
    const source = element<HTMLAnchorElement>("source");
    source.hidden = !item.url;
    if (item.url) source.href = item.url;
    else source.removeAttribute("href");
    const text = element("text");
    text.className = "detail-plain";
    text.textContent = "正在读取…";
    text.scrollTop = 0;
    cite.disabled = true;
    cite.onclick = () => void attach([item]);
    detail.showModal();
    const showError = (error: unknown) => {
      if (id !== preview) return;
      text.className = "detail-plain";
      text.textContent = errorText(error);
    };
    if (item.kind === "chat") {
      void readLibraryChatMessages(item).then(messages => {
        if (id !== preview) return;
        renderChatPreview(text, messages);
        cite.disabled = false;
      }, showError);
      return;
    }
    void readLibraryItem(item).then(body => {
      if (id !== preview) return;
      if (item.kind === "note") {
        text.className = "markdown-body";
        text.innerHTML = renderMarkdown(body, { dropHeadingAdjacentHr: true });
      } else {
        text.className = "detail-plain";
        text.textContent = body;
      }
      cite.disabled = false;
    }, showError);
  }

  function pumpMetaQueue() {
    while (activeMetaRequests < 3 && metaQueue.length) {
      activeMetaRequests += 1;
      metaQueue.shift()?.();
    }
  }

  function requestVideoMeta(bvid: string): Promise<void> {
    const pending = pendingMeta.get(bvid);
    if (pending) return pending;
    if (requestedMeta.has(bvid)) return Promise.resolve();
    requestedMeta.add(bvid);
    const task = new Promise<void>(resolve => {
      metaQueue.push(() => {
        void fetchBiliVideoSummary(bvid).then(meta => {
          if (!meta || disposed) return;
          for (const item of data.items) {
            if (item.kind !== "video" || item.source.ref.site !== "bilibili" || item.source.ref.bvid !== bvid) continue;
            if (!item.metaMissing && item.coverUrl) continue;
            void updateVideoMeta(item, meta).then(() => renderedRows.get(item.id)?.(), () => {});
          }
        }).finally(() => {
          activeMetaRequests -= 1;
          pendingMeta.delete(bvid);
          resolve();
          pumpMetaQueue();
        });
      });
      pumpMetaQueue();
    });
    pendingMeta.set(bvid, task);
    return task;
  }

  function fillMissingMeta(items: LibraryItem[]) {
    const seen = new Set<string>();
    for (const item of items) {
      if (item.kind !== "video" || !item.metaMissing || item.source.ref.site !== "bilibili") continue;
      const bvid = parseBvid(item.source.ref.bvid);
      if (!bvid || seen.has(bvid)) continue;
      seen.add(bvid);
      void requestVideoMeta(bvid);
    }
  }

  function openItem(item: LibraryItem) {
    if (item.kind !== "chat") return openDetail(item);
    if (item.segmentId) return actions.openGeneralChat(item.segmentId);
    actions.openVideoChat(item.conversationId);
  }

  function row(item: LibraryItem, saved: boolean) {
    const li = document.createElement("li");
    const check = document.createElement("input");
    check.type = "checkbox";
    check.checked = selected.has(item.id);
    check.onchange = () => {
      if (check.checked) selected.add(item.id);
      else selected.delete(item.id);
      updateSelection();
    };
    const title = button("", () => openItem(item));
    title.className = "item";
    const cover = document.createElement("span");
    cover.className = "item-cover";
    const coverImage = document.createElement("img");
    coverImage.alt = "";
    coverImage.loading = "lazy";
    coverImage.decoding = "async";
    coverImage.referrerPolicy = "no-referrer";
    coverImage.addEventListener("error", () => { coverImage.hidden = true; });
    cover.append(coverImage);
    const body = document.createElement("span");
    body.className = "item-text";
    const heading = document.createElement("strong");
    const caption = document.createElement("span");
    body.append(heading, caption);
    title.append(cover, body);
    const save = button(saved ? "已收藏" : "收藏", () => {
      save.disabled = true;
      void toggleFavorite(item).then(refresh, error => {
        save.disabled = false;
        actions.notify(errorText(error));
      });
    });
    save.setAttribute("aria-pressed", String(saved));
    const paint = () => {
      heading.textContent = item.title;
      caption.textContent = [
        labels[item.kind], item.detail, item.available ? "" : "本机无正文",
        item.updatedAt ? new Date(item.updatedAt).toLocaleDateString() : ""
      ].filter(Boolean).join(" · ");
      check.setAttribute("aria-label", "选择 " + item.title);
      save.setAttribute("aria-label", (saved ? "取消收藏 " : "收藏 ") + item.title);
      if (item.coverUrl) {
        if (coverImage.getAttribute("src") !== item.coverUrl) coverImage.src = item.coverUrl;
        coverImage.hidden = false;
      } else {
        coverImage.hidden = true;
        coverImage.removeAttribute("src");
      }
    };
    paint();
    renderedRows.set(item.id, paint);
    li.append(check, title);
    if (item.kind === "chat" && item.segmentId) {
      const details = button("详情", () => openDetail(item));
      details.setAttribute("aria-label", "查看详情 " + item.title);
      li.append(details);
    }
    li.append(save);
    return li;
  }

  function appendRows() {
    const saved = new Set(data.favorites);
    const from = list.childElementCount;
    const next = matches.slice(from, from + pageSize);
    for (const item of next) list.append(row(item, saved.has(item.id)));
    more.hidden = list.childElementCount >= matches.length;
    fillMissingMeta(next);
  }

  function render() {
    if (disposed) return;
    clearTimeout(debounce);
    search?.abort();
    const controller = new AbortController();
    search = controller;
    const topic = currentTopic();
    removeTopic.hidden = !topic;
    const subset = scope.value === "saved" ? data.favorites : topic?.itemIds;
    const keys = subset && new Set(subset);
    const hasQuery = Boolean(query.value.trim());
    const isGeneralSegment = (item: LibraryItem) => item.kind === "chat" && Boolean(item.segmentId);
    const items = data.items.filter(item => {
      if (keys && !keys.has(item.id)) return false;
      if (kind.value === "general") return isGeneralSegment(item);
      if (kind.value === "chat") return item.kind === "chat" && !item.segmentId;
      if (kind.value) return item.kind === kind.value;
      if (!keys && !hasQuery && isGeneralSegment(item)) return false;
      return true;
    });
    matches = [];
    updateSelection();
    renderedRows.clear();
    list.replaceChildren();
    more.hidden = true;
    summary.textContent = "正在查找…";
    async function run() {
      try {
        const found = query.value.trim() ? await searchLibrary(items, query.value, controller.signal) : items;
        if (controller.signal.aborted) return;
        matches = found;
        const keys = new Set(matches.map(item => item.id));
        for (const key of selected) if (!keys.has(key)) selected.delete(key);
        updateSelection();
        summary.textContent = found.length ? found.length + " 项资料" :
          query.value.trim() || kind.value ? "没有匹配的资料，请更换关键词或类型。" :
          topic ? "从我的资料勾选内容，选择「加入专题」。" :
          scope.value === "saved" ? "收藏的资料会显示在这里。" : "阅读视频、添加高亮或开始对话后，可在这里找回资料。";
        appendRows();
      } catch (error) {
        if (!controller.signal.aborted) summary.textContent = errorText(error);
      }
    }
    if (query.value.trim()) debounce = window.setTimeout(() => void run(), 180);
    else void run();
  }

  function setScope(id: string) {
    query.value = "";
    setCustomSelectValue(kind, "");
    setCustomSelectValue(scope, id);
    results.scrollTop = 0;
    render();
  }

  async function refresh() {
    if (disposed) return;
    const id = ++loading;
    const revision = ++videoRevision;
    try {
      const snapshot = await loadLibrary();
      if (id !== loading) return;
      const previous = scope.value;
      data = snapshot;
      scope.replaceChildren(new Option("全部资料", ""), new Option("已收藏", "saved"),
        ...data.topics.map(topic => new Option(topic.name, topic.id)));
      if (previous === "saved" || data.topics.some(topic => topic.id === previous)) scope.value = previous;
      rebuildCustomSelectOptions(scope);
      const videoSessions = data.items.filter(
        (item): item is Extract<LibraryItem, { kind: "chat" }> => item.kind === "chat" && !item.segmentId
      );
      if (revision === videoRevision) actions.videoChatsChanged?.(videoSessions);
      render();
    } catch (error) {
      if (id !== loading) return;
      summary.textContent = errorText(error);
      actions.notify(summary.textContent);
    }
  }

  function openTopic(mode: "new" | "add" | "delete") {
    const topic = currentTopic();
    const deleting = mode === "delete";
    const ids = mode === "add" ? [...selected] : [];
    const choices = data.topics.filter(other => other.id !== topic?.id);
    const description = element("topic-description");
    element("topic-title").textContent = deleting ? "删除「" + topic?.name + "」" : mode === "new" ? "新建专题" : "加入专题";
    description.textContent = deleting ? "仅删除专题，保留原始资料。" : ids.length ? "已选择 " + ids.length + " 项资料" : "";
    destination.replaceChildren(...choices.map(other => new Option(other.name, other.id)), new Option("新建专题", ""));
    rebuildCustomSelectOptions(destination);
    destinationField.hidden = mode !== "add" || !choices.length;
    const syncName = () => {
      name.disabled = name.hidden = deleting || (!destinationField.hidden && !!destination.value);
    };
    destination.onchange = syncName;
    name.value = "";
    syncName();
    form.onsubmit = async event => {
      event.preventDefault();
      submit.disabled = true;
      try {
        if (deleting && topic) await deleteTopic(topic.id);
        else if (name.disabled) await updateTopicItems(destination.value, ids, "add");
        else await createTopic(name.value, ids);
        dialog.close();
        await refresh();
        if (!deleting) {
          const added = name.disabled ? destination.value : data.topics.find(t => t.name === name.value.trim())?.id;
          if (added) setScope(added);
        }
      } catch (error) {
        description.textContent = errorText(error);
      } finally {
        submit.disabled = false;
      }
    };
    dialog.showModal();
    if (!name.hidden) name.focus();
    else if (!destinationField.hidden) destinationField.querySelector("button")?.focus();
  }

  scope.onchange = () => setScope(scope.value);
  query.oninput = kind.onchange = render;
  clear.onclick = () => {
    for (const check of list.querySelectorAll<HTMLInputElement>("input:checked")) check.checked = false;
    selected.clear();
    updateSelection();
  };
  more.onclick = appendRows;
  ask.onclick = () => void attach(selection());
  element("group").onclick = () => openTopic("add");
  element("create").onclick = () => openTopic("new");
  removeTopic.onclick = () => openTopic("delete");
  ungroup.onclick = () => {
    const topic = currentTopic();
    if (!topic) return;
    void updateTopicItems(topic.id, [...selected], "remove").then(refresh, error => actions.notify(errorText(error)));
  };
  element("refresh").onclick = () => void refresh();
  async function refreshChats() {
    const revision = ++videoRevision;
    try {
      const chats = await loadRecentVideoChats();
      if (revision === videoRevision) actions.videoChatsChanged?.(chats);
      return chats;
    } catch (error) {
      if (revision === videoRevision) actions.notify(errorText(error));
      return undefined;
    }
  }
  const stopWatching = actions.videoChatsChanged && watchVideoChats(refreshChats);
  if (actions.videoChatsChanged) void refreshChats();
  return {
    refresh,
    dispose() {
      disposed = true;
      loading++;
      videoRevision++;
      preview++;
      stopWatching?.();
      clearTimeout(debounce);
      search?.abort();
      metaQueue.length = 0;
      renderedRows.clear();
      detail.close();
      dialog.close();
    },
    async openConversation(conversationId: string) {
      const chats = await refreshChats();
      if (disposed || !chats) return;
      if (chats.some(chat => chat.conversationId === conversationId)) actions.openVideoChat(conversationId);
      else actions.notify("没有找到对应的总结，请在我的资料中检查对话记录。");
    }
  };
}
