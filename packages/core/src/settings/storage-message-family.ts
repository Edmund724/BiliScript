import { withOkResponse, type MessageErrorEnvelope } from "./provider-http-shared.js";

export interface StorageFamilyMessage {
  type: string;
  op: string;
}

export type StorageFamilySendResponse<R> = (response: R | MessageErrorEnvelope) => void;

export type StorageFamilyHandler<M extends StorageFamilyMessage, R> = (
  message: M,
  sender: unknown,
  sendResponse: StorageFamilySendResponse<R>
) => void;

export type NarrowStorageFamilyMessage<
  M extends StorageFamilyMessage,
  K extends M["op"]
> = [Extract<M, { op: K }>] extends [never] ? M : Extract<M, { op: K }>;

export interface StorageFamilyDeclaration<
  M extends StorageFamilyMessage,
  R,
  RMap extends { readonly [K in M["op"]]: R } = { readonly [K in M["op"]]: R }
> {
  readonly type: M["type"];
  readonly ops: {
    readonly [K in M["op"]]: (
      message: NarrowStorageFamilyMessage<M, K>
    ) => RMap[K] | Promise<RMap[K]>;
  };
  readonly unknownOpText: string;
  readonly toError?: (error: unknown) => string;
}

export function defineStorageMessageFamily<
  M extends StorageFamilyMessage,
  R,
  RMap extends { readonly [K in M["op"]]: R } = { readonly [K in M["op"]]: R }
>(
  declaration: StorageFamilyDeclaration<M, R, RMap>
): StorageFamilyHandler<M, R> {
  const handlers = new Map<string, (message: M) => R | Promise<R>>();
  for (const [op, fn] of Object.entries(declaration.ops)) {
    if (typeof fn === "function") {
      handlers.set(op, fn as (message: M) => R | Promise<R>);
    }
  }

  return function handleStorageFamilyMessage(message, _sender, sendResponse) {
    withOkResponse(
      (async (): Promise<R> => {
        const op: unknown = message && typeof message === "object" ? message.op : undefined;
        const handle = handlers.get(String(op));
        if (!handle) {
          throw new Error(declaration.unknownOpText + String(op));
        }
        return handle(message);
      })(),
      sendResponse,
      declaration.toError
    );
  };
}
