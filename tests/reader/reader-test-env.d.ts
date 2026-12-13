import type { State, ReaderState, ClipState } from "../../packages/reader/src/core/state.js";
import type { Mock } from "vitest";

type Writable<T> = { -readonly [K in keyof T]: T[K] };

export type TestState = Omit<State, "reader" | "readerState" | "clip" | "clipState"> & {
  reader: Writable<ReaderState>;
  readerState: Writable<ReaderState>;
  clip: Writable<ClipState>;
  clipState: Writable<ClipState>;
};

export interface ChromeRuntimeStub {
  runtime: {
    sendMessage: Mock<(message?: { type?: string } & Record<string, unknown>, callback?: (response?: unknown) => void) => unknown>;
  };
  storage: {
    onChanged: {
      addListener: Mock<(listener: (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>, areaName: string) => void) => void>;
    };
  };
}

declare global {
  interface HTMLVideoElement {
    __biliscriptReadingSyncController?: AbortController | undefined;
  }

  interface Window {
    chrome: ChromeRuntimeStub;
  }

  interface globalThis {
    chrome: ChromeRuntimeStub;
  }
}

export {};
