export function requirePanelElement<T extends HTMLElement = HTMLElement>(root: HTMLElement, selector: string): T {
  const node = root.querySelector<T>(selector);
  if (!node) throw new Error(`文摘面板缺少控件 ${selector}，请重新打开。`);
  return node;
}
