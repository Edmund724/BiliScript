#!/usr/bin/env node
import { readFileSync } from "node:fs";
import path from "node:path";
import { build } from "esbuild";
import {
  DEFAULT_DIST,
  artifactDir,
  attachPage,
  log,
  screenshot,
  waitFor,
  withBrowser,
  writeEvidence
} from "../harness.mjs";

const NAME = "bili-bewlycat-topbar";
const OUT_DIR = artifactDir(path.join("scenarios", NAME));
const css = ["tokens-primitive.css", "reader.css", "reader-gate.css"]
  .map((file) => readFileSync(path.join(DEFAULT_DIST, "entry", "styles", file), "utf8"))
  .join("\n");

const controller = await build({
  stdin: {
    contents: `import { openScriptHost } from "./reader/script-host.ts";
      openScriptHost();`,
    resolveDir: path.resolve("apps/extension/src")
  },
  bundle: true, write: false, platform: "browser", minify: true
});

const html = `<!doctype html>
<html data-biliscript-reader-mode="1">
<head>
<meta charset="utf-8">
<style>${css}</style>
<style>
  html, body { margin: 0; height: 100%; background: #eef1f5; }
  .right-container { position: absolute; left: 860px; right: 0; top: 72px; height: 2400px; }
</style>
</head>
<body data-biliscript-reader-mode="1">
  <div class="right-container"></div>
  <div id="bewly"></div><template id="topbar">
<style>
  .closed { display: none; }
  .top-bar-layer { position: relative; z-index: 1004; }
  .top-bar { position: fixed; top: 0; left: 0; right: 0; height: 64px; z-index: 999; background: #fff; }
  .top-bar.hide { transform: translateY(-125%); }
  .right-side-item { position: absolute; top: 8px; width: 46px; height: 46px; }
  .bew-popover { position: absolute; top: 50px; right: 0; width: 420px; height: 360px; background: #fafafa; }
  .search-wrap { position: fixed; top: 8px; left: 50%; width: 500px; margin-left: -250px; }
  .search-wrap input { width: 100%; height: 44px; box-sizing: border-box; }
  .search-popover { position: absolute; top: 50px; left: 0; width: 500px; height: 320px; background: #fff; }
</style>
  <div class="top-bar-layer">
    <header class="top-bar">
      <div class="search-popover closed"></div>
      <div class="top-bar-logo" style="position:absolute;top:8px;left:16px">
        <a id="logo" class="logo">logo</a>
        <div id="channelsPop" class="bew-popover" style="display:none;left:760px;right:auto;top:52px;width:500px"></div>
        <div id="pinnedPanel" class="pinned-panel bew-popover bew-popover-surface" style="display:none;left:760px;right:auto;top:52px;width:420px;height:300px"></div>
      </div>
      <div id="search-wrap" class="search-wrap">
        <input id="searchInput" aria-label="搜索">
        <div id="searchDropdown" class="search-popover bew-popover-surface" style="display:none"></div>
      </div>
      <div id="favoritesItem" class="right-side-item" style="right:120px">
        <button id="favoritesButton">收藏</button>
        <div id="favoritesPop" class="bew-popover" style="display:none"></div>
      </div>
      <div id="avatarItem" class="avatar right-side-item" style="right:20px">
        <button id="avatarButton">头像</button>
        <div id="avatarPop" class="bew-popover" style="display:none;width:360px;height:420px"></div>
      </div>
      <div id="momentsItem" class="right-side-item" style="right:180px">
        <button id="momentsButton">动态</button>
        <div id="momentsPop" class="bew-popover" style="display:none"></div>
      </div>
    </header>
  </div>
  </template>
  <div id="biliscript-reading-view" class="open" data-biliscript-reader-ready="1" data-biliscript-reader-restore="1">
    <div class="biliscript-reading-script-panel">
      <div id="biliscript-reading-tabbody-subtitle" class="biliscript-reading-tab-body is-active">
        <div class="biliscript-reading-main">
          <div class="biliscript-reading-subtitle"><div style="height:3200px"></div></div>
        </div>
      </div>
    </div>
    <div class="biliscript-reading-resize-handle"></div>
  </div>
</body>
</html>`;

async function clickFavorites(cdp, { x, y, hit }) {
  if (!hit) return false;
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
  return cdp.evaluate(`(() => {
    const host = document.getElementById("bewly");
    const root = host.shadowRoot;
    const popup = root.getElementById("favoritesPop");
    const rect = popup.getBoundingClientRect();
    const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
    return rect.width > 0 && rect.height > 0 && document.elementFromPoint(x, y) === host &&
      popup.contains(root.elementFromPoint(x, y));
  })()`);
}

