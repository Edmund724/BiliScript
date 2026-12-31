import { renderUiIcon, UI_ICON_PATHS, type UiIconName } from "@biliscript/reader/ui/icon-registry";

export function element<T extends HTMLElement = HTMLElement>(id: string): T {
  const result = document.querySelector<T>("#" + id);
  if (!result) throw new Error("找不到工作台控件 " + id);
  return result;
}

function isIcon(name: string | undefined): name is UiIconName {
  return !!name && Object.hasOwn(UI_ICON_PATHS, name);
}

export function initializeControls() {
  for (const node of document.querySelectorAll<HTMLElement>("[data-icon]")) {
    const icon = node.dataset.icon;
    if (isIcon(icon)) node.insertAdjacentHTML("afterbegin", renderUiIcon(icon, { size: 18 }));
  }
  for (const btn of document.querySelectorAll<HTMLButtonElement>("[data-close]")) {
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
