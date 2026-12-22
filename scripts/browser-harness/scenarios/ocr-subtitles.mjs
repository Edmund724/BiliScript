import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { REPO_ROOT, attachPage, createWorkerSession, screenshot, waitFor, withBrowser, writeEvidence } from "../harness.mjs";

const base = path.join(REPO_ROOT, "eval/out/ocr");
const out = path.join(base, "extension", new Date().toISOString().replaceAll(":", "-"));
const evidence = { checks: [], errors: [], stages: [], video: "BV1mAam6tEL8" };
const task = "#biliscript-reading-ocr-task";
const list = "#biliscript-reading-subtitle";
const emptySite = process.argv.includes("--empty");
const importSrt = process.argv.includes("--srt");
const missingModel = process.argv.includes("--missing");
const profile = process.argv.includes("--profile");
const download = process.argv.includes("--download");
const modelOrigins = ["https://www.modelscope.cn/*","https://*.modelscope.cn/*"];
const modelAccess = `chrome.permissions.contains({origins:${JSON.stringify(modelOrigins)}})`;
evidence.site = emptySite ? "empty-fixture" : "live";
function check(name, pass) {
  evidence.checks.push({ name, pass });
  if (!pass) throw Error(name);
  console.log("PASS", name);
}

async function seedModel(worker) {
  const modelId = "pp-ocrv6-tiny";
  const files = [];
  for (const name of ["det.onnx", "tiny.onnx", "tiny.yml"]) {
    const bytes = await readFile(path.join(base, "input", name));
    files.push({ name, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") });
    await worker.evaluate(`(async () => {
      const root = await navigator.storage.getDirectory();
      const dir = await root.getDirectoryHandle("biliscript-offline-models", {create:true});
      const model = await dir.getDirectoryHandle("${modelId}", {create:true});
      const file = await model.getFileHandle("${name}", {create:true});
      const stream = await file.createWritable();
      await stream.write(Uint8Array.from(atob("${bytes.toString("base64")}"), c=>c.charCodeAt(0)));
      await stream.close();
      return true;
    })()`);
  }
  const manifest = { version: 1, modelId, files, sourceId: "huggingface", totalBytes: files.reduce((n,f)=>n+f.bytes,0), installedAt: Date.now() };
  await worker.evaluate(`(async () => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle("biliscript-offline-models");
    const model = await dir.getDirectoryHandle("${modelId}");
    const stream = await (await model.getFileHandle("manifest.json", {create:true})).createWritable();
    await stream.write(${JSON.stringify(JSON.stringify(manifest))});
    await stream.close();
    return true;
  })()`);
}

async function installModel(cdp, worker) {
  const panel = task + " .offline-ocr-model";
  check("授权前没有下载权限", !await worker.evaluate(modelAccess));
  await screenshot(cdp,path.join(out,"before-download.png"));
  await click(cdp, panel + " button","从魔搭下载");
  console.log("请在测试 Edge 中确认 BiliScript 的模型下载权限");
  const started = Date.now();
  evidence.download = { phases:[] };
  const result = await waitFor("下载并校验模型", async () => {
    const status = await cdp.evaluate(`(() => {
      const panel = document.querySelector("${panel}");
      return {phase:panel?.dataset.phase, error:!!panel?.querySelector(".offline-asr-err")?.textContent};
    })()`);
    if (evidence.download.phases.at(-1)?.phase !== status.phase) {
      console.log("本机模型",status);
      evidence.download.phases.push({phase:status.phase,ms:Date.now()-started});
    }
    return (status.error || status.phase === "ready") && status;
  }, {timeoutMs:180000});
  await screenshot(cdp,path.join(out,"download-result.png"));
  check("已授予模型下载权限", await worker.evaluate(modelAccess));
  check("下载与校验已完成", result.phase === "ready" && !result.error);
  const installed = await worker.evaluate(`(async()=>{
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle("biliscript-offline-models");
    const model = await dir.getDirectoryHandle("pp-ocrv6-tiny");
    const manifest = JSON.parse(await (await (await model.getFileHandle("manifest.json")).getFile()).text());
    const files = [];
    for(const spec of manifest.files) {
      const file = await (await model.getFileHandle(spec.name)).getFile();
      const hash = new Uint8Array(await crypto.subtle.digest("SHA-256",await file.arrayBuffer()));
      const sha256 = [...hash].map(n=>n.toString(16).padStart(2,"0")).join("");
      files.push({name:spec.name,bytes:file.size,sha256,valid:spec.sha256===sha256 && spec.bytes===file.size});
    }
    return {files,source:manifest.sourceId};
  })()`);
  Object.assign(evidence.download,installed);
  check("首次默认从魔搭下载", installed.source === "modelscope");
  check("独立复核模型和字典的长度与 SHA-256", installed.files.length === 3 && installed.files.every(file=>file.valid));
  check("开关已同步", await worker.evaluate('chrome.storage.sync.get("ocrEnabled").then(s=>s.ocrEnabled === true)'));
  await click(cdp,task + " button","开始识别");
}

async function click(cdp, selector, label = "") {
  const point = await waitFor(selector + label, () => cdp.evaluate(`(async () => {
    const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find(node => !node.disabled &&
      node.getClientRects().length && node.textContent.includes(${JSON.stringify(label)}));
    if (!el) return null;
    const view = el.closest("#biliscript-reading-view");
    if (view) await Promise.allSettled(view.getAnimations().map(a => a.finished));
    await new Promise(resolve => requestAnimationFrame(resolve));
    const r = el.getBoundingClientRect();
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    return r.width && r.height && el.contains(document.elementFromPoint(x,y)) ? {x,y} : null;
  })()`));
  for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) {
    await cdp.send("Input.dispatchMouseEvent", { ...point, type, button:"left", buttons: type === "mousePressed" ? 1 : 0, clickCount:1 });
  }
}

async function verifySrt(cdp, hasTracks) {
  const file = path.join(out, "sample.srt");
  await mkdir(out, { recursive: true });
  await writeFile(file, "1\n00:00:31,000 --> 00:00:34,000\n今天我们一起来揭秘天价卡牌天价卡牌\n\n2\n00:00:34,000 --> 00:00:36,000\n今天我们一起来揭秘天价卡牌");
  await cdp.send("Page.setInterceptFileChooserDialog", { enabled: true });
  let input;
  cdp.on("Page.fileChooserOpened", event => { input = event.backendNodeId; });
  if (hasTracks) await click(cdp, ".biliscript-reading-track-picker .custom-select-trigger");
  await click(cdp, hasTracks ? "#biliscript-reading-ocr-menu button" : "#biliscript-reading-ocr-empty button", "导入 SRT");
  const backendNodeId = await waitFor("文件选择框", () => input);
  await cdp.send("DOM.setFileInputFiles", { files: [file], backendNodeId });
  await click(cdp, ".confirm-dialog-confirm", "导入");
  const row = list + " [data-subtitle-index='0']";
  const edit = row + " [data-edit-subtitle]";
  const hoverRow = async () => {
    const point = await waitFor("导入字幕", () => cdp.evaluate(`(() => {
      const el = document.querySelector("${row}");
      if (!el?.querySelector("[data-edit-subtitle]")) return null;
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width/2, y: r.top + r.height/2 };
    })()`));
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...point });
  };
  await hoverRow();
  await click(cdp, edit);
  await waitFor("定位视频并聚焦编辑框", () => cdp.evaluate('document.activeElement.matches(".biliscript-subtitle-editor textarea") && [...document.querySelectorAll("video")].some(v=>Math.abs(v.currentTime-31)<1)'));
  await screenshot(cdp, path.join(out, "editor.png"));
  const key = { key:"a", code:"KeyA", windowsVirtualKeyCode:65, modifiers:2 };
  await cdp.send("Input.dispatchKeyEvent", { type:"rawKeyDown", ...key });
  await cdp.send("Input.dispatchKeyEvent", { type:"keyUp", ...key });
  await cdp.send("Input.insertText", { text:"今天我们一起来揭秘" });
  await click(cdp, ".biliscript-subtitle-editor .confirm-dialog-confirm");
  const lines = () => cdp.evaluate(`[...document.querySelectorAll("${list} .biliscript-reading-text")].map(el => el.textContent).join("|")`);
  const expected = "今天我们一起来揭秘|今天我们一起来揭秘天价卡牌";
  check("改字保留相邻句", await waitFor("保存字幕", async () => await lines() === expected));
  await hoverRow();
  await click(cdp, edit);
  await click(cdp, ".biliscript-subtitle-editor button", "删除");
  await click(cdp, ".biliscript-subtitle-editor .confirm-dialog-confirm");
  const remaining = "今天我们一起来揭秘天价卡牌";
  check("只移除指定句", await waitFor("删除重复句", async () => await lines() === remaining));
  const before = await cdp.evaluate("performance.timeOrigin");
  await cdp.send("Page.reload", { ignoreCache: true });
  check("重载恢复校对结果", await waitFor("恢复本地 SRT", async () => await cdp.evaluate("performance.timeOrigin !== " + before) && await lines() === remaining));
}

