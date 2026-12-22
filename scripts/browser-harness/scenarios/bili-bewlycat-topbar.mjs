#!/usr/bin/env node
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  DEFAULT_DIST,
  artifactDir,
  attachPage,
  log,
  screenshot,
  withBrowser,
  writeEvidence
} from "../harness.mjs";

const NAME = "bili-bewlycat-topbar";
const OUT_DIR = artifactDir(path.join("scenarios", NAME));
const css = ["tokens-primitive.css", "reader.css", "reader-gate.css"]
  .map((file) => readFileSync(path.join(DEFAULT_DIST, "entry", "styles", file), "utf8"))
  .join("\n");

const html = `<!doctype html>
<html data-biliscript-reader-mode="1">
<head>
<meta charset="utf-8">
<style>${css}</style>
<style>
  html, body { margin: 0; height: 100%; background: #eef1f5; }
  .top-bar-layer { position: relative; z-index: 1004; }
  .top-bar { position: fixed; top: 0; left: 0; right: 0; height: 64px; z-index: 999; background: #fff; }
  .right-side-item { position: absolute; top: 8px; width: 46px; height: 46px; }
  .bew-popover { position: absolute; top: 50px; right: 0; width: 420px; height: 360px; background: #fafafa; }
  .search-wrap { position: fixed; top: 8px; left: 50%; width: 500px; margin-left: -250px; }
  .search-wrap input { width: 100%; height: 44px; box-sizing: border-box; }
  .search-popover { position: absolute; top: 50px; left: 0; width: 500px; height: 320px; background: #fff; }
</style>
</head>
<body data-biliscript-reader-mode="1">
  <div id="biliscript-reading-view" class="open" data-biliscript-reader-ready="1" data-biliscript-reader-restore="1"
    style="--biliscript-script-left:860px;--biliscript-script-top:72px;--biliscript-script-width:700px;--biliscript-script-height:800px">
    <div class="biliscript-reading-script-panel"></div>
  </div>
  <div class="top-bar-layer">
    <header class="top-bar">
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
</body>
</html>`;

await withBrowser({ loadExtension: false, muted: true }, async (ctx) => {
  const { cdp, target } = await attachPage(ctx.browser);
  ctx.cdps = [cdp];
  await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  await cdp.send("Page.setDocumentContent", { frameId: target.id, html });

  const checks = [];
  const verify = async (name, setup, expect) => {
    const result = await cdp.evaluate(`(() => {
      const view = document.getElementById("biliscript-reading-view");
      const resetPopovers = () => {
        for (const id of ["favoritesItem", "avatarItem", "momentsItem", "logo"]) {
          document.getElementById(id).classList.remove("active", "hover", "activated");
        }
        for (const id of ["favoritesPop", "avatarPop", "momentsPop", "channelsPop", "pinnedPanel", "searchDropdown"]) {
          document.getElementById(id).style.display = "none";
        }
        document.getElementById("searchInput").blur();
      };
      resetPopovers();
      ${setup}
      const popup = document.querySelector(${JSON.stringify(expect.popup)});
      const rect = popup.getBoundingClientRect();
      const stack = document.elementsFromPoint(${expect.x}, ${expect.y});
      const top = stack[0];
      return {
        zIndex: Number(getComputedStyle(view).zIndex),
        hitPopup: !!popup && (popup === top || popup.contains(top)),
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
    `document.getElementById("favoritesPop").setAttribute("style", "display:none;position:absolute;top:50px;right:0;width:420px;height:360px;background:#fafafa");
     document.getElementById("momentsPop").style.display = "none";`,
    { popup: "#favoritesPop", x: 1300, y: 200, hit: "reading-view" }
  );
  await verify(
    "right-side-active-popover",
    `document.getElementById("favoritesItem").classList.add("active");
     document.getElementById("favoritesPop").style.removeProperty("display");`,
    { popup: "#favoritesPop", x: 1300, y: 200, hit: "popup" }
  );
  await verify(
    "avatar-hover-popover",
    `document.getElementById("avatarItem").classList.add("hover");
     document.getElementById("avatarPop").style.removeProperty("display");`,
    { popup: "#avatarPop", x: 1300, y: 200, hit: "popup" }
  );
  await verify(
    "logo-channels-popover",
    `document.getElementById("logo").classList.add("activated");
     document.getElementById("channelsPop").style.removeProperty("display");`,
    { popup: "#channelsPop", x: 1000, y: 200, hit: "popup" }
  );
  await verify(
    "pinned-channels-popover",
    `document.getElementById("pinnedPanel").style.removeProperty("display");`,
    { popup: "#pinnedPanel", x: 1000, y: 200, hit: "popup" }
  );
  await verify(
    "search-focus-dropdown",
    `document.getElementById("searchInput").focus();
     document.getElementById("searchDropdown").style.removeProperty("display");`,
    { popup: "#searchDropdown", x: 950, y: 200, hit: "popup" }
  );

  await screenshot(cdp, path.join(OUT_DIR, "bewlycat-topbar.png"));
  await writeEvidence(OUT_DIR, { failed: checks.filter((entry) => !entry.ok).map((entry) => entry.name), checks });
  if (checks.some((entry) => !entry.ok)) process.exitCode = 1;
});
