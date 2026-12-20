import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import path from "node:path";

const selector = ".biliscript-reading-track-picker .custom-select-trigger";
const menu = "#biliscript-reading-ocr-menu";
const editor = ".biliscript-subtitle-editor";
const mainTrack = ".biliscript-bilingual-col[data-col=main] .custom-select-option";

async function setFilePickerDismissed(client, dismissed) {
  await client.setContext("chrome");
  await client.executeSync(`
    const { FilePickerHandler } = ChromeUtils.importESModule("chrome://remote/content/shared/webdriver/FilePickerHandler.sys.mjs");
    if (arguments[0]) FilePickerHandler.dismissFilePickers("local-srt");
    else FilePickerHandler.allowFilePickers("local-srt");
  `, [dismissed]);
  await client.setContext("content");
}

async function selectSrtFile(client, findAndClick, file) {
  await client.send("WebDriver:ExecuteScript", {
    sandbox: "system",
    args: [],
    script: `
      const topic = "file-input-picker-opening";
      const attachSrtPicker = input => {
        if (input.ownerDocument !== document || input.accept !== ".srt") return;
        Services.obs.removeObserver(attachSrtPicker, topic);
        input.hidden = true;
        input.id = "srt-picker";
        document.body.append(input);
      };
      Services.obs.addObserver(attachSrtPicker, topic);
    `
  });
  await setFilePickerDismissed(client, true);
  try {
    await findAndClick(client, menu + " button:last-child", "导入 SRT");
    const picker = await client.send("WebDriver:FindElement", { using: "css selector", value: "#srt-picker" });
    await client.send("WebDriver:ElementSendKeys", { id: picker.value["element-6066-11e4-a52e-4f735466cecf"], text: file });
  } finally {
    await client.executeSync("document.getElementById('srt-picker')?.remove()");
    await setFilePickerDismissed(client, false);
  }
}

async function editRow(client, findAndClick, index) {
  const row = "#biliscript-reading-subtitle [data-subtitle-index='" + index + "']";
  const { value } = await client.send("WebDriver:FindElement", { using: "css selector", value: row });
  await client.send("WebDriver:PerformActions", {
    actions: [{
      type: "pointer", id: "srt", parameters: { pointerType: "mouse" },
      actions: [{ type: "pointerMove", origin: value, x: 0, y: 0 }]
    }]
  });
  await findAndClick(client, row + " [data-edit-subtitle]", "编辑本地字幕");
}

export async function checkLocalSrt({ client, findAndClick, waitFor, record, profileDir }) {
  await findAndClick(client, selector, "打开字幕轨菜单");
  const buttons = await client.executeSync(`return Array.from(document.querySelectorAll(arguments[0]), el => el.textContent);`, [menu + " button"]);
  assert.deepEqual(buttons, ["识别画面字幕", "导入 SRT"], "Firefox 本地字幕菜单同时提供画面识别和 SRT 导入");
  const file = path.join(profileDir, "subtitle.srt");
  await writeFile(file, "1\n00:00:00,000 --> 00:00:03,000\n本地字幕第一句\n\n2\n00:00:05,000 --> 00:00:08,000\n本地字幕第二句");
  await selectSrtFile(client, findAndClick, file);
  await findAndClick(client, ".confirm-dialog-confirm", "确认导入 SRT");
  const text = () => client.executeSync(`
    return [...document.querySelectorAll("#biliscript-reading-subtitle .biliscript-reading-text")].map(el => el.textContent).join("|");
  `);
  const hasText = expected => waitFor(expected, async () => (await text()) === expected);
  await hasText("本地字幕第一句|本地字幕第二句");
  await editRow(client, findAndClick, 0);
  const id = await findAndClick(client, editor + " textarea", "校对正文");
  await client.send("WebDriver:ElementClear", { id });
  await client.send("WebDriver:ElementSendKeys", { id, text: "第一句已校对" });
  await findAndClick(client, editor + " .confirm-dialog-confirm", "保存校对");
  await hasText("第一句已校对|本地字幕第二句");
  await editRow(client, findAndClick, 1);
  await findAndClick(client, editor + " .biliscript-ocr-row button:last-child", "删除第二句");
  await findAndClick(client, editor + " .confirm-dialog-confirm", "保存删除");
  await hasText("第一句已校对");
  await client.send("WebDriver:Refresh");
  await hasText("第一句已校对");
  await findAndClick(client, selector, "切换主字幕");
  await findAndClick(client, mainTrack + "[data-value^='https:']", "切回原生字幕");
  await waitFor("恢复原生字幕", async () => (await text()).includes("独立窗口冒烟字幕第一句"));
  await findAndClick(client, selector, "打开字幕轨菜单");
  await findAndClick(client, mainTrack + "[data-value^='srt-']", "切回本地字幕");
  const restored = await hasText("第一句已校对");
  record("fx-local-srt-import-edit-and-reload", restored, { buttons, lines: await text() });
}
