import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { REPO_ROOT, waitFor } from "../browser-harness/harness.mjs";
import { findAndClick } from "./detached-reader-smoke.mjs";
import { seedModel } from "../browser-harness/seed-offline-model.mjs";

const task = "#biliscript-reading-ocr-task";
const model = task + " .offline-ocr-model";
const list = "#biliscript-reading-subtitle .biliscript-reading-item";

async function prepare(client, policy, speech) {
  if (!speech) {
    await client.setContext("chrome");
    const granted = await client.executeAsync(`
      const [id, done] = arguments;
      const { ExtensionPermissions } = ChromeUtils.importESModule("resource://gre/modules/ExtensionPermissions.sys.mjs");
      const origins = ["https://www.modelscope.cn/*", "https://*.modelscope.cn/*"];
      ExtensionPermissions.add(id, { origins, permissions: [] }, WebExtensionPolicy.getByID(id).extension)
        .then(() => done(true), () => done(false));
    `, [policy.id]);
    assert.equal(granted, true, "临时配置预授权魔搭下载域名");
  }
  await client.setContext("content");
  const initial = await client.executeAsync(`
    const done = arguments[0];
    (async () => {
      const { settings } = await browser.runtime.sendMessage({ type: "get-settings" });
      await browser.storage.sync.set({ asrAutoFallback: "manual", autoGenerateOverview: false, subtitleSegmentationStrategy: "off" });
      const rules = await browser.declarativeNetRequest.getSessionRules();
      return { enabled: settings.ocrEnabled, ruleIds: rules.map(rule => rule.id).sort() };
    })().then(done, err => done(String(err)));
  `);
  assert.equal(initial.enabled, false, "画面识别默认关闭");
  return initial.ruleIds;
}

async function status(client) {
  return client.executeSync(`
    const root = document.querySelector(arguments[0]);
    return {
      title: root?.querySelector("[role=status]")?.textContent || "",
      preview: root?.querySelectorAll(".biliscript-ocr-preview button").length || 0,
      progress: root?.querySelector("[role=progressbar]")?.getAttribute("aria-valuenow"),
      selected: document.querySelector("#biliscript-reading-subtitle-select").selectedOptions[0]?.textContent,
      lines: document.querySelectorAll(arguments[1]).length
    };
  `, [task, list]);
}

async function readLines(client) {
  return client.executeSync(`
    return [...document.querySelectorAll(arguments[0])].map(row => ({
      from: Number(row.dataset.seconds), text: row.lastElementChild.textContent.trim()
    }));
  `, [list]);
}

