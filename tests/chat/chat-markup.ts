// 同一个图标的每次渲染都生成独立的 SVG 遮罩 ID，比较时保留 ID 与引用之间的对应关系。
export function chatMarkup(element: Element): string {
  const ids = new Map<string, number>();
  return element.innerHTML.replace(/(?<=id="|url\(#)biliscript-icon-\d+-/g, (prefix) => {
    if (!ids.has(prefix)) ids.set(prefix, ids.size);
    return `biliscript-icon-${ids.get(prefix)}-`;
  });
}
