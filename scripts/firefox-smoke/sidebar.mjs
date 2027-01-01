async function toggleSidebar(client) {
  await client.send("WebDriver:PerformActions", {
    actions: [{
      type: "key", id: "keyboard", actions: [
        { type: "keyDown", value: "\uE00A" },
        { type: "keyDown", value: "r" },
        { type: "keyUp", value: "r" },
        { type: "keyUp", value: "\uE00A" }
      ]
    }]
  });
}

export async function checkFirefoxSidebar({ client, findAndClick, waitFor, record, videoUrl, otherVideoUrl }) {
  await client.send("WebDriver:Navigate", { url: videoUrl });
  const openPageReader = async () => {
    await findAndClick(client, "#biliscript-script-button", "page-reader");
    await waitFor("page overlay open", () => client.executeSync(`
      return !!document.querySelector('#biliscript-reading-view.open[data-biliscript-reader-ready="1"]');
    `));
  };
  const waitForClosedOverlay = () => waitFor("page overlay closed", () =>
    client.executeSync('return !document.querySelector("#biliscript-reading-view.open");'));
  await openPageReader();
  await findAndClick(client, "#biliscript-reading-chat-history-btn", "sidebar-open-history");
  await findAndClick(client, "#biliscript-reading-settings-btn", "sidebar-settings");
  await findAndClick(client, "#openAppearanceBtn", "sidebar-appearance");
  const hint = await waitFor("sidebar toggle label", () => client.executeSync(`
    const toggle = document.querySelector("#readerSplitLayout");
    const note = document.getElementById(toggle?.getAttribute("aria-describedby"));
    const label = note?.parentElement;
    const text = label?.firstChild;
    if (!text || !note.offsetWidth) return null;
    const range = document.createRange();
    range.selectNodeContents(text);
    const box = note.getBoundingClientRect();
    const control = toggle.parentElement.getBoundingClientRect();
    return { text: note.textContent, below: box.top >= range.getBoundingClientRect().bottom - 1, left: box.right <= control.left };
  `));
  await findAndClick(client, '[data-settings-item="browser-side-panel"] .biliscript-toggle-track', "sidebar-enable");
  await waitFor("sidebar mode enabled", () => client.executeSync('return document.querySelector("#readerSplitLayout").checked;'));
  await findAndClick(client, "#biliscript-reading-settings-back-btn", "sidebar-back-from-appearance");
  await waitFor("settings root", () => client.executeSync('return !document.getElementById("biliscriptSettingsRootView").hidden;'));
  await findAndClick(client, "#biliscript-reading-settings-back-btn", "sidebar-close-settings");
  await findAndClick(client, "#biliscript-reading-close-btn", "close-overlay");
  await waitForClosedOverlay();
  await openPageReader();
  record("fx-page-fallback-and-sidebar-hint", hint.below && hint.left && hint.text.includes("BiliScript"), hint);

  await client.send("WebDriver:SwitchToWindow", { handle: await client.getWindowHandle(), focus: true });
  await client.setContext("chrome");
  const action = '[data-extensionid="biliscript@edmund724.github.io"] .unified-extensions-item-action-button';
  await findAndClick(client, "#unified-extensions-button", "open extension menu");
  await findAndClick(client, action, "open sidebar");
  await client.setContext("content");
  await waitForClosedOverlay();
  await findAndClick(client, "#biliscript-script-button", "reuse current sidebar");
  await client.setContext("chrome");
  const readSidebar = (subtitle) => waitFor("sidebar displaying " + subtitle, () => client.executeAsync(`
    const done = arguments[arguments.length - 1];
    const panel = window.SidebarController.browser.contentDocument.querySelector("browser");
    const actor = panel?.browsingContext?.currentWindowGlobal?.getActor("MarionetteCommands");
    if (!actor) return done(null);
    actor.executeScript(\`
      const root = document.getElementById("biliscriptSidePanelRoot");
      const reader = document.getElementById("biliscript-reading-view");
      if (root?.dataset.sidePanelState !== "mounted" || !reader?.classList.contains("open") ||
          !reader.textContent.includes(arguments[0])) return null;
      return { tabId: root.dataset.tabId, width: reader.offsetWidth, mode: root.dataset.sidePanelState };
    \`, [arguments[0]], {}).then(done, () => done(null));
  `, [subtitle]));
  const sidebar = await readSidebar("第一句已校对");
  await client.setContext("content");
  await waitForClosedOverlay();
  const original = await client.getWindowHandle();
  const { handle } = await client.send("WebDriver:NewWindow", { type: "tab" });
  await client.send("WebDriver:SwitchToWindow", { handle, focus: true });
  await client.send("WebDriver:Navigate", { url: otherVideoUrl });
  await client.setContext("chrome");
  const other = await readSidebar("独立窗口冒烟字幕第一句");
  await client.setContext("content");
  await client.send("WebDriver:CloseWindow", {});
  await client.send("WebDriver:SwitchToWindow", { handle: original, focus: true });
  await client.setContext("chrome");
  const restored = await readSidebar("第一句已校对");
  await toggleSidebar(client);
  await waitFor("sidebar closed", () => client.executeSync("return !window.SidebarController.isOpen;"));
  await client.setContext("content");
  await openPageReader();
  await client.setContext("chrome");
  await toggleSidebar(client);
  await waitFor("shortcut opens sidebar", () => client.executeSync("return window.SidebarController.isOpen;"));
  await client.setContext("content");
  await waitForClosedOverlay();
  record("fx-sidebar-open-close-and-return-to-page",
    Number(sidebar.tabId) > 0 && sidebar.width > 0 && other.tabId !== sidebar.tabId && restored.tabId === sidebar.tabId,
    { sidebar, other, restored });
  await client.setContext("chrome");
  await toggleSidebar(client);
  await waitFor("video sidebar closed", () => client.executeSync("return !window.SidebarController.isOpen;"));
  await client.setContext("content");
  await client.send("WebDriver:Navigate", { url: new URL("/", videoUrl).href });
  await client.setContext("chrome");
  await findAndClick(client, "#unified-extensions-button", "open extension menu on a non-video page");
  await findAndClick(client, action, "open general sidebar");
  const general = await waitFor("general chat in native sidebar", () => client.executeAsync(`
    const done = arguments[arguments.length - 1];
    const panel = window.SidebarController.browser.contentDocument?.querySelector("browser");
    const actor = panel?.browsingContext?.currentWindowGlobal?.getActor("MarionetteCommands");
    if (!actor) return done(null);
    actor.executeScript(\`
      const doc = document.querySelector(".general-chat-frame")?.contentDocument;
      const card = doc?.querySelector(".chat-input-card");
      if (!card?.offsetWidth || !doc.querySelector(".general-page-add")) return null;
      return { width: doc.documentElement.clientWidth, composer: card.offsetWidth,
        title: doc.querySelector(".general-chat-title")?.textContent,
        videoTabs: doc.querySelector(".biliscript-reading-tabs")?.offsetWidth };
    \`, [], {}).then(done, () => done(null));
  `));
  record("fx-general-sidebar-on-non-video-page", general.composer >= general.width - 48 &&
    general.title === "通用对话" && !general.videoTabs, general);
  await client.setContext("content");
}
