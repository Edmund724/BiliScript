import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState } from "../setup.js";
import type { CreateReaderChatFeedbackDeps } from "../../packages/reader/src/reader/chat-notices.js";

let createReaderChatFeedback: typeof import("../../packages/reader/src/reader/chat-notices.js").createReaderChatFeedback;

beforeEach(async () => {
  resetModuleState();
  document.body.innerHTML = "";
  const module = await import("../../packages/reader/src/reader/chat-notices.js");
  createReaderChatFeedback = module.createReaderChatFeedback;
});

function makeHarness() {
  const messages = document.createElement("div");
  const inputCard = document.createElement("div");
  document.body.append(messages, inputCard);
  interface InjectedTimer {
    id: number;
    fn: () => void;
    ms: number;
    cleared: boolean;
  }
  const timers: InjectedTimer[] = [];
  let timerSeq = 0;
  const deps = {
    messages,
    inputCard,
    setTimer: vi.fn((fn: () => void, ms: number) => {
      const handle: InjectedTimer = { id: ++timerSeq, fn, ms, cleared: false };
      timers.push(handle);
      return handle;
    }),
    clearTimer: vi.fn((handle: InjectedTimer) => {
      handle.cleared = true;
      const index = timers.indexOf(handle);
      if (index >= 0) {
        timers.splice(index, 1);
      }
    }),
    scrollToBottom: vi.fn(),
    onOpenSettings: vi.fn()
  };
  const feedback = createReaderChatFeedback(deps as unknown as CreateReaderChatFeedbackDeps);
  const fireTimers = () => {
    [...timers].forEach((timer) => timer.fn());
  };
  return { messages, inputCard, deps, feedback, timers, fireTimers };
}

