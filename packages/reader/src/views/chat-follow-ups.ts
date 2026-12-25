import type { ChatFollowUpItem, ChatFollowUps, ChatFollowUpState } from "../chat/send-options.js";
import { resolveCreationDocument } from "../shared/cross-doc.js";
import { renderUiIcon, type UiIconName } from "../ui/icon-registry.js";

const LABEL = { queue: "排队", steer: "立即发送" } as const;

export function bindChatFollowUps(
  card: Element,
  sendBtn: HTMLButtonElement,
  queue: ChatFollowUps,
  send: (reverse: boolean) => void,
  signal: AbortSignal | undefined
): (visible: boolean, disabled: boolean) => void {
  const doc = resolveCreationDocument(card);
  function button(label: string, action: () => void, icon?: UiIconName) {
    const btn = doc.createElement("button");
    btn.type = "button";
    if (icon) {
      btn.innerHTML = renderUiIcon(icon, { size: 24 });
      btn.setAttribute("aria-label", label);
      btn.title = label;
    } else {
      btn.textContent = label;
    }
    btn.addEventListener("click", action);
    return btn;
  }

  const actions = doc.createElement("div");
  actions.className = "chat-follow-up-actions";
  actions.hidden = true;
  const reverse = button("", () => send(true));
  reverse.setAttribute("aria-keyshortcuts", "Control+Shift+Enter Meta+Shift+Enter");
  const primary = button("", () => send(false));
  actions.append(reverse, primary);
  sendBtn.before(actions);

  const panel = doc.createElement("section");
  panel.className = "chat-follow-ups";
  panel.setAttribute("aria-label", "待发消息");
  const header = doc.createElement("div");
  const status = doc.createElement("span");
  status.setAttribute("role", "status");
  const resume = button("继续发送", () => queue.resume());
  header.append(status, resume);
  const list = doc.createElement("ol");
  panel.append(header, list);
  card.prepend(panel);

  function createRow(id: string) {
    const row = doc.createElement("li");
    const summary = doc.createElement("div");
    const text = doc.createElement("span");
    const detail = doc.createElement("small");
    summary.append(text, detail);
    const steer = button("立即发送", () => queue.steer(id));
    const edit = button("编辑待发消息", () => queue.edit(id), "pencil");
    const remove = button("删除待发消息", () => queue.remove(id), "trash");
    const editor = doc.createElement("textarea");
    editor.setAttribute("aria-label", "编辑待发消息");
    editor.rows = 2;
    const save = button("保存", () => queue.save(id, editor.value));
    const cancel = button("取消", () => queue.cancelEdit(id));
    editor.addEventListener("keydown", (event) => {
      if (event.isComposing || event.keyCode === 229 || event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      queue.cancelEdit(id);
    });
    row.append(summary, steer, edit, remove);
    function sync(item: ChatFollowUpItem) {
      const editing = editor.parentNode === row;
      if (item.editing && !editing) {
        editor.value = item.text;
        row.replaceChildren(editor, cancel, save);
        editor.focus();
      }
      if (item.editing) return;
      text.textContent = item.text;
      text.title = item.text;
      detail.textContent = [item.mode === "steer" ? "优先发送" : "", item.detail].filter(Boolean).join(" · ");
      detail.hidden = !detail.textContent;
      steer.hidden = item.mode === "steer";
      if (editing) {
        const active = row.contains(row.ownerDocument.activeElement);
        row.replaceChildren(summary, steer, edit, remove);
        if (active) edit.focus();
      }
    }
    return { row, sync };
  }

  const rows = new Map<string, ReturnType<typeof createRow>>();
  function syncState({ items, paused, mode }: ChatFollowUpState) {
    primary.textContent = LABEL[mode];
    reverse.textContent = mode === "queue" ? LABEL.steer : LABEL.queue;
    reverse.title = `${reverse.textContent}（Ctrl / ⌘ + Shift + Enter）`;
    panel.hidden = !items.length;
    resume.hidden = !paused;
    status.textContent = `${items.length} 条待发${paused ? " · 已暂停" : ""}`;
    const ids = new Set(items.map(item => item.id));
    for (const [id, entry] of rows) {
      if (ids.has(id)) continue;
      entry.row.remove();
      rows.delete(id);
    }
    // 保留正在编辑的节点，避免队列更新打断输入法或重置选区。
    items.forEach((item, index) => {
      const entry = rows.get(item.id) ?? createRow(item.id);
      rows.set(item.id, entry);
      const current = list.children.item(index);
      if (current !== entry.row) list.insertBefore(entry.row, current);
      entry.sync(item);
    });
  }

  const unsubscribe = queue.subscribe(syncState);
  signal?.addEventListener("abort", () => {
    unsubscribe();
    actions.remove();
    panel.remove();
  }, { once: true });
  return (visible, disabled) => {
    actions.hidden = !visible;
    reverse.disabled = disabled;
    primary.disabled = disabled;
  };
}
