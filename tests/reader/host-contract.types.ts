import type { PlayerBridge, ReaderEvent, ReaderHost } from "../../packages/reader/src/index.js";

type IsData<T> =
  unknown extends T ? false :
  T extends string | number | boolean | null | undefined ? true :
  T extends readonly (infer Item)[] ? IsData<Item> :
  T extends (...args: never[]) => unknown ? false :
  T extends object ? { [K in keyof T]-?: IsData<T[K]> }[keyof T] :
  false;

type MethodData<T> = {
  [K in keyof T]-?: NonNullable<T[K]> extends (...args: infer Args) => Promise<infer Result>
    ? IsData<Args> | IsData<Exclude<Result, void>>
    : false;
}[keyof T];

type AssertData<T extends true> = T;
export type ReaderHostData = AssertData<MethodData<ReaderHost>>;
export type PlayerBridgeData = AssertData<MethodData<PlayerBridge>>;
export type ReaderEventData = AssertData<IsData<ReaderEvent>>;
