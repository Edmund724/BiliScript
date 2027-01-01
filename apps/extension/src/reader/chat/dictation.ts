import { formatDictation } from "@biliscript/core/asr/dictation-format";
import { getErrorMessage } from "@biliscript/core/shared/error-helpers";
import { dispatchCrossDocEvent } from "@biliscript/reader/shared/cross-doc";
import { confirmDialog, dismissConfirmDialog } from "@biliscript/reader/ui/confirm-dialog";
import { prepareDictation, confirmDictation, transcribeDictation } from "../../asr/dictation-client.js";
import { MICROPHONE_GRANT_PORT_NAME, PERMISSION_GRANT_PAGE_PATH } from "../../core/host-permissions.js";
import { getRuntimeCapabilities } from "../../shared/runtime-capabilities.js";
import { recordDictation } from "../window/dictation-bridge.js";
import { LIVE_BUSY, type CaptureUpdate } from "./dictation-capture.js";
import { stopReadingSpeech } from "../speech.js";

interface DictationDeps {
  input: HTMLTextAreaElement;
  root: HTMLElement;
  isLive: () => boolean;
  stopSpeech: () => void;
  onChange: () => void;
  showNotice: (message: string) => void;
  getSkillPrefix: () => number;
  getConversation: () => string;
}

interface Session {
  controller: AbortController;
  draft: string;
  start: number;
  end: number;
  conversation: string;
  key: string;
  limit: number;
  wave: number[];
  finish?: () => void;
  audio?: Blob;
  stage: "preparing" | "confirming" | "recording" | "ready" | "transcribing" | "failed";
}

function formatTime(seconds: number): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return pad(Math.floor(seconds / 60)) + ":" + pad(seconds % 60);
}

async function requestMicrophoneGrant(signal: AbortSignal): Promise<boolean> {
  const url = chrome.runtime.getURL(PERMISSION_GRANT_PAGE_PATH + "?microphone=1");
  const popup = chrome.windows.create({ url, type: "popup", width: 380, height: 190, focused: true });
  return new Promise<boolean>((resolve, reject) => {
    let windowId: number | undefined;
    const cleanup = () => {
      chrome.runtime.onConnect.removeListener(connect);
      chrome.windows.onRemoved.removeListener(removed);
      signal.removeEventListener("abort", cancel);
    };
    const finish = (granted: boolean) => {
      cleanup();
      resolve(granted);
    };
    const cancel = () => {
      if (windowId !== undefined) void chrome.windows.remove(windowId).catch(() => {});
      finish(false);
    };
    const removed = (id: number) => {
      if (id === windowId) finish(false);
    };
    const connect = (port: chrome.runtime.Port) => {
      if (port.name !== MICROPHONE_GRANT_PORT_NAME || port.sender?.id !== chrome.runtime.id || port.sender.url !== url) return;
      void popup.then(win => {
        if (signal.aborted || win.id === undefined || port.sender?.tab?.windowId !== win.id) return;
        port.onDisconnect.addListener(() => finish(false));
        port.onMessage.addListener(message => {
          if (message !== "granted") return;
          finish(true);
          port.disconnect();
        });
        port.postMessage("request");
      }).catch(cancel);
    };
    chrome.runtime.onConnect.addListener(connect);
    chrome.windows.onRemoved.addListener(removed);
    void popup.then(win => {
      if (win.id === undefined) throw new Error();
      windowId = win.id;
      if (signal.aborted) cancel();
      else signal.addEventListener("abort", cancel, { once: true });
    }).catch(() => {
      cleanup();
      reject(new Error("无法打开麦克风授权窗口，请重新打开侧栏后重试。"));
    });
  });
}

async function decodeClip(audio: Blob, seconds: number): Promise<Float32Array> {
  const context = new OfflineAudioContext(1, 1, 16000);
  const decoded = await context.decodeAudioData(await audio.arrayBuffer());
  const mono = decoded.getChannelData(0).slice(0, seconds * 16000);
  for (let channel = 1; channel < decoded.numberOfChannels; channel++) {
    const other = decoded.getChannelData(channel);
    for (let i = 0; i < mono.length; i++) mono[i] = (mono[i] ?? 0) + (other[i] ?? 0);
  }
  if (decoded.numberOfChannels > 1) {
    for (let i = 0; i < mono.length; i++) mono[i] = (mono[i] ?? 0) / decoded.numberOfChannels;
  }
  return mono;
}

