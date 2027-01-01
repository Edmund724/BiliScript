import { describe, expect, it, vi } from "vitest";
import { expandSlashSkillTurn } from "../../apps/extension/src/chat/slash-skills.js";
import { createChatSlashSkillsUi } from "../../apps/extension/src/reader/chat/slash-skills-ui.js";
import { createReaderChatComposer } from "@biliscript/reader/views/chat-tab-composer";
import { createDetachedRealm } from "../helpers/detached-realm.js";

function setupComposerDom(targetDoc: Document = document) {
  targetDoc.body.innerHTML = `
    <div class="chat-input-card">
      <div id="biliscript-reading-chat-slash-menu" class="chat-slash-menu" role="listbox" aria-label="视频技能菜单" hidden></div>
      <div class="chat-input-editor">
        <div class="chat-input-backdrop" aria-hidden="true"></div>
        <textarea id="biliscript-reading-chat-input" rows="1" placeholder="聊聊这个视频，@ 引用，/ 调用技能"></textarea>
      </div>
      <button id="biliscript-reading-chat-send-btn" type="button" disabled></button>
    </div>
  `;
  return {
    menu: targetDoc.getElementById("biliscript-reading-chat-slash-menu") as HTMLElement,
    editor: targetDoc.querySelector(".chat-input-editor") as HTMLElement,
    backdrop: targetDoc.querySelector(".chat-input-backdrop") as HTMLElement,
    input: targetDoc.getElementById("biliscript-reading-chat-input") as HTMLTextAreaElement,
    sendBtn: targetDoc.getElementById("biliscript-reading-chat-send-btn") as HTMLButtonElement
  };
}