async function frameChoice(cdp, index) {
  await click(cdp, task + " button", "换一帧");
  const box = await waitFor("框选预览", () => cdp.evaluate(`(() => {
    const el = document.querySelector(".biliscript-ocr-frame");
    if (!el?.querySelector("img")?.naturalWidth) return null;
    const r = el.getBoundingClientRect();
    const points = [[0.12,0.75],[0.88,0.89]].map(([u,v])=>({ x:r.x+u*r.width, y:r.y+v*r.height }));
    return r.width > 0 && r.height > 0 && points.every(p=>el.contains(document.elementFromPoint(p.x,p.y))) && points;
  })()`));
  await cdp.send("Input.dispatchMouseEvent", {type:"mousePressed", button:"left",buttons:1,clickCount:1,...box[0]});
  await cdp.send("Input.dispatchMouseEvent", {type:"mouseMoved", button:"left",buttons:1,...box[1]});
  await cdp.send("Input.dispatchMouseEvent", {type:"mouseReleased", button:"left",buttons:0,clickCount:1,...box[1]});
  await screenshot(cdp, path.join(out,"region-" + index + ".png"));
  await click(cdp, task + " button", "按选区识别");
}

async function captureProgress(cdp) {
  const clip = await cdp.evaluate(`(() => {
    const el = document.querySelector("${task}");
    const row = el.querySelector(".biliscript-reading-asr-foot");
    if (!row) return null;
    const r = el.getBoundingClientRect();
    return {x:r.left - 10,y:r.top - 10,width:r.width + 20,height:r.height + 20,scale:1};
  })()`);
  if (!clip) return;
  const {data} = await cdp.send("Page.captureScreenshot", {format:"png",clip,fromSurface:true});
  await writeFile(path.join(out,"progress.png"),Buffer.from(data,"base64"));
}

