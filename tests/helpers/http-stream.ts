import { createBrowserHttpStreamPort } from "../../apps/extension/src/shared/browser-http-stream.js";

export function streamResponse(response: Response) {
  return createBrowserHttpStreamPort({ fetchImpl: async () => response }).request({ url: "https://example.test" });
}