describe("messagesNotice / inputNotice / clearAllNotices", () => {
  it("messagesNotice 追加通知条到消息区顶部，文本走 textContent（HTML 不被解析）", () => {
    const { messages, feedback } = makeHarness();

    feedback.messagesNotice.show("<b>加粗</b>", 0);

    const notice = messages.querySelector(".chat-context-notice")!;
    expect(notice).not.toBeNull();
    expect(notice.getAttribute("role")).toBe("status");
    expect(notice.textContent).toBe("<b>加粗</b>");
    expect(notice.querySelector("b")).toBeNull();
  });

  it("重复显示去重：同槽旧通知条先移除", () => {
    const { messages, feedback } = makeHarness();

    feedback.messagesNotice.show("第一条", 0);
    feedback.messagesNotice.show("第二条", 0);

    const notices = messages.querySelectorAll(".chat-context-notice");
    expect(notices).toHaveLength(1);
    expect(notices[0].textContent).toBe("第二条");
  });

  it("autoHideMs > 0：挂自动消失定时器，触发后通知条移除", () => {
    const { messages, feedback, timers, deps, fireTimers } = makeHarness();

    feedback.messagesNotice.show("会自动消失", 4000);

    expect(timers).toHaveLength(1);
    expect(timers[0].ms).toBe(4000);

    fireTimers();
    expect(deps.clearTimer).toHaveBeenCalledTimes(1);
    expect(messages.querySelector(".chat-context-notice")).toBeNull();
    expect(timers).toHaveLength(0);
  });

  it("autoHideMs 之前手动 clear：挂起定时器被取消", () => {
    const { messages, feedback, timers, deps } = makeHarness();

    feedback.messagesNotice.show("先手动移除", 4000);
    feedback.messagesNotice.clear();

    expect(deps.clearTimer).toHaveBeenCalledTimes(1);
    expect(timers).toHaveLength(0);
    expect(messages.querySelector(".chat-context-notice")).toBeNull();
  });

  it("openSettingsAction：附「前往设置」链接，点击触发 onOpenSettings 回调", () => {
    const { feedback, messages, deps } = makeHarness();

    feedback.messagesNotice.show("需要配置", 0, { openSettingsAction: true });

    const link = messages.querySelector(".chat-context-notice a")!;
    expect(link).not.toBeNull();
    expect(link.textContent).toBe("前往设置");
    link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(deps.onOpenSettings).toHaveBeenCalledTimes(1);
  });

  it("openSettingsAction 带目标：点击回传设置分区（ASR 配置类拦截直达 ASR 设置）", () => {
    const { feedback, messages, deps } = makeHarness();

    feedback.messagesNotice.show("需要配置", 0, { openSettingsAction: true, settingsTarget: "asr" });

    messages
      .querySelector(".chat-context-notice a")!
      .dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(deps.onOpenSettings).toHaveBeenCalledWith("asr");
  });

  it("spinner：插入加载动画 span 在文案最前（aria-hidden 空元素，不改文本）", () => {
    const { feedback, messages } = makeHarness();

    feedback.messagesNotice.show("正在抓取字幕…", 0, { spinner: true });

    const notice = messages.querySelector(".chat-context-notice")!;
    const spinner = notice.querySelector(".chat-notice-spinner")!;
    expect(spinner).not.toBeNull();
    expect(spinner.getAttribute("aria-hidden")).toBe("true");
    expect(spinner.textContent).toBe("");
    expect(notice.firstChild).toBe(spinner);
    expect(notice.textContent).toBe("正在抓取字幕…");
  });

  it("spinner + openSettingsAction 同用：span 最前、链接照旧在末尾", () => {
    const { feedback, messages } = makeHarness();

    feedback.messagesNotice.show("需要配置", 0, { openSettingsAction: true, spinner: true });

    const notice = messages.querySelector(".chat-context-notice")!;
    expect(notice.firstChild).toBe(notice.querySelector(".chat-notice-spinner"));
    const link = notice.querySelector("a")!;
    expect(link.textContent).toBe("前往设置");
    expect(notice.lastChild).toBe(link);
  });

  it("缺省不插 spinner（普通通知条保持纯文本节点）", () => {
    const { feedback, messages } = makeHarness();

    feedback.messagesNotice.show("普通提示", 0);

    const notice = messages.querySelector(".chat-context-notice")!;
    expect(notice.querySelector(".chat-notice-spinner")).toBeNull();
  });

  it("inputNotice：挂载到输入区、role=alert、同时渲染自定义动作与前往设置", () => {
    const { feedback, messages, inputCard, deps } = makeHarness();
    const onRetry = vi.fn();

    feedback.inputNotice.show("当前视频无字幕", 0, {
      action: { label: "重新抓取", onClick: onRetry },
      openSettingsAction: true,
      settingsTarget: "asr"
    });

    const notice = inputCard.querySelector<HTMLElement>(".chat-context-notice")!;
    expect(messages.querySelector(".chat-context-notice")).toBeNull();
    expect(notice.getAttribute("role")).toBe("alert");
    const links = notice.querySelectorAll("a");
    expect([...links].map((link) => link.textContent)).toEqual(["重新抓取", "前往设置"]);
    links[0].dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    links[1].dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(deps.onOpenSettings).toHaveBeenCalledWith("asr");

    feedback.inputNotice.clear();
    expect(inputCard.querySelector(".chat-context-notice")).toBeNull();
  });

  it("tone=success + dismissible=true：挂载成功态修饰与可关闭按钮", () => {
    const { feedback, messages } = makeHarness();

    feedback.messagesNotice.show("平台已就绪，请确认发送。", 0, {
      tone: "success",
      dismissible: true
    });

    const notice = messages.querySelector<HTMLElement>(".chat-context-notice")!;
    expect(notice.classList.contains("is-success")).toBe(true);
    expect(notice.textContent).toContain("平台已就绪，请确认发送。");
    const closeBtn = notice.querySelector<HTMLButtonElement>(".chat-notice-close")!;
    expect(closeBtn).not.toBeNull();
    closeBtn.click();
    expect(messages.querySelector(".chat-context-notice")).toBeNull();
  });

  it("messagesNotice 与 inputNotice 槽位完全隔离；clear(tag) 仅清匹配标签通知", () => {
    const { feedback, messages, inputCard } = makeHarness();

    feedback.messagesNotice.show("临时 toast", 4000);
    feedback.inputNotice.show("输入框提示", 4000);
    expect(messages.querySelector(".chat-context-notice")?.textContent).toBe("临时 toast");
    expect(inputCard.querySelector(".chat-context-notice")?.textContent).toBe("输入框提示");

    feedback.messagesNotice.clear("stream-slow");
    expect(messages.querySelector(".chat-context-notice")).not.toBeNull();
    expect(inputCard.querySelector(".chat-context-notice")).not.toBeNull();

    feedback.messagesNotice.show("模型响应较慢，请稍候…", 0, { tag: "stream-slow" });
    feedback.messagesNotice.clear("stream-slow");
    expect(messages.querySelector(".chat-context-notice")).toBeNull();
    expect(inputCard.querySelector(".chat-context-notice")).not.toBeNull();

    feedback.messagesNotice.show("平台已就绪，请确认发送。", 0, { tone: "success" });
    feedback.messagesNotice.clear("stream-slow");
    expect(messages.querySelector(".chat-context-notice")).not.toBeNull();

    feedback.inputNotice.clear();
    expect(inputCard.querySelector(".chat-context-notice")).toBeNull();
    expect(messages.querySelector(".chat-context-notice")).not.toBeNull();

    feedback.clearAllNotices();
    expect(messages.querySelector(".chat-context-notice")).toBeNull();
    expect(inputCard.querySelector(".chat-context-notice")).toBeNull();
  });

  it("leadingActions 支持渲染 button 动作与自定义设置文案，并暴露 activeTag 与 hasActive", () => {
    const { feedback, inputCard, deps } = makeHarness();
    const onManualAsr = vi.fn();
    const onRetry = vi.fn();

    expect(feedback.inputNotice.hasActive?.()).toBe(false);
    expect(feedback.inputNotice.getActiveTag?.()).toBeUndefined();

    feedback.inputNotice.show("当前视频没有字幕，无法总结。", 0, {
      leadingActions: [
        {
          label: "使用语音转写",
          actionId: "manual-asr",
          kind: "button",
          primary: true,
          onClick: onManualAsr
        }
      ],
      action: { label: "重新抓取", actionId: "retry-fetch", onClick: onRetry },
      openSettingsAction: true,
      openSettingsLabel: "切换免费平台",
      settingsTarget: "asr",
      tag: "no-subtitle"
    });

    expect(feedback.inputNotice.hasActive?.()).toBe(true);
    expect(feedback.inputNotice.getActiveTag?.()).toBe("no-subtitle");

    const notice = inputCard.querySelector<HTMLElement>(".chat-context-notice")!;
    expect(notice.classList.contains("has-action-bar")).toBe(true);
    const actionsBar = notice.querySelector<HTMLElement>(".chat-notice-actions")!;
    expect([...actionsBar.children].map((child) => child.className)).toEqual([
      "chat-notice-secondary-actions",
      "chat-notice-primary-actions"
    ]);
    const manualBtn = notice.querySelector<HTMLButtonElement>('button[data-chat-notice-action="manual-asr"]')!;
    expect(manualBtn).not.toBeNull();
    expect(manualBtn.textContent).toBe("使用语音转写");
    expect(manualBtn.classList.contains("is-primary")).toBe(true);

    const links = [...notice.querySelectorAll<HTMLAnchorElement>("a")];
    expect(links.map((link) => link.textContent)).toEqual(["重新抓取", "切换免费平台"]);

    manualBtn.click();
    links[0].dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    links[1].dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(onManualAsr).toHaveBeenCalledTimes(1);
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(deps.onOpenSettings).toHaveBeenCalledWith("asr");

    feedback.inputNotice.clear("no-subtitle");
    expect(feedback.inputNotice.hasActive?.()).toBe(false);
    expect(feedback.inputNotice.getActiveTag?.()).toBeUndefined();
  });
});

