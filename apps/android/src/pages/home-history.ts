import { dispatch } from "../plugins/reader.js";

interface HistoryItem {
  clipKey: string;
  title: string;
  input: string;
  author: string;
  excerpt: string;
  hasDraft: boolean;
  hasOverview: boolean;
  hasChat: boolean;
}

declare module "../plugins/reader.js" {
  interface Commands {
    listHistory(keyword: string): Promise<HistoryItem[]>;
    deleteHistory(clipKey: string): Promise<void>;
  }
}

export function historySection(open: (input: string) => void) {
  const element = document.createElement("section");
  element.className = "home-history";
  element.innerHTML = `
    <h2>本地历史</h2>
    <form role="search">
      <input type="search" aria-label="搜索本地历史" placeholder="搜索标题、作者、概览或笔记" enterkeyhint="search">
      <button type="submit">搜索</button>
    </form>
    <p role="status">正在读取本地历史…</p>
    <ul></ul>`;
  const input = element.querySelector("input")!;
  const status = element.querySelector("p")!;
  const list = element.querySelector("ul")!;
  let request = 0;

  function row(item: HistoryItem) {
    const li = document.createElement("li");
    const read = document.createElement("button");
    read.textContent = item.title;
    read.onclick = () => open(item.input);
    const byline = document.createElement("small");
    byline.textContent = [item.author, item.hasOverview && "概览", item.hasDraft && "笔记", item.hasChat && "对话"]
      .filter(Boolean).join(" · ");
    read.append(byline);
    if (item.excerpt) {
      const excerpt = document.createElement("span");
      excerpt.textContent = item.excerpt;
      read.append(excerpt);
    }
    const remove = document.createElement("button");
    remove.textContent = "删除";
    remove.setAttribute("aria-label", `删除《${item.title}》的历史记录`);
    remove.onclick = async () => {
      if (!confirm(`删除《${item.title}》的历史记录和缓存？对话和笔记会保留。`)) return;
      remove.disabled = true;
      remove.ariaBusy = "true";
      try {
        await dispatch("deleteHistory", item.clipKey);
        await refresh();
      } catch {
        status.hidden = false;
        status.textContent = "无法删除这条历史记录，请稍后重试。";
      } finally {
        remove.disabled = false;
        remove.ariaBusy = "false";
      }
    };
    li.append(read, remove);
    return li;
  }

  async function refresh() {
    const id = ++request;
    const query = input.value.trim();
    try {
      const items = await dispatch("listHistory", query);
      if (id !== request) return;
      list.replaceChildren(...items.map(row));
      status.hidden = items.length > 0;
      status.textContent = query ? "没有匹配的历史记录。" : "暂无阅读记录。";
    } catch {
      if (id !== request) return;
      status.hidden = false;
      status.textContent = "无法读取本地历史，请点击搜索重试。";
    }
  }
  element.querySelector("form")!.onsubmit = event => {
    event.preventDefault();
    void refresh();
  };
  input.oninput = () => {
    if (!input.value) void refresh();
  };
  return { element, refresh };
}
