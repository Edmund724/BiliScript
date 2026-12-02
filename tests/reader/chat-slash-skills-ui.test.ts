import { describe, expect, it, vi } from "vitest";
import { expandSlashSkillTurn } from "../../extension/chat/slash-skills.js";
import { createChatSlashSkillsUi } from "../../extension/reader/chat-slash-skills-ui.js";
import { createReaderChatComposer } from "../../extension/reader/chat-tab-composer.js";
import { createDetachedRealm } from "../helpers/detached-realm.js";

function setupComposerDom(targetDoc: Document = document) {
  targetDoc.body.innerHTML = `
    <div class="chat-input-card">
      <div id="biliscript-reading-chat-slash-menu" class="chat-slash-menu" role="listbox" aria-label="视频技能菜单" hidden></div>
      <div id="biliscript-reading-chat-skill-bar" class="chat-skill-bar" hidden></div>
      <textarea id="biliscript-reading-chat-input" rows="1" placeholder="回车发送，Shift+Enter 换行"></textarea>
      <button id="biliscript-reading-chat-send-btn" type="button" disabled></button>
    </div>
  `;
  return {
    menu: targetDoc.getElementById("biliscript-reading-chat-slash-menu") as HTMLElement,
    skillBar: targetDoc.getElementById("biliscript-reading-chat-skill-bar") as HTMLElement,
    input: targetDoc.getElementById("biliscript-reading-chat-input") as HTMLTextAreaElement,
    sendBtn: targetDoc.getElementById("biliscript-reading-chat-send-btn") as HTMLButtonElement
  };
}

describe("输入框 /slash 技能浮层与上方挂载胶囊交互", () => {
  it("键入前导 / 弹出菜单，支持键盘筛选、Enter/Tab 挂载胶囊且不直接发车，支持空补充直接回车发送", async () => {
    const { menu, skillBar, input, sendBtn } = setupComposerDom();
    const sendTurn = vi.fn().mockResolvedValue("accepted");

    const onInputMutated = vi.fn();
    const slashUi = createChatSlashSkillsUi({
      input,
      menu,
      skillBar,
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
        const expanded = expandSlashSkillTurn(attached, rawText, {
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
      onManualPromptAccepted: () => slashUi.clearAttachedSkill()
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
    expect(input.value).toBe("");
    expect(skillBar.hidden).toBe(false);
    expect(skillBar.querySelector(".chat-skill-pill")?.getAttribute("data-slash-command")).toBe("fact-check");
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
    expect(skillBar.hidden).toBe(true);
  });

  it("支持 Tab 选中自定义技能、追加限定词发送、Escape 关闭菜单与点击移除胶囊", async () => {
    const { menu, skillBar, input, sendBtn } = setupComposerDom();
    const sendTurn = vi.fn().mockResolvedValue("accepted");

    const onInputMutated = vi.fn();
    const slashUi = createChatSlashSkillsUi({
      input,
      menu,
      skillBar,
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
        const expanded = expandSlashSkillTurn(attached, rawText, {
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
      onManualPromptAccepted: () => slashUi.clearAttachedSkill()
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

    const removeBtn = skillBar.querySelector<HTMLButtonElement>(".chat-skill-pill-remove")!;
    removeBtn.click();
    expect(slashUi.hasAttachedSkill()).toBe(false);
    expect(skillBar.hidden).toBe(true);
    expect(sendBtn.disabled).toBe(true);

    slashUi.attachSkill({ id: "custom:arch", command: "arch", name: "架构拆解", source: "custom" });
    input.value = "只看缓存一致性部分";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await Promise.resolve();
    expect(sendTurn).toHaveBeenCalledTimes(1);
    expect(sendTurn.mock.calls[0]?.[0]).toBe("/arch 只看缓存一致性部分");
    expect(sendTurn.mock.calls[0]?.[1]?.outgoingPrompt).toContain("请按系统架构与数据流拆解本视频方案。");
    expect(sendTurn.mock.calls[0]?.[1]?.outgoingPrompt).toContain("只看缓存一致性部分");
  });

  it("在独立窗口跨文档 DOM 中挂载胶囊与选择菜单无跨文档焦点泄漏", () => {
    const realm = createDetachedRealm();
    try {
      const { menu, skillBar, input } = setupComposerDom(realm.doc);
      expect(input instanceof window.HTMLTextAreaElement).toBe(false);

      const slashUi = createChatSlashSkillsUi({ input, menu, skillBar });
      slashUi.bind();

      input.focus();
      input.value = "/cl";
      input.setSelectionRange(3, 3);
      input.dispatchEvent(new (realm.win as unknown as { Event: typeof Event }).Event("input", { bubbles: true }));
      expect(menu.hidden).toBe(false);

      const option = menu.querySelector<HTMLButtonElement>('[data-slash-command="clips"]')!;
      expect(option.ownerDocument).toBe(realm.doc);
      option.click();

      const pill = skillBar.querySelector<HTMLElement>(".chat-skill-pill")!;
      expect(pill.ownerDocument).toBe(realm.doc);
      expect(pill.dataset.slashCommand).toBe("clips");
      expect(realm.doc.activeElement).toBe(input);
      expect(document.activeElement).not.toBe(input);
    } finally {
      realm.close();
    }
  });
});
