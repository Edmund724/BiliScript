import { avToBvid } from "../bilibili/video-id-shared.js";
import {
  contentEventBus,
  getCurrentClipScope,
  resetClipScope
} from "../shared/content-event-bus.js";
import type { BiliContentKind } from "@biliscript/reader/shared/site";
import {
  createTypedEventBus,
  type EventSubscribeOptions
} from "@biliscript/core/shared/typed-event-bus";

export interface ClipIdentitySnapshot {
  readonly bvid?: string;
  readonly aid?: string;
  readonly cid?: string;
  readonly contentKind?: BiliContentKind;
  readonly epId?: string;
  readonly seasonId?: string;
}

const AFTER_URL_FAILED = " after URL change failed";

export function isIdempotentClipSignatureRewrite(
  previousSignature: string,
  nextSignature: string,
  clip: ClipIdentitySnapshot
): boolean {
  const prev = (previousSignature || "").trim();
  const next = (nextSignature || "").trim();
  if (!prev || !next || prev === next) return false;
  const p = prev.split("|");
  const n = next.split("|");
  const bv = (clip.bvid || "").trim();
  const aid = (clip.aid || "").trim();
  if (p.length === 2 && n.length === 2 && /^av[1-9]\d*$/i.test(p[0] || "") && /^BV[0-9A-Za-z]+$/.test(n[0] || "")) {
    const prevAid = (p[0] || "").slice(2);
    const matchesResolved = bv === n[0] && (!aid || aid === prevAid);
    const matchesAlgorithm = !bv && avToBvid(prevAid) === n[0];
    return p[1] === n[1] && (matchesResolved || matchesAlgorithm);
  }
  if (p[1] !== "ss" || n[0] !== p[0] || (p[0] !== "bangumi" && p[0] !== "cheese")) return false;
  if (clip.seasonId && clip.seasonId.trim() !== p[2]) return false;
  const ep = (clip.epId || "").trim();
  if (n[1] === "ep" && n[2]) {
    return p[3] === n[2] || (clip.contentKind === n[0] && (ep === n[2] || bv === `${n[0] === "bangumi" ? "pgc~" : "cheese~"}${n[2]}`));
  }
  if (n[1] !== "ss" || n[2] !== p[2]) return false;
  if (!p[3] && !p[4] && clip.contentKind === n[0]) {
    return Boolean(n[3] ? ep === n[3] : n[4] && (clip.cid || "").trim() === n[4]);
  }
  return Boolean(p[3]) && p[3] === (n[3] || "") && !p[4];
}

export interface ClipSwitchTransactionDeps {
  readUrl(): string;
  computeSignature(): string;
  readSignature(): string;
  writeIdentity(url: string, signature: string): void;
  isEquivalentClipTransition?(context: {
    previousSignature: string;
    nextSignature: string;
    nextUrl: string;
  }): boolean;
  onClipSwitch?(context: {
    previousSignature: string;
    nextSignature: string;
    nextUrl: string;
  }): void;
  readRunId(): number;
  writeRunId(runId: number): void;
  enforceNormalPageStateIfNeeded(url: string): void;
  isReaderViewOpen(): boolean;
  isReaderMode(url: string): boolean;
  isSupportedVideoPage(url: string): boolean;
  shouldAutoOpen?(url: string): boolean;
  isPlayerAiLoaded(): boolean;
  ensureUiReady(): Promise<void>;
  resetClipState(): void | Promise<void>;
  syncPlayerAiQuickAction(): void | Promise<void>;
  enterReaderShellOnUrlNavigation(url: string): void | Promise<void>;
  refreshReaderClip(): void | Promise<void>;
  exitReaderShell(): void | Promise<void>;
  startSubtitlePrefetch(): void;
  logWarn(message: string, detail?: unknown): void;
}

export interface ClipSwitchTransaction {
  handleUrlChange(): void;
  subscribeSettled(listener: () => void, options?: EventSubscribeOptions): () => void;
  getClipSignal(): AbortSignal;
}

