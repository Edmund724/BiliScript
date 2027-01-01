import { CONTROL_ICON_PATHS, renderControlIcon } from "@biliscript/reader/ui/icon-registry";

export function element<T extends HTMLElement = HTMLElement>(id: string): T {
  const result = document.querySelector<T>("#" + id);
  if (!result) throw new Error("找不到工作台控件 " + id);
  return result;
}

export function pageLookup(root: HTMLElement) {
  return function control<T extends HTMLElement = HTMLElement>(key: string): T {
    const node = root.querySelector<T>(`[data-workspace-id="${key}"]`);
    if (!node) throw new Error("找不到工作台控件 " + key);
    return node;
  };
}

function isIcon(name: string | undefined): name is keyof typeof CONTROL_ICON_PATHS {
  return !!name && Object.hasOwn(CONTROL_ICON_PATHS, name);
}

export function initializeControls(root: ParentNode = document) {
  for (const node of root.querySelectorAll<HTMLElement>("[data-icon]")) {
    const icon = node.dataset.icon;
    if (isIcon(icon)) node.insertAdjacentHTML("afterbegin", renderControlIcon(icon, { size: 18 }));
  }
  for (const btn of root.querySelectorAll<HTMLButtonElement>("[data-close]")) {
    btn.onclick = () => btn.closest("dialog")?.close();
  }
}

export function button(label: string, action: () => void) {
  const node = document.createElement("button");
  node.type = "button";
  node.textContent = label;
  node.onclick = action;
  return node;
}
