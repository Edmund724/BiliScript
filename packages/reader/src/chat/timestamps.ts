import type { DisposableContext } from "@biliscript/core/shared/typed-event-bus";
import { readErrorMessage } from "@biliscript/core/shared/error-helpers";
import { clipState, state } from "../core/state.js";
import type { ReaderSnapshot } from "../host/contracts.js";
import type { ReaderClient } from "../host/session.js";
import {
  findDanmakuPreviewAtTime,
  findSubtitlePreviewAtTime,
  type TimestampNavDeps
} from "../ui/timestamp-nav.js";
import { chatSessionState } from "./chat-state.js";

export interface ReaderTimestampsOptions {
  tooltipContainer?: HTMLElement | null;
  requireChatDanmakuEnabled?: boolean;
}

export function readerTimestamps(
  client: Pick<ReaderClient, "player">,
  clipKey: string,
  { clip }: ReaderSnapshot,
  session: DisposableContext,
  notice: (message: string) => void,
  options: ReaderTimestampsOptions = {}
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
    },
    getSubtitlePreview(seconds) {
      const body =
        chatSessionState.contextData?.subtitleBody ??
        clip.subtitleBody ??
        clipState.subtitleBody;
      return findSubtitlePreviewAtTime(body, seconds);
    },
    getDanmakuPreview(seconds) {
      const metaDigest = chatSessionState.currentConversationMeta?.danmakuDigest;
      if (metaDigest) {
        return findDanmakuPreviewAtTime(metaDigest, seconds);
      }
      const danmakuEnabled =
        chatSessionState.contextData?.summaryIncludeDanmaku ??
        state.settings?.summaryIncludeDanmaku;
      const danmakuDisabledForActiveChat =
        Boolean(options.requireChatDanmakuEnabled || chatSessionState.currentConversationMeta) &&
        danmakuEnabled === false;
      if (danmakuDisabledForActiveChat) {
        return null;
      }
      const digest =
        chatSessionState.contextData?.danmakuDigest ??
        clip.danmakuDigest ??
        clipState.danmakuDigest;
      return findDanmakuPreviewAtTime(digest, seconds);
    },
    ...(options.tooltipContainer !== undefined ? { tooltipContainer: options.tooltipContainer } : {})
  };
}