export function createClipSwitchTransaction(deps: ClipSwitchTransactionDeps): ClipSwitchTransaction {
  const localBus = createTypedEventBus<{ settled: void }>();

  const publishSettled = (url: string, signature: string): void => {
    localBus.emit("settled");
    contentEventBus.emit("clip:switch-settled", { url, signature });
  };

  const runSafe = async (task: () => void | Promise<void>, label: string): Promise<boolean> => {
    try {
      await task();
      return true;
    } catch (error) {
      deps.logWarn(`[BILISCRIPT] ${label}`, error);
      return false;
    }
  };

  function handleUrlChange(): void {
    const nextUrl = deps.readUrl();
    const nextSignature = deps.computeSignature();
    const previousSignature = deps.readSignature();
    const isSameSignature = nextSignature === previousSignature;
    const isIdempotentRewrite =
      !isSameSignature &&
      Boolean(
        deps.isEquivalentClipTransition?.({
          previousSignature,
          nextSignature,
          nextUrl
        })
      );
    if (isSameSignature || isIdempotentRewrite) {
      if (isIdempotentRewrite) {
        deps.writeIdentity(nextUrl, nextSignature);
      }
      if (
        !deps.isReaderMode(nextUrl) ||
        !deps.isSupportedVideoPage(nextUrl) ||
        deps.isReaderViewOpen()
      ) {
        return;
      }
      const entering = runSafe(
        () => deps.enterReaderShellOnUrlNavigation(nextUrl),
        "reading shell load failed"
      );
      void Promise.allSettled([entering]).then(() => publishSettled(nextUrl, nextSignature));
      return;
    }

    resetClipScope();
    deps.writeIdentity(nextUrl, nextSignature);
    deps.onClipSwitch?.({
      previousSignature,
      nextSignature,
      nextUrl
    });
    const nextRunId = deps.readRunId() + 1;
    deps.writeRunId(nextRunId);
    contentEventBus.emit("clip:switch-start", {
      url: nextUrl,
      signature: nextSignature,
      runId: nextRunId
    });
    deps.enforceNormalPageStateIfNeeded(nextUrl);

    const isSupported = deps.isSupportedVideoPage(nextUrl);
    const shouldEnter =
      isSupported && (deps.isReaderMode(nextUrl) || Boolean(deps.shouldAutoOpen?.(nextUrl)));
    const started: Array<Promise<unknown>> = [
      (async () => {
        if (
          (deps.isReaderViewOpen() || shouldEnter) &&
          !(await runSafe(deps.ensureUiReady, `UI shell ensure${AFTER_URL_FAILED}`))
        ) {
          return;
        }
        await runSafe(deps.resetClipState, `clip state reset${AFTER_URL_FAILED}`);
      })()
    ];

    if (deps.isPlayerAiLoaded()) {
      started.push(runSafe(deps.syncPlayerAiQuickAction, `syncPlayerAiQuickAction${AFTER_URL_FAILED}`));
    }

    if (!isSupported) {
      if (deps.isReaderViewOpen()) {
        started.push(runSafe(deps.exitReaderShell, `reading shell exit${AFTER_URL_FAILED}`));
      }
    } else if (!deps.isReaderViewOpen() && shouldEnter) {
      started.push(runSafe(() => deps.enterReaderShellOnUrlNavigation(nextUrl), "reading shell load failed"));
    } else if (deps.isReaderViewOpen() || shouldEnter) {
      started.push(Promise.resolve().then(() => deps.refreshReaderClip()));
    } else {
      deps.startSubtitlePrefetch();
    }

    void Promise.allSettled(started).then(() => publishSettled(nextUrl, nextSignature));
  }

  return {
    handleUrlChange,
    subscribeSettled(listener, options) {
      return localBus.on("settled", listener, options);
    },
    getClipSignal() {
      return getCurrentClipScope().signal;
    }
  };
}