export function createChatDictation(deps: DictationDeps) {
  const { input, root } = deps;
  const mic = root.querySelector<HTMLButtonElement>(".chat-dictate");
  const row = root.querySelector<HTMLElement>(".chat-dictation");
  const cancel = root.querySelector<HTMLButtonElement>(".chat-dictation-cancel");
  const accept = root.querySelector<HTMLButtonElement>(".chat-dictation-confirm");
  const clock = root.querySelector<HTMLElement>(".chat-dictation-time");
  const wave = root.querySelector<SVGElement>(".chat-dictation-wave");
  const path = wave?.querySelector("path");
  const status = root.querySelector<HTMLElement>(".chat-dictation-status");
  const card = input.closest<HTMLElement>(".chat-input-card");
  let current: Session | null = null;
  let waiting = false;

  function sync(): void {
    if (!mic) return;
    const live = deps.isLive();
    mic.disabled = live || waiting || !!current;
    mic.title = live ? LIVE_BUSY : waiting ? "正在等待字幕，请稍后再录音" : "语音输入";
  }

  function close(focus = false): void {
    const session = current;
    if (!session) return;
    current = null;
    session.controller.abort();
    delete session.audio;
    delete session.finish;
    if (session.stage === "confirming") dismissConfirmDialog();
    card?.removeAttribute("data-dictating");
    if (row) row.hidden = true;
    input.readOnly = false;
    sync();
    deps.onChange();
    if (focus) input.focus({ preventScroll: true });
  }

  function show(session: Session, stage: Session["stage"], message: string): void {
    if (!row || !status || !cancel || !accept || !clock || !wave) return;
    session.stage = stage;
    const recording = stage === "recording";
    const retry = stage === "failed";
    card?.setAttribute("data-dictating", stage);
    row.hidden = false;
    status.textContent = message;
    status.hidden = !message;
    clock.hidden = !recording && stage !== "ready";
    wave.style.display = recording ? "" : "none";
    accept.hidden = !recording && !retry && stage !== "ready";
    const confirmLabel = retry ? "重试转写" : "确认转写";
    accept.title = confirmLabel;
    accept.setAttribute("aria-label", confirmLabel);
    cancel.title = retry ? "放弃录音" : "取消语音输入";
    cancel.setAttribute("aria-label", cancel.title);
    if (!accept.hidden) {
      accept.focus({ preventScroll: true });
    }
  }

  function ownsDraft(session: Session): boolean {
    if (current !== session) return false;
    if (deps.getConversation() !== session.conversation || input.value !== session.draft || !input.isConnected) {
      close();
      deps.showNotice("对话或草稿已更改，语音输入已取消");
      return false;
    }
    return true;
  }

  async function transcribe(session: Session): Promise<void> {
    if (!session.audio || !ownsDraft(session)) return;
    show(session, "transcribing", "正在转写…");
    const { signal } = session.controller;
    try {
      const pcm = await decodeClip(session.audio, session.limit);
      if (!ownsDraft(session)) return;
      const text = (await transcribeDictation(session.key, pcm, signal)).trim();
      if (!ownsDraft(session)) return;
      if (!text) throw new Error("未识别出文字，请重试或重新录音");
      const { start, end, draft } = session;
      const afterSkill = start === draft.length && start > 0 && deps.getSkillPrefix() === start && !/\s$/.test(draft);
      const insertion = formatDictation(text, afterSkill ? "" : draft.slice(0, start), draft.slice(end));
      input.setRangeText(afterSkill ? " " + insertion : insertion, start, end, "end");
      close(true);
      dispatchCrossDocEvent(input, "input", { bubbles: true });
    } catch (error) {
      if (!ownsDraft(session)) return;
      show(session, "failed", getErrorMessage(error, "语音转写失败，请重试或放弃录音"));
    }
  }

  function update(session: Session, event: CaptureUpdate): void {
    if (session !== current) return;
    if (event.kind === "error") {
      close(true);
      deps.showNotice(event.message);
      return;
    }
    if (event.kind === "clip") {
      session.audio = event.audio;
      delete session.finish;
      if (session.stage === "transcribing") {
        void transcribe(session);
      } else {
        show(session, "ready", "已停止，确认转写");
        if (clock) clock.textContent = formatTime(session.limit);
      }
      return;
    }
    if (session.stage === "transcribing") return;
    if (session.stage !== "recording") show(session, "recording", "");
    session.wave.shift();
    session.wave.push(event.level);
    path?.setAttribute("d", session.wave.map((level, i) => {
      const height = 1 + level * 13;
      return "M" + (i * 4 + 1.5) + " " + (16 - height) + "v" + height * 2;
    }).join(""));
    const seconds = Math.floor(event.elapsed);
    const left = Math.max(0, session.limit - seconds);
    if (clock) clock.textContent = left <= 10 ? "剩 " + left + " 秒" : formatTime(seconds);
  }

  async function start(): Promise<void> {
    if (current || !mic || mic.disabled || waiting || deps.isLive() || input.disabled || input.readOnly) return;
    const prefix = deps.getSkillPrefix();
    const session: Session = {
      controller: new AbortController(),
      draft: input.value,
      start: Math.max(input.selectionStart, prefix),
      end: Math.max(input.selectionEnd, prefix),
      conversation: deps.getConversation(),
      stage: "preparing",
      key: "",
      limit: 0,
      wave: Array<number>(48).fill(0)
    };
    current = session;
    input.readOnly = true;
    sync();
    deps.onChange();
    show(session, "preparing", "正在准备语音输入…");
    const { signal } = session.controller;
    const doc = input.ownerDocument;
    doc.addEventListener("visibilitychange", () => {
      if (doc.hidden) close();
    }, { signal });
    doc.defaultView?.addEventListener("keydown", event => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      close(true);
    }, { signal, capture: true });
    try {
      const plan = await prepareDictation(signal);
      if (!ownsDraft(session)) return;
      if (!plan.confirmed) {
        session.stage = "confirming";
        let permission: Promise<void> | undefined;
        const ok = await confirmDialog({
          title: "使用语音输入",
          message: plan.notice,
          confirmText: "继续录音",
          onTrustedConfirm: () => { permission = confirmDictation(plan.key, signal); }
        });
        if (current !== session) return;
        session.stage = "preparing";
        if (!ok || !permission) {
          close(true);
          return;
        }
        await permission;
      }
      if (!getRuntimeCapabilities().hasEmbeddedPlayer && __BILISCRIPT_TARGET__ === "chromium") {
        const permission = await navigator.permissions.query({ name: "microphone" });
        if (!ownsDraft(session)) return;
        if (permission.state !== "granted") {
          show(session, "preparing", "正在等待麦克风授权…");
          const granted = await requestMicrophoneGrant(signal);
          if (!granted) {
            if (current === session) close(true);
            return;
          }
        }
      }
      if (!ownsDraft(session)) return;
      if (deps.isLive()) throw new Error(LIVE_BUSY);
      session.key = plan.key;
      session.limit = plan.maxSeconds;
      stopReadingSpeech();
      deps.stopSpeech();
      show(session, "preparing", "正在请求麦克风…");
      session.finish = recordDictation(plan.maxSeconds, signal, event => update(session, event));
    } catch (error) {
      if (current !== session) return;
      close(true);
      deps.showNotice(getErrorMessage(error, "语音输入启动失败，请检查转写设置后重试"));
    }
  }

  mic?.addEventListener("click", event => {
    if (event.isTrusted) void start();
  });
  cancel?.addEventListener("click", () => close(true));
  accept?.addEventListener("click", event => {
    const session = current;
    if (!event.isTrusted || !session || !ownsDraft(session)) return;
    if (session.stage === "ready" || session.stage === "failed") {
      void transcribe(session);
    } else if (session.stage === "recording") {
      show(session, "transcribing", "正在转写…");
      session.finish?.();
    }
  });

  return {
    close,
    sync,
    setWaiting(value: boolean) {
      waiting = value;
      sync();
    }
  };
}
