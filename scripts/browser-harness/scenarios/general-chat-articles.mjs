#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import path from "node:path";
import { DEFAULT_DIST, artifactDir, attachPage, log, waitFor, withBrowser, writeEvidence } from "../harness.mjs";

const out = artifactDir(path.join("scenarios", "general-chat-articles"));
const script = await readFile(path.join(DEFAULT_DIST, "general/page-extract.js"), "utf8");
const checks = [];

async function article(cdp, url, selector, expected) {
  const result = await cdp.send("Page.navigate", { url });
  if (result.errorText) throw new Error(result.errorText);
  await waitFor("加载 " + url, () => cdp.evaluate(`location.hostname === "${new URL(url).hostname}" &&
    document.readyState !== "loading" && !!document.querySelector(${JSON.stringify(selector)})`));
  const { executionContextId } = await cdp.send("Page.createIsolatedWorld", {
    frameId: result.frameId, worldName: "article-check"
  });
  const { result: value } = await cdp.send("Runtime.evaluate", {
    expression: script, contextId: executionContextId, returnByValue: true
  });
  const body = value.value?.body;
  const ok = Boolean(body && expected.test(body.text) && !/https?:\/\//i.test(body.text));
  const check = { url, characters: body?.length, ok };
  checks.push(check);
  log(JSON.stringify(check));
  if (!ok) throw new Error("未取得预期正文 " + url);
}

try {
  await withBrowser({ muted: true }, async ctx => {
    const { cdp } = await attachPage(ctx.browser);
    ctx.cdps = [cdp];
    await article(cdp, "https://github.com/taehnkim/webxtract", "article", /webxtract/i);
    await article(cdp, "https://developer.chrome.com/docs/extensions/reference/api/sidePanel", "main", /setPanelBehavior/);
  });
} finally {
  await writeEvidence(out, { checks });
}
