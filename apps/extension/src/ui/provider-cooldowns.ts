import { failureLabel, isFailureKind } from "@biliscript/core/shared/fallback-policy";
import { isRecord } from "@biliscript/core/shared/record";

export function watchProviderCooldowns(storageKey: string) {
  const storage = typeof chrome === "undefined" ? undefined : chrome.storage;
  let rows = new Map<HTMLElement, string>();
  let entries: Record<string, unknown> = {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending = true;

  function paint(): void {
    clearTimeout(timer);
    const now = Date.now();
    let next = Infinity;
    for (const [row, key] of rows) {
      const item = entries[key];
      const hint = row.querySelector(".biliscript-provider-cooldown");
      if (!isRecord(item) || typeof item.cooldownUntil !== "number" || !(item.cooldownUntil > now)) {
        hint?.remove();
        continue;
      }
      const until = new Date(item.cooldownUntil);
      if (!Number.isFinite(until.getTime())) continue;
      next = Math.min(next, item.cooldownUntil);
      const reason = isFailureKind(item.failure) ? failureLabel(item.failure) : "连续失败";
      const node = hint ?? row.ownerDocument.createElement("p");
      node.className = "biliscript-set-hint biliscript-provider-cooldown";
      node.textContent = `${reason}，冷却至 ${until.toLocaleTimeString()}`;
      if (!hint) row.append(node);
    }
    if (Number.isFinite(next)) timer = setTimeout(paint, Math.min(next - now, 2_147_483_647));
  }

  function apply(value: unknown): void {
    pending = false;
    entries = isRecord(value) ? value : {};
    paint();
  }

  const changed = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
    if (area === "local" && changes[storageKey]) apply(changes[storageKey].newValue);
  };
  storage?.onChanged?.addListener(changed);
  void storage?.local?.get(storageKey).then(stored => {
    if (pending) apply(stored[storageKey]);
  }).catch(() => {});

  return {
    render(next: Map<HTMLElement, string>) {
      for (const row of rows.keys()) {
        if (!next.has(row)) row.querySelector(".biliscript-provider-cooldown")?.remove();
      }
      rows = next;
      paint();
    },
    dispose() {
      pending = false;
      clearTimeout(timer);
      storage?.onChanged?.removeListener(changed);
    }
  };
}