describe("showConversationContextError / removeCenteredState", () => {
  it("空文案 no-op：不追加节点也不滚动", () => {
    const { messages, feedback, deps } = makeHarness();

    feedback.showConversationContextError("   ");

    expect(messages.children).toHaveLength(0);
    expect(deps.scrollToBottom).not.toHaveBeenCalled();
  });

  it("追加居中错误块并滚动到底；先清双槽既有通知条与居中块", () => {
    const { messages, inputCard, feedback, deps } = makeHarness();
    feedback.messagesNotice.show("旧消息通知", 0);
    feedback.inputNotice.show("旧输入通知", 0);

    feedback.showConversationContextError("读取失败");

    expect(messages.querySelectorAll(".chat-context-notice")).toHaveLength(0);
    expect(inputCard.querySelectorAll(".chat-context-notice")).toHaveLength(0);
    const error = messages.querySelector(".chat-center-error")!;
    expect(error.textContent).toBe("读取失败");
    expect(deps.scrollToBottom).toHaveBeenCalledTimes(1);
  });

  it("removeCenteredState 只清居中块", () => {
    const { messages, feedback } = makeHarness();
    feedback.showConversationContextError("错误一");

    feedback.removeCenteredState();

    expect(messages.querySelectorAll(".chat-center-error")).toHaveLength(0);
  });
});