describe("输入框 /slash 技能浮层与行内高亮交互", () => {
  it("键入前导 / 弹出菜单，支持键盘筛选、Enter/Tab 行内回填高亮且不直接发车，支持空补充直接回车发送", async () => {
    const { menu, editor, backdrop, input, sendBtn } = setupComposerDom();
    const sendTurn = vi.fn().mockImplementation(async () => {
      input.value = "";
      return "accepted";
    });

    const onInputMutated = vi.fn();
    const slashUi = createChatSlashSkillsUi({
      input,
      menu,
      backdrop,
      onAttachedChange: () => composer.updateSendBtnState(),
      onInputMutated
    });
    slashUi.setCustomSkills([
      {
        id: "custom:tldr",
        command: "tldr",
        name: "三句速览",
        description: "三句话提炼核心结论",
        template: "请用三句话概括当前视频的核心结论。"
      }
    ]);

    const composer = createReaderChatComposer({
      els: { input, sendBtn },
      chatRuntime: {
        sendTurn,
        isTurnActive: () => false,
        stopActiveStream: vi.fn()
      },
      hasAttachedSkill: () => slashUi.hasAttachedSkill(),
      onInputKeyDown: (e) => slashUi.handleInputKeyDown(e),
      prepareManualSend: (rawText) => {
        const attached = slashUi.getAttachedSkill();
        if (!attached) return null;
        const expanded = expandSlashSkillTurn(attached, slashUi.extractSupplement(rawText), {
          site: "bilibili",
          customSkills: slashUi.getCustomSkills()
        });
        return {
          text: expanded.historyContent,
          options: {
            slashSkill: expanded.skillMeta,
            userInput: expanded.userInput,
            outgoingPrompt: expanded.outgoingPrompt,
            turnKind: expanded.turnKind,
            forceWebSearch: expanded.forceWebSearch
          }
        };
      },
      onManualPromptAccepted: () => slashUi.syncFromInput()
    });

    composer.bind();
    slashUi.bind();

    input.focus();
    input.value = "/";
    input.setSelectionRange(1, 1);
    input.dispatchEvent(new Event("input", { bubbles: true }));

    expect(menu.hidden).toBe(false);
    expect(input.getAttribute("aria-expanded")).toBe("true");
    const items = menu.querySelectorAll<HTMLButtonElement>('[role="option"]');
    expect(items.length).toBe(8);
    expect(items[0]?.dataset.slashCommand).toBe("note");
    expect(items[0]?.getAttribute("aria-selected")).toBe("true");

    input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    expect(items[1]?.getAttribute("aria-selected")).toBe("true");
    expect(input.getAttribute("aria-activedescendant")).toBe(items[1]?.id);

    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    expect(sendTurn).not.toHaveBeenCalled();
    expect(onInputMutated).toHaveBeenCalledTimes(1);
    expect(menu.hidden).toBe(true);
    expect(input.value).toBe("/fact-check ");
    expect(editor.classList.contains("has-slash-highlight")).toBe(true);
    expect(backdrop.querySelector(".chat-input-slash-token")?.textContent).toBe("/fact-check");
    expect(sendBtn.disabled).toBe(false);
    expect(document.activeElement).toBe(input);

    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await Promise.resolve();
    expect(sendTurn).toHaveBeenCalledTimes(1);
    const [historyText, opts] = sendTurn.mock.calls[0]!;
    expect(historyText).toBe("/fact-check");
    expect(opts.slashSkill?.command).toBe("fact-check");
    expect(opts.userInput).toBe("");
    expect(opts.forceWebSearch).toBe(true);
    expect(opts.outgoingPrompt).toContain("事实核查");
    expect(slashUi.hasAttachedSkill()).toBe(false);
    expect(editor.classList.contains("has-slash-highlight")).toBe(false);
  });

  it("支持 Tab 选中自定义技能、整块 Backspace 删除、追加限定词同行发送与 Escape 关闭菜单", async () => {
    const { menu, editor, backdrop, input, sendBtn } = setupComposerDom();
    const sendTurn = vi.fn().mockImplementation(async () => {
      input.value = "";
      return "accepted";
    });

    const onInputMutated = vi.fn();
    const slashUi = createChatSlashSkillsUi({
      input,
      menu,
      backdrop,
      onAttachedChange: () => composer.updateSendBtnState(),
      onInputMutated
    });
    slashUi.setCustomSkills([
      {
        id: "custom:arch",
        command: "arch",
        name: "架构拆解",
        description: "拆解系统分层与数据流",
        template: "请按系统架构与数据流拆解本视频方案。"
      }
    ]);

    const composer = createReaderChatComposer({
      els: { input, sendBtn },
      chatRuntime: {
        sendTurn,
        isTurnActive: () => false,
        stopActiveStream: vi.fn()
      },
      hasAttachedSkill: () => slashUi.hasAttachedSkill(),
      onInputKeyDown: (e) => slashUi.handleInputKeyDown(e),
      prepareManualSend: (rawText) => {
        const attached = slashUi.getAttachedSkill();
        if (!attached) return null;
        const expanded = expandSlashSkillTurn(attached, slashUi.extractSupplement(rawText), {
          site: "bilibili",
          customSkills: slashUi.getCustomSkills()
        });
        return {
          text: expanded.historyContent,
          options: {
            slashSkill: expanded.skillMeta,
            userInput: expanded.userInput,
            outgoingPrompt: expanded.outgoingPrompt
          }
        };
      },
      onManualPromptAccepted: () => slashUi.syncFromInput()
    });
    composer.bind();
    slashUi.bind();

    input.value = "/ar";
    input.setSelectionRange(3, 3);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(menu.hidden).toBe(false);

    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(menu.hidden).toBe(true);
    expect(input.value).toBe("/ar");

    input.value = "/arch";
    input.setSelectionRange(5, 5);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(menu.hidden).toBe(false);

    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
    expect(slashUi.getAttachedSkill()?.command).toBe("arch");
    expect(input.value).toBe("/arch ");
    expect(editor.classList.contains("has-slash-highlight")).toBe(true);

    input.value = "/arch 只看缓存一致性部分";
    input.setSelectionRange(6, 6);
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true }));
    expect(input.value).toBe("只看缓存一致性部分");
    expect(slashUi.hasAttachedSkill()).toBe(false);
    expect(editor.classList.contains("has-slash-highlight")).toBe(false);

    slashUi.attachSkill({ id: "custom:arch", command: "arch", name: "架构拆解", source: "custom" });
    expect(input.value).toBe("/arch 只看缓存一致性部分");
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await Promise.resolve();
    expect(sendTurn).toHaveBeenCalledTimes(1);
    expect(sendTurn.mock.calls[0]?.[0]).toBe("/arch 只看缓存一致性部分");
    expect(sendTurn.mock.calls[0]?.[1]?.outgoingPrompt).toContain("请按系统架构与数据流拆解本视频方案。");
    expect(sendTurn.mock.calls[0]?.[1]?.outgoingPrompt).toContain("只看缓存一致性部分");
  });

  it("在独立窗口跨文档 DOM 中行内高亮与选择菜单无跨文档焦点泄漏", () => {
    const realm = createDetachedRealm();
    try {
      const { menu, editor, backdrop, input } = setupComposerDom(realm.doc);
      expect(input instanceof window.HTMLTextAreaElement).toBe(false);

      const slashUi = createChatSlashSkillsUi({ input, menu, backdrop });
      slashUi.bind();

      input.focus();
      input.value = "/cl";
      input.setSelectionRange(3, 3);
      input.dispatchEvent(new (realm.win as unknown as { Event: typeof Event }).Event("input", { bubbles: true }));
      expect(menu.hidden).toBe(false);

      const option = menu.querySelector<HTMLButtonElement>('[data-slash-command="clips"]')!;
      expect(option.ownerDocument).toBe(realm.doc);
      option.click();

      const token = backdrop.querySelector<HTMLElement>(".chat-input-slash-token")!;
      expect(token.ownerDocument).toBe(realm.doc);
      expect(token.dataset.slashCommand).toBe("clips");
      expect(editor.classList.contains("has-slash-highlight")).toBe(true);
      expect(input.value).toBe("/clips ");
      expect(realm.doc.activeElement).toBe(input);
      expect(document.activeElement).not.toBe(input);
    } finally {
      realm.close();
    }
  });

  it("invokeSkillPicker 在空输入、已有草稿正文、已有前导 /技能 三种状态下均无损唤起 / 技能浮层", () => {
    const { menu, input } = setupComposerDom();
    let videoAvailable = true;
    const slashUi = createChatSlashSkillsUi({
      input,
      menu,
      isVideoContextAvailable: () => videoAvailable
    });
    slashUi.bind();

    input.value = "";
    slashUi.invokeSkillPicker();
    expect(input.value).toBe("/");
    expect(input.selectionStart).toBe(1);
    expect(document.activeElement).toBe(input);
    expect(menu.hidden).toBe(false);

    slashUi.closeMenu();
    input.value = "只看第三节";
    slashUi.invokeSkillPicker();
    expect(input.value).toBe("/ 只看第三节");
    expect(input.selectionStart).toBe(1);
    expect(menu.hidden).toBe(false);
    const clipsOption = menu.querySelector<HTMLButtonElement>('[data-slash-command="clips"]')!;
    clipsOption.click();
    expect(input.value).toBe("/clips 只看第三节");
    expect(menu.hidden).toBe(true);

    slashUi.invokeSkillPicker();
    expect(input.value).toBe("/ 只看第三节");
    expect(input.selectionStart).toBe(1);
    expect(menu.hidden).toBe(false);
    const noteOption = menu.querySelector<HTMLButtonElement>('[data-slash-command="note"]')!;
    noteOption.click();
    expect(input.value).toBe("/note 只看第三节");

    videoAvailable = false;
    input.value = "保留草稿";
    slashUi.invokeSkillPicker();
    expect(input.value).toBe("/ 保留草稿");
    expect(menu.hidden).toBe(false);
    expect(menu.querySelector('[data-slash-command="generative_ui"]')).not.toBeNull();
    expect(menu.querySelector('[data-slash-command="note"]')).toBeNull();
  });
});
