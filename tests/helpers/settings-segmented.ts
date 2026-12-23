function findTablist(host: ParentNode, id: string): HTMLElement {
  const el = host.querySelector<HTMLElement>(`#${id}`);
  if (!el) throw new Error(`Missing segmented control #${id}`);
  return el;
}

export function segmentedOptions(host: ParentNode, id: string): Array<[string, string]> {
  return Array.from(findTablist(host, id).querySelectorAll<HTMLButtonElement>('button[role="tab"]'))
    .map((btn) => [btn.dataset.value ?? "", btn.textContent ?? ""]);
}

export function segmentedValue(host: ParentNode, id: string): string {
  const root = findTablist(host, id);
  const tabs = Array.from(root.querySelectorAll<HTMLButtonElement>('button[role="tab"]'));
  return (tabs.find((btn) => btn.getAttribute("aria-selected") === "true") ?? tabs[0])?.dataset.value ?? "";
}

export function clickSegmentedOption(host: ParentNode, id: string, value: string): HTMLButtonElement {
  const btn = Array.from(findTablist(host, id).querySelectorAll<HTMLButtonElement>('button[role="tab"]'))
    .find((item) => item.dataset.value === value);
  if (!btn) throw new Error(`Missing segment "${value}" in #${id}`);
  btn.click();
  return btn;
}
