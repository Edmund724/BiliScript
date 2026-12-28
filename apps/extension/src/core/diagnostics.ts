import { FEEDBACK, sanitizeFeedbackRecord, type FeedbackCatalog, type FeedbackRecord } from "@biliscript/core/shared/feedback";
import { createLazyLoader } from "@biliscript/reader/shared/lazy-import";

const STORE = "diagnostics";
const RETENTION = FEEDBACK.maxDays * 86_400_000;
export const DIAGNOSTIC_EXPIRY_ALARM = "diagnostic-expiry";
export const DIAGNOSTIC_CHANNEL = "biliscript-diagnostics";
export const loadFeedbackCatalog = createLazyLoader(async (): Promise<FeedbackCatalog> => {
  const response = await fetch(chrome.runtime.getURL("feedback-catalog.json"));
  if (!response.ok) throw new Error("无法读取随包平台目录");
  return response.json();
}).load;

interface LogState {
  enabled: boolean;
  bytes: number;
  clearedAt: number;
}

export interface DiagnosticSnapshot {
  enabled: boolean;
  bytes: number;
  records: FeedbackRecord[];
}

type Change = "read" | "clear" | "disable" | "enable" | "prune" | FeedbackRecord;

async function updateLog(change: Change): Promise<DiagnosticSnapshot & { expires?: number }> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("biliscript-diagnostics", 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { autoIncrement: true }).createIndex("at", "at");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    return await new Promise<DiagnosticSnapshot & { expires?: number }>((resolve, reject) => {
      const transaction = db.transaction(STORE, "readwrite");
      const store = transaction.objectStore(STORE);
      const entries = store.index("at");
      const meta = store.get("state");
      const records: FeedbackRecord[] = [];
      let state: LogState;
      let expires: number | undefined;
      let changed = false;
      const bytes = (event: FeedbackRecord) => new TextEncoder().encode(JSON.stringify(event)).length;
      transaction.onabort = () => reject(transaction.error);
      transaction.oncomplete = () => {
        resolve({ enabled: state.enabled, bytes: state.bytes, records, ...(expires ? { expires } : {}) });
        if (!changed) return;
        const channel = new BroadcastChannel(DIAGNOSTIC_CHANNEL);
        channel.postMessage("changed");
        channel.close();
      };
      meta.onsuccess = () => {
        const now = Date.now();
        state = meta.result ?? { enabled: true, bytes: 0, clearedAt: 0 };
        if (change === "clear" || change === "disable" || change === "enable") {
          if (change !== "enable") {
            store.clear();
            state.bytes = 0;
          }
          if (change !== "enable" || !state.enabled) state.clearedAt = now;
          if (change !== "clear") state.enabled = change === "enable";
          store.put(state, "state");
          changed = true;
          return;
        }
        if (typeof change === "object" && state.enabled && change.at > state.clearedAt && change.at <= now) {
          store.add(change);
          state.bytes += bytes(change);
          changed = true;
        }
        const oldest = entries.openCursor();
        oldest.onsuccess = () => {
          const cursor = oldest.result;
          if (cursor && (cursor.value.at <= now - RETENTION || state.bytes > FEEDBACK.maxBytes)) {
            state.bytes -= bytes(cursor.value);
            cursor.delete();
            changed = true;
            cursor.continue();
            return;
          }
          if (cursor) expires = cursor.value.at + RETENTION;
          if (changed) store.put(state, "state");
          if (change === "read") {
            const all = entries.getAll();
            all.onsuccess = () => {
              for (const record of all.result.reverse()) records.push(record);
            };
          }
        };
      };
    });
  } finally {
    db.close();
  }
}

export async function readDiagnosticLog(): Promise<DiagnosticSnapshot> {
  const { records, ...snapshot } = await updateLog("read");
  if (!records.length) return { ...snapshot, records };
  const catalog = await loadFeedbackCatalog();
  return { ...snapshot, records: records.map(item => sanitizeFeedbackRecord(item, catalog)).filter(item => item !== null) };
}

export function changeDiagnosticLog(change: "clear" | "enable" | "disable"): Promise<DiagnosticSnapshot> {
  return updateLog(change);
}

export async function maintainDiagnosticLog(event?: FeedbackRecord): Promise<void> {
  const record = event && sanitizeFeedbackRecord(event, await loadFeedbackCatalog());
  const { expires } = await updateLog(record ?? "prune");
  if (expires) await chrome.alarms.create(DIAGNOSTIC_EXPIRY_ALARM, { when: expires });
}