export async function checkOcr(client, policy, browser, log, speech) {
  const video = "BV1mAam6tEL8";
  const out = join(REPO_ROOT, "eval/out/ocr/firefox", new Date().toISOString().replaceAll(":", "-"));
  const evidence = { video, browser, site: "live", stages: [], regions: [], mediaBytes: null };
  const click = (selector, label) => findAndClick(client, selector, label);
  await mkdir(out, { recursive: true });
  log("Firefox OCR " + out);
  try {
    evidence.initialRuleIds = await prepare(client, policy, speech);
    if (speech) {
      const worker = {
        async evaluate(expression) {
          const result = await client.executeAsync(
            "const done = arguments[0]; (" + expression + ").then(done, error => done(String(error)));",
            [], 30000);
          assert.equal(result, true);
        }
      };
      await seedModel(worker);
      await seedModel(worker, "sensevoice-small-int8");
      log("Firefox 已写入两套本机测试模型");
    }
    await client.send("WebDriver:Navigate", { url: "https://www.bilibili.com/video/" + video + "/" }, 60000);
    await client.executeSync("document.querySelectorAll('video').forEach(v => v.pause())");
    await click("#biliscript-script-button", "打开文摘");
    await click("#biliscript-reading-tab-subtitle", "查看字幕");
    await waitFor("站点字幕", async () => (await status(client)).lines > 0);
    assert.equal((await status(client)).title, "");
    await click(".biliscript-reading-track-picker .custom-select-trigger", "字幕轨菜单");
    await click("#biliscript-reading-ocr-menu button:first-child", "识别画面字幕");
    await click(".confirm-dialog-confirm", "开启识别");
    if (!speech) {
      await click(model + "[data-phase=not-installed] .offline-model-compact-primary", "下载并识别");
      const download = await waitFor("下载并校验模型", async () => {
        const value = await client.executeSync(`
          const panel = document.querySelector(arguments[0]);
          const title = document.querySelector(arguments[1] + " [role=status]")?.textContent || "";
          return {
            phase: panel?.dataset.phase ?? (title && title !== "下载画面字幕模型" ? "started" : null),
            error: panel?.querySelector(".offline-asr-err")?.textContent
          };
        `, [model, task]);
        return (value.phase === "ready" || value.phase === "started" || value.phase === "error" || value.error) && value;
      }, { timeoutMs: 150000 });
      assert.ok(download.phase === "ready" || download.phase === "started", download.error);
      log("Firefox OCR 模型就绪");
    }
    await waitFor("开始扫描", async () => (await status(client)).title === "识别画面字幕", { timeoutMs: 45000 });
    await click(task + " .biliscript-ocr-cancel", "取消");
    await waitFor("取消完成", async () => (await status(client)).title.includes("已取消"));
    await click(task + " button", "重新识别");
    const start = Date.now();
    const result = await waitFor("完成整片识别", async () => {
      const current = await status(client);
      if (current.title !== evidence.stages.at(-1)?.title || current.progress !== evidence.stages.at(-1)?.progress) {
        evidence.stages.push({ ...current, ms: Date.now() - start });
        if (!current.progress || Number(current.progress) % 20 === 0) log(JSON.stringify(current));
      }
      if (/未能|未检测|框选/.test(current.title)) return current;
      return current.selected === "画面字幕" && !current.title && current.lines && current;
    }, { timeoutMs: 360000, intervalMs: 300 });
    evidence.elapsed = Date.now() - start;
    assert.equal(result.title, "");
    assert.ok(evidence.stages.some(s => s.preview > 0), "识别期间可预览");
    evidence.lines = await readLines(client);
    assert.ok(evidence.lines.some(line => line.text.includes("想想") && Math.abs(line.from - 114.6667) < 0.25), "短句与时间轴");
    assert.ok(await client.executeSync("return [...document.querySelectorAll('video')].every(v => v.paused)"));
    await client.send("WebDriver:Refresh", {}, 60000);
    await waitFor("恢复画面字幕缓存", async () => {
      const current = await status(client);
      return current.selected === "画面字幕" && !current.title && current.lines === evidence.lines.length;
    });
    assert.deepEqual(await readLines(client), evidence.lines);
    if (speech) {
      await click(".biliscript-reading-track-picker .custom-select-trigger", "字幕轨菜单");
      await click("#biliscript-reading-ocr-menu button:nth-child(2)", "全文校对");
      await click(".confirm-dialog-confirm", "开始");
      const started = Date.now();
      evidence.speechStages = [];
      evidence.speech = await waitFor("本机语音校对", async () => {
        const s = await status(client);
        const last = evidence.speechStages.at(-1);
        if (s.title !== last?.title || s.progress !== last?.progress) {
          evidence.speechStages.push({ ...s, ms: Date.now() - started });
          log(JSON.stringify(evidence.speechStages.at(-1)));
        }
        return /失败|请先|没有可|已生成/.test(s.title) && s;
      }, {timeoutMs: 240000});
      assert.equal(evidence.speech.selected, "画面＋语音", evidence.speech.title);
      assert.ok(evidence.speech.lines > evidence.lines.length);
      log("PASS  Firefox 全文校对和补缺");
    }
    evidence.last = await status(client);
    await client.send("WebDriver:Navigate", { url: "moz-extension://" + policy.uuid + "/onboarding.html" });
    const persisted = await client.executeAsync(`
      const done = arguments[0];
      (async () => {
        const { ocrEnabled } = await browser.storage.sync.get("ocrEnabled");
        const { status } = await browser.runtime.sendMessage({ type: "offline-asr-model", op: "status", modelId: "pp-ocrv6-tiny" });
        const rules = await browser.declarativeNetRequest.getSessionRules();
        return { ocrEnabled, phase: status.phase, installedBytes: status.installedBytes, totalBytes: status.totalBytes,
          ruleIds: rules.map(rule => rule.id).sort() };
      })().then(done, err => done(String(err)));
    `);
    evidence.persisted = persisted;
    assert.equal(persisted.ocrEnabled, true);
    assert.equal(persisted.phase, "ready");
    assert.ok(persisted.installedBytes > 0 && persisted.installedBytes === persisted.totalBytes);
    assert.deepEqual(persisted.ruleIds, evidence.initialRuleIds, "取消和重试后不残留媒体规则");
    log("PASS  Firefox OCR 取消、重试、预览、重载与规则清理");
    return { out, lines: evidence.lines.length, elapsed: evidence.elapsed };
  } finally {
    evidence.last ??= await status(client).catch(() => null);
    await writeFile(join(out, "evidence.json"), JSON.stringify(evidence, null, 2));
  }
}