await withBrowser({ loadExtension: false, muted: true }, async (ctx) => {
  const { cdp, target } = await attachPage(ctx.browser);
  ctx.cdps = [cdp];
  await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  await cdp.send("Page.setDocumentContent", { frameId: target.id, html });

  await cdp.evaluate(`(() => {
    const root = document.getElementById("bewly").attachShadow({ mode: "open" });
    root.append(document.getElementById("topbar").content);
    const bar = root.querySelector(".top-bar");
    let previous = scrollY;
    window.addEventListener("scroll", () => {
      bar.classList.toggle("hide", scrollY > previous);
      previous = scrollY;
    });
    root.getElementById("favoritesButton").addEventListener("click", event => {
      if (event.isTrusted) root.getElementById("favoritesPop").style.removeProperty("display");
    });
  })()`);

  await cdp.evaluate(controller.outputFiles[0].text);

  const checks = [];
  const verify = async (name, setup, expect) => {
    const result = await cdp.evaluate(`(async () => {
      const host = document.getElementById("bewly");
      const root = host.shadowRoot;
      const view = document.getElementById("biliscript-reading-view");
      const resetPopovers = () => {
        for (const id of ["favoritesItem", "avatarItem", "momentsItem", "logo"]) {
          root.getElementById(id).classList.remove("active", "hover", "activated");
        }
        for (const id of ["favoritesPop", "avatarPop", "momentsPop", "channelsPop", "pinnedPanel", "searchDropdown"]) {
          root.getElementById(id).style.display = "none";
        }
        root.getElementById("searchInput").blur();
      };
      resetPopovers();
      ${setup}
      await new Promise(requestAnimationFrame);
      const popup = root.querySelector(${JSON.stringify(expect.popup)});
      const rect = popup.getBoundingClientRect();
      const stack = document.elementsFromPoint(${expect.x}, ${expect.y});
      const top = stack[0];
      const inner = root.elementsFromPoint(${expect.x}, ${expect.y})[0];
      return {
        zIndex: Number(getComputedStyle(view).zIndex),
        hitPopup: top === host && (popup === inner || popup.contains(inner)),
        hitReadingView: view === top || view.contains(top),
        topTag: top ? top.tagName + "." + top.className : null,
        popupVisible: rect.width > 0 && rect.height > 0 && getComputedStyle(popup).display !== "none",
        point: [${expect.x}, ${expect.y}]
      };
    })()`);
    const ok = expect.hit === "popup"
      ? result.popupVisible && result.zIndex < 1004 && result.hitPopup
      : result.zIndex > 1004 && result.hitReadingView;
    checks.push({ name, ok, ...result });
    log(`${ok ? "PASS" : "FAIL"} ${name} ${JSON.stringify(result)}`);
  };

  await verify(
    "baseline",
    "",
    { popup: "#favoritesPop", x: 1300, y: 200, hit: "reading-view" }
  );
  await verify(
    "hidden-v-show-popovers",
    `root.getElementById("favoritesPop").setAttribute("style", "display:none;position:absolute;top:50px;right:0;width:420px;height:360px;background:#fafafa");
     root.getElementById("momentsPop").style.display = "none";`,
    { popup: "#favoritesPop", x: 1300, y: 200, hit: "reading-view" }
  );
  await verify(
    "right-side-active-popover",
    `root.getElementById("favoritesItem").classList.add("active");
     root.getElementById("favoritesPop").style.removeProperty("display");`,
    { popup: "#favoritesPop", x: 1300, y: 200, hit: "popup" }
  );
  await verify(
    "avatar-hover-popover",
    `root.getElementById("avatarItem").classList.add("hover");
     root.getElementById("avatarPop").style.removeProperty("display");`,
    { popup: "#avatarPop", x: 1300, y: 200, hit: "popup" }
  );
  await verify(
    "logo-channels-popover",
    `root.getElementById("logo").classList.add("activated");
     root.getElementById("channelsPop").style.removeProperty("display");`,
    { popup: "#channelsPop", x: 1000, y: 200, hit: "popup" }
  );
  await verify(
    "pinned-channels-popover",
    `root.getElementById("pinnedPanel").style.removeProperty("display");`,
    { popup: "#pinnedPanel", x: 1000, y: 200, hit: "popup" }
  );
  await verify(
    "search-focus-dropdown",
    `root.getElementById("searchInput").focus();
     root.getElementById("searchDropdown").style.removeProperty("display");`,
    { popup: "#searchDropdown", x: 950, y: 200, hit: "popup" }
  );
  await verify(
    "closed",
    "",
    { popup: "#searchDropdown", x: 950, y: 200, hit: "reading-view" }
  );

  const layout = await cdp.evaluate(`(async () => {
    const view = document.getElementById("biliscript-reading-view");
    const tab = document.getElementById("biliscript-reading-tabbody-subtitle");
    const list = tab.querySelector(".biliscript-reading-subtitle");
    list.scrollTop = 420;
    await new Promise(requestAnimationFrame);
    tab.hidden = true;
    tab.classList.remove("is-active");
    await new Promise(requestAnimationFrame);
    const hidden = getComputedStyle(tab).contentVisibility;
    tab.hidden = false;
    tab.classList.add("is-active");
    await new Promise(requestAnimationFrame);
    const handle = view.querySelector(".biliscript-reading-resize-handle");
    const x = view.getBoundingClientRect().left - 2;
    return {
      scrollTop: list.scrollTop, hidden, filter: getComputedStyle(view).backdropFilter,
      handleHit: document.elementFromPoint(x, 200) === handle
    };
  })()`);
  const ok = layout.scrollTop === 420 && layout.hidden === "hidden" && layout.filter === "none" && layout.handleHit;
  checks.push({ name: "reader-layout", ok, ...layout });
  log(`${ok ? "PASS" : "FAIL"} reader-layout ${JSON.stringify(layout)}`);

  const scrollPage = async top => cdp.evaluate(`(async () => {
    const end = new Promise(resolve => document.addEventListener("scrollend", resolve, { once: true }));
    scrollTo(0, ${top});
    await end;
    await new Promise(requestAnimationFrame);
    const host = document.getElementById("bewly");
    const root = host.shadowRoot;
    const bar = root.querySelector(".top-bar").getBoundingClientRect();
    const view = document.getElementById("biliscript-reading-view").getBoundingClientRect();
    const button = root.getElementById("favoritesButton");
    const rect = button.getBoundingClientRect();
    const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
    return {
      scrollY, barBottom: bar.bottom, panelTop: view.top, panelBottom: view.bottom, height: innerHeight,
      x, y, hit: rect.width > 0 && rect.height > 0 && document.elementFromPoint(x, y) === host &&
        button.contains(root.elementFromPoint(x, y))
    };
  })()`);
  const down = await scrollPage(720);
  const up = await scrollPage(180);
  const aligned = down.scrollY === 720 && down.barBottom <= 0 && down.panelTop === up.barBottom && down.panelBottom === down.height &&
    up.scrollY === 180 && up.barBottom > 0 && up.panelTop === up.barBottom && up.panelBottom === up.height && up.hit;
  checks.push({ name: "scroll-reveal", ok: aligned, down, up });
  log(`${aligned ? "PASS" : "FAIL"} scroll-reveal ${JSON.stringify({ down, up })}`);
  const hit = await clickFavorites(cdp, up);
  checks.push({ name: "scroll-reveal-click", ok: hit });
  log(`${hit ? "PASS" : "FAIL"} scroll-reveal-click`);

  await screenshot(cdp, path.join(OUT_DIR, "bewlycat-topbar.png"));
  const checkTop = async (name, setup, expected) => {
    await cdp.evaluate(setup);
    const measure = () => cdp.evaluate('document.getElementById("biliscript-reading-view").getBoundingClientRect().top');
    const matched = await waitFor(name, async () => await measure() === expected, { timeoutMs: 1500, intervalMs: 30 })
      .catch(() => false);
    const actual = await measure();
    checks.push({ name, ok: matched, expected, actual });
    log(`${matched ? "PASS" : "FAIL"} ${name} expected=${expected} actual=${actual}`);
  };
  await cdp.evaluate(`const layer = document.getElementById("bewly").shadowRoot.querySelector(".top-bar-layer");
    const header = layer.querySelector(".top-bar");`);
  await checkTop("header-resize", 'header.style.height = "80px"', 80);
  await checkTop("header-remove", "header.remove()", 0);
  await checkTop("header-remount", "layer.append(header)", 80);

  await writeEvidence(OUT_DIR, { failed: checks.filter((entry) => !entry.ok).map((entry) => entry.name), checks });
  if (checks.some((entry) => !entry.ok)) process.exitCode = 1;
});
