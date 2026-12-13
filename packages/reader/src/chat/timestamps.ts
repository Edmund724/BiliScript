import type { DisposableContext } from "@biliscript/core/shared/typed-event-bus";
import { readErrorMessage } from "@biliscript/core/shared/error-helpers";
import type { ReaderSnapshot } from "../host/contracts.js";
import type { ReaderClient } from "../host/session.js";
import type { TimestampNavDeps } from "../ui/timestamp-nav.js";

export function readerTimestamps(
  client: ReaderClient,
  clipKey: string,
  { clip }: ReaderSnapshot,
  session: DisposableContext,
  notice: (message: string) => void
): TimestampNavDeps {
  return {
    contextUrl: clip.url || clipKey,
    isContextValid: () => !session.disposed,
    notice,
    seek(seconds) {
      void client.player.seek({
        clipKey, seconds,
        ...(clip.pageIndex !== undefined ? { pageIndex: clip.pageIndex } : {})
      }).then(() => notice(""), (error: unknown) => {
        notice(`跳转失败，请重试。${readErrorMessage(error, "")}`);
      });
      return seconds;
    }
  };
}
