// BILISCRIPT_DUAL_INSTANCE_STATEFUL
import { createLazyLoader } from "@biliscript/reader/shared/lazy-import";

export type ReaderDomain = typeof import("./index.js");

const loader = createLazyLoader<ReaderDomain>(() => import("./index.js"));

export function ensureReaderDomain(): Promise<ReaderDomain> {
  return loader.load();
}