async function run(ctx) {
  const { cdp } = await attachPage(ctx.browser);
  ctx.cdps = [cdp];
  evidence.browser = ctx.browser.version.Browser;
  async function attachSite(handle) {
    if (!emptySite) return;
    const patterns = ["https://api.bilibili.com/x/player/v2?*", "https://api.bilibili.com/x/player/wbi/v2?*"];
    await handle.cdp.send("Fetch.enable", { patterns: patterns.map(urlPattern=>({urlPattern})) }, handle.sessionId);
    handle.cdp.on("Fetch.requestPaused", ({ requestId }, sid) => {
      if ((sid ?? null) !== handle.sessionId) return;
      void handle.cdp.send("Fetch.fulfillRequest", {
        requestId, responseCode:200, responseHeaders:[{name:"Content-Type", value:"application/json"}],
        body:Buffer.from(JSON.stringify({code:0,data:{subtitle:{subtitles:[]}}})).toString("base64")
      }, sid);
    });
  }
  const worker = createWorkerSession({ pageCdp: cdp, browser: ctx.browser, onReconnect:attachSite });
  check("扩展后台就绪", await worker.ensureAlive());
  ctx.cdps.push(worker.handle.cdp);
  const status = () => cdp.evaluate(`(() => {
    const task = document.querySelector("${task}");
    const list = document.querySelector("${list}");
    const title = task?.querySelector('[role="status"]')?.textContent || "";
    const time = task?.querySelector(".biliscript-reading-asr-foot span")?.textContent;
    return { stage: time ? title + "  " + time : title,
      preview: task?.querySelectorAll(".biliscript-ocr-preview button").length || 0,
      lines: list?.querySelectorAll(".biliscript-reading-item").length || 0,
      choices: document.querySelectorAll(".biliscript-ocr-frame").length,
      tracks: [...document.querySelectorAll("#biliscript-reading-subtitle-select option")].map(n => n.textContent),
      paused: [...document.querySelectorAll("video")].every(v => v.paused) };
  })()`);
  cdp.on("Runtime.exceptionThrown", ({exceptionDetails:e}) => {
    if (e.url?.startsWith("chrome-extension:")) evidence.errors.push((e.exception?.description || e.text).split("\n")[0].slice(0, 140));
  });
  await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
    source: 'document.addEventListener("play", e => { if(e.target instanceof HTMLMediaElement) e.target.pause() },true)'
  });
  try {
    await worker.evaluate(`(async()=>{
      const tabs = await chrome.tabs.query({url:chrome.runtime.getURL("onboarding.html")});
      await chrome.tabs.remove(tabs.map(t=>t.id));
      await chrome.storage.sync.set({${download || importSrt ? "" : "ocrEnabled:true,"} asrAutoFallback:"manual",autoGenerateOverview:false,subtitleSegmentationStrategy:"off"});
      return true;
    })()`);
    if (!missingModel && !download && !importSrt) await seedModel(worker);
    if (download) await cdp.send("Emulation.setFocusEmulationEnabled",{enabled:true});
    await cdp.send("Page.bringToFront");
    await cdp.send("Page.navigate", { url: "https://www.bilibili.com/video/" + evidence.video + "/" });
    await click(cdp, "#biliscript-script-button");
    await click(cdp, "#biliscript-reading-tab-subtitle");
    const first = await waitFor("字幕或自动检测", async () => {
      const s = await status();
      return (s.lines || s.stage || await cdp.evaluate('!!document.querySelector("#biliscript-reading-ocr-empty button")')) && s;
    }, {timeoutMs: 40000});
    console.log("初次状态", first);
    if (emptySite) check("无站点字幕时按需启动", !first.lines);
    if (importSrt) {
      await verifySrt(cdp, first.lines > 0);
      check("无需启动识别", !(await status()).stage);
      check("扩展无异常", evidence.errors.length === 0);
      return;
    }
    if (first.lines) {
      check("站点字幕优先", !first.stage);
      await click(cdp, ".biliscript-reading-track-picker .custom-select-trigger");
      await click(cdp, "#biliscript-reading-ocr-menu button");
    }
    if (download) {
      await waitFor("首次识别说明", () => cdp.evaluate('!!document.querySelector(".confirm-dialog-confirm")'));
      await screenshot(cdp,path.join(out,"consent.png"));
      await click(cdp, ".confirm-dialog-confirm","开启识别");
    }
    if (missingModel || download) {
      await waitFor("模型下载提示", () => cdp.evaluate('!!document.querySelector("#biliscript-reading-ocr-task .offline-ocr-model[data-phase=not-installed]")'));
      check("缺少模型时等待手动下载", (await status()).stage === "本机画面字幕模型");
      check("本机未自动安装", await worker.evaluate(`(async()=>{
        const root = await navigator.storage.getDirectory();
        const models = await root.getDirectoryHandle("biliscript-offline-models").catch(()=>null);
        return !models || !await models.getDirectoryHandle("pp-ocrv6-tiny").catch(()=>null);
      })()`));
      if (!download) return;
      await installModel(cdp,worker);
    }
    await waitFor("画面识别开始", async () => (await status()).stage.startsWith("识别画面字幕"), { timeoutMs: 45000 });
    const offscreenUrl = new URL("/entry/offscreen.html", worker.handle.url).href;
    const target = await waitFor("离屏文档", async () => (await cdp.send("Target.getTargets")).targetInfos
      .find(t => t.url === offscreenUrl));
    const { sessionId } = await cdp.send("Target.attachToTarget",{targetId:target.targetId,flatten:true});
    const workerUrl = new URL("ocr-worker.js", offscreenUrl).href;
    const workers = new Set();
    cdp.on("Target.attachedToTarget", (child, parent) => {
      if (parent === sessionId && child.targetInfo.url === workerUrl) workers.add(child.sessionId);
    });
    cdp.on("Target.detachedFromTarget", child => workers.delete(child.sessionId));
    await cdp.send("Target.setAutoAttach", { autoAttach:true, waitForDebuggerOnStart:false, flatten:true }, sessionId);
    check("启动一个 OCR Worker", await waitFor("OCR Worker", () => workers.size === 1));
    await screenshot(cdp, path.join(out,"start.png"));
    await click(cdp, task + " button", "取消");
    check("可取消", await waitFor("取消", async () => (await status()).stage.includes("已取消")));
    check("取消后释放 OCR Worker", await waitFor("取消后释放", () => workers.size === 0));
    const requests = new Set();
    evidence.mediaBytes = 0;
    cdp.on("Network.requestWillBeSent", (params,sid) => {
      if (sid === sessionId && /\.(bilivideo\.com|bilivideo\.cn|akamaized\.net)$/.test(new URL(params.request.url).hostname)) {
        requests.add(params.requestId);
      }
    });
    cdp.on("Network.dataReceived", (params,sid) => {
      if (sid === sessionId && requests.has(params.requestId)) evidence.mediaBytes += params.dataLength;
    });
    await cdp.send("Network.enable",{},sessionId);
    if (profile) {
      await cdp.send("Profiler.enable",{},sessionId);
      await cdp.send("Profiler.start",{},sessionId);
    }
    await click(cdp, task + " button", "重新识别");
    const started = Date.now();
    evidence.regions = [];
    let workersAtProgress;
    const final = await waitFor("整片识别", async () => {
      const s = await status();
      if (workersAtProgress === undefined && s.preview >= 90) {
        workersAtProgress = workers.size;
        await captureProgress(cdp);
      }
      if (evidence.stages.at(-1)?.stage !== s.stage) {
        evidence.stages.push({stage: s.stage, preview: s.preview, ms: Date.now()-started});
        if (s.stage.endsWith(":00 / 7:40") || s.choices) console.log(s.stage, s.preview);
      }
      if (s.choices) {
        if (evidence.regions.includes(s.stage)) return s;
        evidence.regions.push(s.stage);
        await frameChoice(cdp, evidence.regions.length);
        return false;
      }
      if (/未能|下载|未检测|已取消|本机画面字幕模型/.test(s.stage)) return s;
      return !s.stage && s.lines && s.lines >= Math.max(...evidence.stages.map(entry=>entry.preview)) && s;
    }, { timeoutMs: 300000, intervalMs: 300 });
    evidence.result = final;
    evidence.elapsed = Date.now() - started;
    if (profile) {
      const { profile: cpu } = await cdp.send("Profiler.stop",{},sessionId);
      const summary = new Map();
      for (const {callFrame:frame, hitCount} of cpu.nodes) {
        const label = frame.url.endsWith(".wasm") || frame.url.startsWith("wasm:") ? "WASM" :
          [frame.url.split("/").at(-1).split("?")[0],frame.functionName,frame.columnNumber].join(" ");
        summary.set(label, (summary.get(label) ?? 0) + hitCount);
      }
      evidence.cpu = [...summary.entries()].sort((a,b) => b[1] - a[1]).slice(0,40);
      console.log(evidence.cpu.slice(0,10));
    }
    await cdp.send("Network.disable",{},sessionId);
    check("扫描完成", !final.stage);
    check("重试后 OCR Worker 持续处理画面", workersAtProgress === 1);
    check("完成后释放 OCR Worker", await waitFor("完成后释放", () => workers.size === 0));
    check("预览可见", evidence.stages.some(stage=>stage.preview > 0));
    check("读取完整画面字幕", final.tracks.some(label=>label.includes("画面字幕")) && final.lines > 10);
    check("播放器保持暂停", final.paused);
    check("记录额外视频流量", evidence.mediaBytes > 0);
    const lines = await cdp.evaluate(`[...document.querySelectorAll("${list} .biliscript-reading-item")].map(row=>({
      from:Number(row.dataset.seconds), text:row.lastElementChild.textContent.trim()
    }))`);
    evidence.lines = lines;
    check("已知短句", lines.some(line=>line.text.includes("想想") && Math.abs(line.from-114.6667)<0.25));
    await screenshot(cdp, path.join(out,"ready.png"));
    const reviewLine = process.argv.includes("--review");
    if (reviewLine) await worker.evaluate("chrome.storage.sync.set({ocrEnabled:false})");
    const previous = await cdp.evaluate("performance.timeOrigin");
    await cdp.send("Page.reload", {ignoreCache:true});
    await waitFor("重载且阅读面板恢复", () => cdp.evaluate(`performance.timeOrigin !== ${previous} && !!document.querySelector("#biliscript-reading-view.open")`));
    const cached = await waitFor("复用缓存", async () => {
      const s = await status();
      return (s.lines === lines.length || s.stage) && s;
    });
    check("重载复用缓存", cached.lines > 0 && !cached.stage && cached.tracks.some(label=>label.includes("画面字幕")) &&
      await cdp.evaluate('document.querySelector("#biliscript-reading-subtitle-select").selectedOptions[0]?.textContent.includes("画面字幕")'));
    if (reviewLine) {
      const marker = ".biliscript-ocr-uncertain[data-ocr-at='278.3125']";
      const range = await waitFor("已缓存的存疑句", () => cdp.evaluate(`(() => {
        const el = document.querySelector("${marker}");
        if (!el) return null;
        el.scrollIntoView({block:"center",behavior:"instant"});
        return {from:Number(el.dataset.ocrAt),to:Number(el.dataset.ocrEnd)};
      })()`));
      console.log("核对字幕",range);
      await click(cdp, marker);
      await waitFor("打开字幕编辑框", () => cdp.evaluate('!!document.querySelector(".biliscript-subtitle-editor textarea")'));
      check("直接编辑无需定位", !(await status()).stage);
      await click(cdp, ".biliscript-subtitle-editor button", "框选识别");
      const review = await waitFor("核对单句画面", async () => {
        const s = await status();
        return s.choices && s;
      });
      check("重扫前保留原轨", review.lines === lines.length && review.preview === 0);
      check("单句复核保持自动识别关闭", await worker.evaluate('chrome.storage.sync.get("ocrEnabled").then(s=>s.ocrEnabled === false)'));
      await frameChoice(cdp,"review");
      const retry = await waitFor("选区没有对白", async () => {
        const s = await status();
        return s.choices && s.stage.includes("选区内未识别到") && s;
      });
      check("空选区可重选并保留旧字幕", retry.lines === lines.length);
      await click(cdp, task + " button", "这段没有对白字幕");
      const reviewed = await waitFor("单句识别完成", async () => {
        const s = await status();
        return !s.stage && s.lines && s;
      });
      const kept = await cdp.evaluate(`[...document.querySelectorAll("${list} .biliscript-reading-item")].map(row=>({
        from:Number(row.dataset.seconds), text:row.lastElementChild.textContent.trim()
      }))`);
      const outside = line => line.from < range.from || line.from >= range.to;
      check("只移除已确认无对白的存疑句", reviewed.lines === lines.length - 1 && JSON.stringify(lines.filter(outside)) === JSON.stringify(kept));
      evidence.review = {range, stage:review.stage, lines:kept.filter(line=>!outside(line))};
    }
    check("扩展无异常", evidence.errors.length === 0);
  } finally {
    evidence.last = await status().catch(()=>null);
    console.log(evidence.last, evidence.errors);
    await screenshot(cdp, path.join(out,"last.png")).catch(()=>{});
    await cdp.evaluate('document.querySelectorAll("video,audio").forEach(v=>{v.pause();v.removeAttribute("src");v.load()})').catch(()=>{});
  }
}

try {
  await withBrowser({ headless:!download }, run);
} finally {
  await writeEvidence(out, evidence);
}
