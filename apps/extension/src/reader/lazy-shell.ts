// BILISCRIPT_DUAL_INSTANCE_STATEFUL
import { createLazyLoader } from "@biliscript/reader/shared/lazy-import";
import type { DetachedWindowMode } from "@biliscript/core/settings/defaults";
import type {
  EnterReaderShellOptions,
  EnterReaderShellOnUrlNavigationOptions,
  ExitReaderShellOptions,
  ReaderShellIntent
} from "./shell.js";

export type { ExitReaderShellOptions, ReaderShellIntent };

interface ReaderShellDomain {
  enterReaderShell(options: EnterReaderShellOptions): Promise<void>;
  enterReaderShellOnUrlNavigation(options: EnterReaderShellOnUrlNavigationOptions): Promise<void>;
  exitReaderShell(options?: ExitReaderShellOptions): Promise<void>;
  detachReaderShell(): Promise<boolean>;
  redockReaderShell(): Promise<boolean>;
  switchDetachedWindowMode(nextMode: DetachedWindowMode): Promise<boolean>;
}

const loader = createLazyLoader<ReaderShellDomain>(() => import("./shell.js"));

export function ensureReaderShell(): Promise<ReaderShellDomain> {
  return loader.load();
}
