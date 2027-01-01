import { FEEDBACK, feedbackMailto, formatFeedbackRecord } from "@biliscript/core/shared/feedback";
import { changeDiagnosticLog, DIAGNOSTIC_CHANNEL, readDiagnosticLog, type DiagnosticSnapshot } from "../core/diagnostics.js";
import { formatExtensionDiagnosticInfo } from "../shared/extension-info.js";
import { SUPPORT_PATHS } from "../shared/support-paths.js";
import { isFirefoxRuntime } from "../shared/runtime-capabilities.js";
import { syncPageAppearance } from "../shared/page-appearance.js";

function element<T extends HTMLElement>(id: string): T {
  const node = document.querySelector<T>("#" + id);
  if (!node) throw new Error("反馈页加载不完整，请重新打开。");
  return node;
}

function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const unit = bytes < 1024 * 1024 ? "KB" : "MB";
  const value = bytes / (unit === "KB" ? 1024 : 1024 * 1024);
  return `${Number(value.toFixed(1))} ${unit}`;
}

function download(text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `BiliScript-diagnostics-${new Date().toISOString().slice(0, 10)}.txt`;
  document.body.appendChild(anchor);
  try {
    anchor.click();
  } finally {
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

function mount() {
  syncPageAppearance();
  const environment = formatExtensionDiagnosticInfo();
  const summary = element("summary");
  const include = element<HTMLInputElement>("include");
  const mail = element<HTMLButtonElement>("mail");
  const status = element("status");
  const enabled = element<HTMLInputElement>("enabled");
  const history = element<HTMLDetailsElement>("history");
  const records = element("records");
  const exportButton = element<HTMLButtonElement>("export");
  const clear = element<HTMLButtonElement>("clear");
  const confirm = element("confirm");
  const cancelChange = element<HTMLButtonElement>("cancel-change");
  const confirmChange = element<HTMLButtonElement>("confirm-change");
  let pending: "disable" | "clear" | null = null;
  let snapshot: DiagnosticSnapshot | undefined;
  let revision = 0;
  element("address").textContent = FEEDBACK.email;
  element<HTMLAnchorElement>("guide").href = FEEDBACK.guideUrl;
  element<HTMLAnchorElement>("video-comments").href = FEEDBACK.videoCommentsUrl;
  element<HTMLAnchorElement>("issues").href = FEEDBACK.issuesUrl;
  element("policy").textContent = `只在本机记录失败、部分失败与重试恢复，最多保留 ${FEEDBACK.maxDays} 天，不自动上传。`;
  summary.textContent = environment;

  function notice(text: string, error = false) {
    status.setAttribute("role", error ? "alert" : "status");
    status.textContent = text;
  }

  function renderLog() {
    const rows = snapshot?.records ?? [];
    const latest = rows[0];
    summary.textContent = latest ? environment + "\n" + formatFeedbackRecord(latest) : environment;
    enabled.checked = snapshot?.enabled === true;
    enabled.disabled = !snapshot || pending !== null;
    exportButton.disabled = clear.disabled = !latest || pending !== null;
    history.hidden = !latest;
    if (!latest) history.open = false;
    records.textContent = history.open ? rows.map(formatFeedbackRecord).join("\n") : "";
    element("usage").textContent = snapshot
      ? `${rows.length} 条 · ${fileSize(snapshot.bytes)} / ${fileSize(FEEDBACK.maxBytes)}`
      : "无法读取本地日志，请刷新页面重试。";
    if (!mail.hasAttribute("aria-busy")) mail.disabled = false;
  }

  async function refresh() {
    const request = ++revision;
    const result = await readDiagnosticLog().catch(() => undefined);
    if (request !== revision) return;
    snapshot = result;
    renderLog();
  }

  async function copy(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text);
      notice(`已复制${label}`);
    } catch {
      notice(`浏览器未允许写入剪贴板，请选中${label}后手动复制。`, true);
    }
  }

  element("copy-email").addEventListener("click", () => void copy(FEEDBACK.email, "邮箱"));
  element("copy-summary").addEventListener("click", () => void copy(summary.textContent ?? "", "诊断摘要"));
  mail.addEventListener("click", async event => {
    if (!event.isTrusted || mail.disabled) return;
    let body = include.checked ? summary.textContent ?? "" : "";
    if (body && isFirefoxRuntime()) {
      mail.disabled = true;
      mail.setAttribute("aria-busy", "true");
      let allowed = false;
      try {
        allowed = await browser.permissions.request({ data_collection: ["technicalAndInteraction"] });
      } catch {
        allowed = false;
      }
      if (!allowed || !include.checked || body !== summary.textContent) {
        body = "";
        include.checked = false;
        notice("邮件未附诊断摘要，仍可在邮件应用中填写问题。");
      }
      mail.removeAttribute("aria-busy");
      mail.disabled = false;
    }
    try {
      location.assign(feedbackMailto(body));
    } catch {
      notice("无法打开邮件应用，请复制邮箱和摘要自行发送。", true);
    }
  });
  history.addEventListener("toggle", renderLog);
  exportButton.addEventListener("click", () => {
    if (!snapshot?.records.length) return;
    try {
      download([environment, ...snapshot.records.map(formatFeedbackRecord)].join("\r\n"));
    } catch {
      notice("浏览器无法导出日志，请展开预览后手动复制。", true);
    }
  });

  function ask(change: "disable" | "clear") {
    pending = change;
    confirm.hidden = false;
    const disabling = change === "disable";
    element("question").textContent = disabling
      ? "关闭记录并清空本机已有的诊断日志？清空后无法恢复。"
      : "清空本机全部诊断日志？清空后无法恢复。";
    confirmChange.textContent = disabling ? "关闭并清空" : "确认清空";
    renderLog();
    cancelChange.focus();
  }

  async function apply(change: "enable" | "disable" | "clear") {
    confirmChange.disabled = cancelChange.disabled = enabled.disabled = true;
    try {
      await changeDiagnosticLog(change);
      notice(change === "enable" ? "已开启日志记录" : change === "disable" ? "已关闭记录并清空日志" : "已清空日志");
    } catch {
      notice("无法更新本地日志，请刷新页面后重试。", true);
    } finally {
      pending = null;
      confirm.hidden = true;
      confirmChange.disabled = cancelChange.disabled = false;
      await refresh();
      enabled.focus();
    }
  }

  enabled.addEventListener("change", () => enabled.checked ? void apply("enable") : ask("disable"));
  clear.addEventListener("click", () => ask("clear"));
  cancelChange.addEventListener("click", () => {
    const trigger = pending === "disable" ? enabled : clear;
    pending = null;
    confirm.hidden = true;
    renderLog();
    trigger.focus();
  });
  confirmChange.addEventListener("click", () => {
    if (pending) void apply(pending);
  });
  const channel = new BroadcastChannel(DIAGNOSTIC_CHANNEL);
  channel.onmessage = () => void refresh();
  window.addEventListener("pageshow", () => void refresh());
}

if (window.top === window && !window.opener && location.href === chrome.runtime.getURL(SUPPORT_PATHS.feedback)) mount();
