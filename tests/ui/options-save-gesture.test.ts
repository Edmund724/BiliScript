import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

function stripComments(source: string) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^[ \t]*\/\/.*$/gm, "");
}

function readSource(relativePath: string) {
  const jsUrl = new URL(relativePath, import.meta.url);
  const url = existsSync(fileURLToPath(jsUrl))
    ? jsUrl
    : new URL(relativePath.replace(/\.js$/, ".ts"), import.meta.url);
  return stripComments(readFileSync(fileURLToPath(url), "utf8"));
}

function listExtensionSources() {
  const relativeRoot = "../../apps/extension/src";
  const root = fileURLToPath(new URL(relativeRoot, import.meta.url));
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = `${dir}/${entry.name}`;
      if (entry.isDirectory()) {
        walk(full);
      } else if (/\.(ts|js)$/.test(entry.name)) {
        files.push(full);
      }
    }
  };
  walk(root);
  return files;
}

describe("host 权限代申请：单一实现", () => {
  it("requestProviderOriginsViaBackground 只在 core/host-permissions.ts 定义（ui/ 的重复实现已退役）", () => {
    const core = readSource("../../apps/extension/src/core/host-permissions.js");
    expect(core).toContain("export async function requestProviderOriginsViaBackground(");
    for (const file of listExtensionSources()) {
      if (file.endsWith("/core/host-permissions.ts") || file.endsWith("/core/host-permissions.js")) {
        continue;
      }
      const source = readFileSync(file, "utf8");
      expect(
        /function requestProviderOriginsViaBackground\s*\(/.test(source),
        `requestProviderOriginsViaBackground 不得在他处重复定义：${file}`
      ).toBe(false);
    }
  });
});

describe("调用方手势同步链（调用前零先行 await）", () => {
  it("model-picker 下拉箭头 click：函数体开头到权限申请调用之间没有先行 await", () => {
    const adapter = readSource("../../apps/extension/src/ui/model-picker.js");
    expect(adapter).toContain("requestOrigins: requestProviderOriginsViaBackground");
    const source = readSource("../../packages/reader/src/ui/model-picker.js");
    const listenerMatch = source.match(/toggle\.addEventListener\("click",\s*(\w+)\)/);
    expect(listenerMatch, "应绑定具名 click 监听").not.toBeNull();
    const start = source.indexOf(`const ${listenerMatch![1]} = async`);
    const request = source.indexOf("requestOrigins?.(", start);
    expect(start).toBeGreaterThan(-1);
    expect(request).toBeGreaterThan(start);

    const prefix = source.slice(start, request);
    expect(/(?:^|[\s(=])await\s*$/.test(prefix), "requestProviderOriginsViaBackground 应被直接 await").toBe(true);
    const before = prefix.replace(/\s*await\s*$/, "");
    expect(before.match(/\bawait\b/g) || [], "申请权限之前不得有先行 await").toEqual([]);
  });

  it("概览错误条「允许权限并重试」click → grantOverviewPermission → requestProviderOriginsViaBackground 之间零先行 await", () => {
    const uiSource = readSource("../../apps/extension/src/reader/overview/ui.js");
    const bindStart = uiSource.indexOf("export function bindReadingOverviewEvents(");
    const clickListenerStart = uiSource.indexOf('readingOverviewBody.addEventListener("click"', bindStart);
    const fastPathCall = uiSource.indexOf("onReadingOverviewClick(event)", clickListenerStart);
    expect(bindStart).toBeGreaterThan(-1);
    expect(clickListenerStart).toBeGreaterThan(bindStart);
    expect(fastPathCall).toBeGreaterThan(clickListenerStart);
    const clickSlice = uiSource.slice(clickListenerStart, fastPathCall);
    expect(clickSlice.match(/\basync\b|\bawait\b/g) || [], "概览 click 监听快路径不得引入 async/await").toEqual([]);

    const onClickStart = uiSource.indexOf("export function onReadingOverviewClick(");
    const grantBranch = uiSource.indexOf('action === "grant-permission"', onClickStart);
    const grantCall = uiSource.indexOf("currentActions?.grantPermission?.()", grantBranch);
    expect(onClickStart).toBeGreaterThan(-1);
    expect(grantBranch).toBeGreaterThan(onClickStart);
    expect(grantCall).toBeGreaterThan(grantBranch);
    expect(
      uiSource.slice(onClickStart, grantCall).match(/\bawait\b/g) || [],
      "onReadingOverviewClick 入口到 grantPermission 调用之间不得有 await"
    ).toEqual([]);

    const coordSource = readSource("../../apps/extension/src/reader/overview/coordinator.js");
    const fnStart = coordSource.indexOf("function grantOverviewPermission(");
    const reqCall = coordSource.indexOf("permissionRecovery.grant()", fnStart);
    expect(fnStart).toBeGreaterThan(-1);
    expect(reqCall).toBeGreaterThan(fnStart);
    expect(
      coordSource.slice(Math.max(0, fnStart - 12), fnStart),
      "grantOverviewPermission 必须为同步函数（非 async）"
    ).not.toMatch(/\basync\b/);
    expect(
      coordSource.slice(fnStart, reqCall).match(/\bawait\b/g) || [],
      "grantOverviewPermission 调用权限申请入口之前不得有 await"
    ).toEqual([]);
  });
});

describe("SW 处理器零 await（手势经 runtime 消息传导的最后一环）", () => {
  it("handleRequestProviderOrigins：入口到 permissions.request 之间零 await", () => {
    const source = readSource("../../apps/extension/src/core/host-permission-handlers.js");
    const handlerStart = source.indexOf("function handleRequestProviderOrigins(");
    const delegateCall = source.indexOf("requestWithGestureFallback(", handlerStart);
    expect(handlerStart).toBeGreaterThan(-1);
    expect(delegateCall).toBeGreaterThan(handlerStart);
    expect(source.slice(handlerStart, delegateCall).match(/\bawait\b/g) || [], "SW 入口到委托调用之间不得有 await").toEqual([]);

    const helperStart = source.indexOf("function requestWithGestureFallback");
    const requestCall = source.indexOf("permissions.request(", helperStart);
    expect(helperStart).toBeGreaterThan(-1);
    expect(requestCall).toBeGreaterThan(helperStart);
    const helperPrefix = source.slice(helperStart, requestCall).replace(/\s*await\s*$/, "");
    expect(helperPrefix.match(/\bawait\b/g) || [], "SW 处理器在申请权限前不得有 await").toEqual([]);
  });
});

