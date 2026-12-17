import { resolveCreationDocument } from "../shared/cross-doc.js";

export function setSplitLabel(target: HTMLElement, text: string, suffix?: string): void {
  if (!suffix || !text.endsWith(suffix)) {
    target.textContent = text;
    return;
  }
  const doc = resolveCreationDocument(target);
  const label = doc.createElement("span");
  label.className = "biliscript-split-label";
  const prefix = doc.createElement("span");
  prefix.textContent = text.slice(0, -suffix.length);
  const tail = doc.createElement("span");
  tail.dir = "rtl";
  const name = doc.createElement("bdi");
  name.dir = "ltr";
  name.textContent = suffix;
  tail.append(name);
  label.append(prefix, tail);
  target.replaceChildren(label);
}
