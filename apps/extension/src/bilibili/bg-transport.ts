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

let bgJsonTransport: JsonTransport | null = null;
let bgDanmakuTransport: DanmakuBinaryTransport | null = null;

export const bgFetchJson: JsonTransport = (url, options) => {
  if (!bgJsonTransport) {
    bgJsonTransport = createHttpStreamJsonTransport(
      createBrowserHttpStreamPort({
        cache: "no-store",
        referrerPolicy: "strict-origin-when-cross-origin",
        useHeadersObject: true
      })
    );
  }
  return bgJsonTransport(url, options);
};

export const fetchDanmakuSegmentBytes: DanmakuBinaryTransport = (cid, segmentIndex, signal) => {
  if (!bgDanmakuTransport) {
    bgDanmakuTransport = createHttpStreamDanmakuTransport(
      createBrowserHttpStreamPort({
        cache: "no-store"
      })
    );
  }
  return bgDanmakuTransport(cid, segmentIndex, signal);
};
