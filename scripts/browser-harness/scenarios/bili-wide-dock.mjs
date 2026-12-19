import path from "node:path";
import { artifactDir, attachPage, createWorkerSession, log, screenshot, waitFor, withBrowser, writeEvidence } from "../harness.mjs";

const out = artifactDir(path.join("scenarios", "bili-wide-dock"));
const checks = [];
const sample = "https://www.bilibili.com/video/BV1mAam6tEL8/";

async function click(cdp, selector) {
  const point = await waitFor(selector, () => cdp.evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    const { x, y, width, height } = el.getBoundingClientRect();
    const px = x + width / 2;
    const py = y + height / 2;
    return width && height && el.contains(document.elementFromPoint(px, py)) && { x: px, y: py };
  })()`));
  for (const type of ["mousePressed", "mouseReleased"]) {
    await cdp.send("Input.dispatchMouseEvent", { type, ...point, button: "left", clickCount: 1 });
  }
}

await withBrowser({}, async (ctx) => {
  const { cdp } = await attachPage(ctx.browser);
  ctx.cdps = [cdp];
  const worker = createWorkerSession({ pageCdp: cdp, browser: ctx.browser });
  await worker.connect();
  ctx.cdps.push(worker.handle.cdp);
  const prefs = (settings) => worker.evaluate(`chrome.storage.sync.set(${JSON.stringify(settings)})`);
  const capture = async (name, matches) => {
    let lastGeometry;
    const geometry = await waitFor(name, async () => {
      const value = await cdp.evaluate(`(() => {
        const rect = s => document.querySelector(s)?.getBoundingClientRect();
        const player = rect(".bpx-player-container");
        const left = rect(".left-container");
        const right = rect(".right-container");
        if (!player || !left || !right) return null;
        const panel = rect("#biliscript-reading-view.open");
        const info = [...document.querySelectorAll(".video-page-card-small :is(.title, .upname, .playinfo)")]
          .map(el => el.getBoundingClientRect())
          .filter(r => r.width && r.height && r.top < innerHeight && r.bottom > 0);
        return {
          mode: document.querySelector(".bpx-player-container").dataset.screen,
          left: left.x, width: left.width, right: right.right, viewport: document.documentElement.clientWidth,
          playerX: player.x, playerY: player.y, playerWidth: player.width, playerHeight: player.height,
          panelLeft: panel?.left, panelRight: panel?.right, panelBottom: panel?.bottom,
          infoRight: Math.max(0, ...info.map(r => r.right)),
          placeholder: rect("#playerWrap")?.height,
          docked: document.documentElement.dataset.biliscriptBiliWideDock === "1",
          panel: !!panel,
          page: document.documentElement.dataset.biliscriptReaderMode,
          shell: document.querySelector("#biliscript-reading-view")?.className,
          button: document.querySelector("#biliscript-script-button")?.title
        };
      })()`);
      lastGeometry = value;
      return value && matches(value) && value;
    }).catch(async (error) => {
      checks.push({ name, failed: true, geometry: lastGeometry });
      log(`FAIL ${name} ${JSON.stringify(lastGeometry)}`);
      await screenshot(cdp, path.join(out, name + "-failed.png"));
      throw error;
    });
    checks.push({ name, geometry });
    log(`PASS ${name} ${JSON.stringify(geometry)}`);
    await screenshot(cdp, path.join(out, name + ".png"));
    return geometry;
  };
  const scroll = top => cdp.evaluate(`window.scrollTo(0, ${top})`);
  const hover = () => cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 600, y: 350 });
  const aligned = g => g.docked && g.panelRight === g.viewport && g.right <= g.panelLeft &&
    g.left === g.playerX && Math.abs(g.right - g.playerX - g.playerWidth) <= 1;
  const mini = g => g.mode === "mini" && g.playerWidth < 500 && g.playerY > 0 && g.playerY + g.playerHeight <= 900;
  const besidePanel = g => mini(g) && g.panelBottom === 900 && g.playerX >= 0 && g.playerX + g.playerWidth < g.panelLeft;
  try {
    await prefs({ autoOpenReader: false, readerSplitLayout: false });
    await cdp.send("Network.setBlockedURLs", { urls: ["*.bilivideo.com/*", "*.bilivideo.cn/*"] });
    await cdp.send("Page.navigate", { url: sample });
    await waitFor("播放器就绪", () => cdp.evaluate("!!document.querySelector('.bpx-player-ctrl-wide') && !!document.getElementById('biliscript-script-button')"));
    await cdp.evaluate("document.querySelectorAll('video,audio').forEach(v => { v.pause(); v.removeAttribute('src'); v.load(); })");
    const normal = await capture("normal", g => g.mode === "normal" && !g.panel && g.width > 0);
    const originalLayout = g => g.left === normal.left && g.width === normal.width && g.right === normal.right;
    await scroll(1300);
    const original = await capture("normal-mini", g => mini(g) && originalLayout(g));
    await scroll(0);
    await capture("normal-back", g => g.mode === "normal" && originalLayout(g));
    await hover();
    await click(cdp, ".bpx-player-ctrl-wide");
    const wide = await capture("wide", g => g.mode === "wide" && g.playerWidth > normal.playerWidth);
    await scroll(1300);
    await capture("wide-mini", g => mini(g) && g.width === wide.width);
    await scroll(0);
    await capture("wide-back", g => g.mode === "wide" && g.playerWidth === wide.playerWidth);
    await hover();
    await click(cdp, ".bpx-player-ctrl-web");
    await capture("web", g => g.mode === "web" && g.playerX === 0 && g.playerY === 0 && g.playerWidth === g.viewport);
    await hover();
    await click(cdp, ".bpx-player-ctrl-web");
    await capture("web-back", g => g.mode === "wide" && g.playerWidth === wide.playerWidth);
    await hover();
    await click(cdp, ".bpx-player-ctrl-full");
    await capture("fullscreen", g => g.mode === "full" && g.playerX === 0 && g.playerY === 0 && g.playerWidth === g.viewport);
    await hover();
    await click(cdp, ".bpx-player-ctrl-full");
    await capture("fullscreen-back", g => g.mode === "wide" && g.playerWidth === wide.playerWidth);
    await cdp.evaluate("document.getElementById('biliscript-script-button').scrollIntoView({block: 'center', behavior: 'instant'})");
    await waitFor("按钮滚动到视口中央", () => cdp.evaluate(`(() => {
      const button = document.getElementById("biliscript-script-button").getBoundingClientRect();
      return !document.fullscreenElement && Math.abs(button.y + button.height / 2 - innerHeight / 2) <= 1;
    })()`));
    await click(cdp, "#biliscript-script-button");
    const dock = await capture("dock", g => g.mode === "wide" && aligned(g) && g.playerWidth < wide.playerWidth);
    await scroll(1300);
    await capture("dock-mini", g => besidePanel(g) && g.docked && g.width === dock.width && g.left === dock.left &&
      g.right === dock.right && g.panelLeft === dock.panelLeft && g.infoRight > 0 && g.infoRight <= g.panelLeft &&
      g.placeholder === dock.placeholder);
    await prefs({ customPanelWidthEnabled: true, customPanelWidth: 540 });
    const resized = await capture("wide-resized-mini", g => besidePanel(g) && g.docked && g.panelLeft === g.viewport - 540 &&
      g.right <= g.panelLeft && g.infoRight > 0 && g.infoRight <= g.panelLeft);
    await scroll(0);
    await capture("wide-resized-back", g => g.mode === "wide" && aligned(g) && g.right === resized.right);
    await prefs({ customPanelWidthEnabled: false });
    await capture("dock-back", g => aligned(g) && g.width === dock.width && g.playerWidth === dock.playerWidth);
    await hover();
    await click(cdp, ".bpx-player-ctrl-wide");
    await capture("normal-open", g => g.panel && g.mode === "normal" && !g.docked && originalLayout(g));
    await scroll(1300);
    const shifted = await capture("normal-dock-mini", g => besidePanel(g) && g.playerY === original.playerY);
    await prefs({ customPanelWidthEnabled: true, customPanelWidth: 540 });
    await capture("resized-mini", g => besidePanel(g) && g.panelLeft === g.viewport - 540 && g.playerX < shifted.playerX);
    await click(cdp, "#biliscript-reading-close-btn");
    await capture("closed-mini", g => mini(g) && !g.panel && g.playerX === original.playerX && g.playerY === original.playerY);
    await scroll(0);
    await capture("closed-back", g => g.mode === "normal" && originalLayout(g));
    await click(cdp, "#biliscript-script-button");
    await capture("reopened", g => g.panel && g.panelLeft === g.viewport - 540);
    await scroll(1300);
    const reopened = await capture("reopened-mini", g => besidePanel(g) && g.playerY === original.playerY);
    await cdp.evaluate(`(() => {
      const player = document.querySelector(".bpx-player-container");
      player.style.right = parseFloat(getComputedStyle(player).right) + 160 + "px";
    })()`);
    await scroll(1400);
    await waitFor("小窗移动后滚动结束", () => cdp.evaluate("scrollY === 1400 && !document.querySelector('[data-biliscript-script-scrolling]')"));
    await capture("moved-mini", g => besidePanel(g) && g.playerX === reopened.playerX - 160);
    await cdp.evaluate("document.querySelector('.bpx-player-container').style.right = '700px'");
    await prefs({ customPanelWidth: 480 });
    await capture("non-overlapping-mini", g => besidePanel(g) && g.panelLeft === g.viewport - 480 &&
      g.playerX + g.playerWidth === g.viewport - 700);
  } finally {
    await writeEvidence(out, { sample, checks });
  }
});
