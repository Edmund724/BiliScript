import {
  createHttpStreamDanmakuTransport,
  type DanmakuBinaryTransport
} from "@biliscript/core/bilibili/danmaku";
import {
  createHttpStreamJsonTransport,
  isBiliUrl,
  type JsonTransport
} from "@biliscript/core/bilibili/gateway-core";
import { createBrowserHttpStreamPort } from "../shared/browser-http-stream.js";

export { isBiliUrl, type JsonTransport };

const bgJsonHttpPort = createBrowserHttpStreamPort({
  cache: "no-store",
  referrerPolicy: "strict-origin-when-cross-origin",
  useHeadersObject: true
});

const bgDanmakuHttpPort = createBrowserHttpStreamPort({
  cache: "no-store"
});

export const bgFetchJson: JsonTransport = createHttpStreamJsonTransport(bgJsonHttpPort);

export const fetchDanmakuSegmentBytes: DanmakuBinaryTransport =
  createHttpStreamDanmakuTransport(bgDanmakuHttpPort);
