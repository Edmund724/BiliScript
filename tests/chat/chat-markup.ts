export function chatMarkup(element: Element): string {
  const ids = new Map<string, number>();
  return element.innerHTML.replace(/(?<=id="|url\(#)biliscript-icon-\d+-/g, (prefix) => {
    if (!ids.has(prefix)) ids.set(prefix, ids.size);
    return `biliscript-icon-${ids.get(prefix)}-`;
  });
}
