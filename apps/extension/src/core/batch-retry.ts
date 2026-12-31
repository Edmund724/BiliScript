import type { BatchRetryPlan } from "@biliscript/core/ai/batch-summary";
import { computeCurrentClipSignature, resolveSafeVideoNavigationUrl } from "@biliscript/core/bilibili/video-id-shared";
import type { BackgroundMessageHandler } from "../shared/messaging-protocol.js";

export function createBatchRetryHandoff() {
  const pending = new Map<number, { plan: BatchRetryPlan; signature: string; timeout: ReturnType<typeof setTimeout> }>();
  function clear(tabId: number) {
    const entry = pending.get(tabId);
    if (entry) clearTimeout(entry.timeout);
    pending.delete(tabId);
  }
  const handle: BackgroundMessageHandler<"batch-retry"> = (message, sender, reply) => {
    const tabId = sender.tab?.id;
    const source = resolveSafeVideoNavigationUrl(sender.url);
    if (tabId === undefined || sender.frameId !== 0 || !source) return reply({ ok: false });
    const entry = pending.get(tabId);
    clear(tabId);
    if (message.action === "stage") {
      const { plan } = message;
      const [index] = plan.indices;
      const item = index === undefined ? undefined : plan.items[index];
      const url = resolveSafeVideoNavigationUrl(item?.url);
      if (!url || item?.outcome !== "failed" || new URL(source).origin !== new URL(url).origin) {
        return reply({ ok: false });
      }
      pending.set(tabId, {
        plan, signature: computeCurrentClipSignature(url),
        timeout: setTimeout(() => clear(tabId), 15_000)
      });
      return reply({ ok: true });
    }
    if (message.action === "take" && entry && entry.signature === computeCurrentClipSignature(source)) {
      return reply({ ok: true, plan: entry.plan });
    }
    reply({ ok: false });
  };
  return { handle, clear };
}
