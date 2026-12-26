import { receiverFingerprint } from "../credential-transfer/protocol.js";
import { encryptSelected, listTransferRows, type TransferRow } from "../credential-transfer/providers.js";
import { drawTransferQr } from "../credential-transfer/qr.js";
import { CREDENTIAL_TRANSFER_PATH } from "../shared/messaging-protocol.js";
import { syncPermissionGrantAppearance } from "./permission-grant.js";

const groups = {
  ai: "AI 模型",
  asr: "语音转写",
  search: "联网搜索",
  translation: "字幕翻译",
  live: "实时伴看"
} satisfies Record<TransferRow["kind"], string>;

function element<T extends HTMLElement>(selector: string): T {
  const node = document.querySelector<T>(selector);
  if (!node) throw new Error("「发送密钥到手机」页面加载不完整，请重新打开。");
  return node;
}

function renderRows(rows: TransferRow[]) {
  const choices = new Map<HTMLInputElement, TransferRow>();
  const container = element("#groups");
  for (const [kind, title] of Object.entries(groups)) {
    const items = rows.filter(row => row.kind === kind);
    if (!items.length) continue;
    const group = document.createElement("section");
    const heading = document.createElement("h2");
    heading.textContent = title;
    group.append(heading);
    for (const row of items) {
      const label = document.createElement("label");
      const box = document.createElement("input");
      box.type = "checkbox";
      box.autocomplete = "off";
      box.disabled = !!row.reason;
      const text = document.createElement("span");
      text.textContent = row.name;
      const detail = document.createElement("small");
      detail.textContent = row.reason || row.baseUrl;
      text.append(detail);
      label.append(box, text);
      group.append(label);
      if (!box.disabled) choices.set(box, row);
    }
    container.append(group);
  }
  return choices;
}

async function mount() {
  syncPermissionGrantAppearance();
  const groupsContainer = element("#groups");
  const status = element("#status");
  const count = element("#count");
  const all = element<HTMLButtonElement>("#all");
  const code = element<HTMLInputElement>("#code");
  const codeError = element("#code-error");
  const fingerprint = element<HTMLOutputElement>("#fingerprint");
  const confirmed = element<HTMLInputElement>("#confirmed");
  const hint = element("#hint");
  const nextAction = element("#next-action");
  const choose = element<HTMLButtonElement>("#choose");
  const generate = element<HTMLButtonElement>("#generate");
  const generateLabel = generate.textContent;
  const result = element("#result");
  const canvas = element<HTMLCanvasElement>("canvas");

  const disableForm = () => {
    all.disabled = true;
    code.disabled = true;
    confirmed.disabled = true;
    generate.disabled = true;
    generate.setAttribute("aria-busy", "false");
    hint.hidden = true;
  };

  const renderGroupMessage = (message: string, onRetry?: () => void) => {
    groupsContainer.replaceChildren();
    const msg = document.createElement("p");
    msg.className = "grant-reason";
    msg.setAttribute("role", onRetry ? "alert" : "status");
    msg.textContent = message;
    groupsContainer.append(msg);
    if (onRetry) {
      const retryBtn = document.createElement("button");
      retryBtn.type = "button";
      retryBtn.className = "grant-btn grant-btn-secondary";
      retryBtn.textContent = "重试";
      retryBtn.addEventListener("click", onRetry);
      groupsContainer.append(retryBtn);
    }
  };

  const loadRows = async (): Promise<Map<HTMLInputElement, TransferRow> | null> => {
    status.textContent = "";
    groupsContainer.replaceChildren();
    const rows = await listTransferRows().catch(() => null);
    if (!rows) {
      disableForm();
      renderGroupMessage("读取平台失败，请重试。", () => {
        void bootstrap();
      });
      status.textContent = "";
      return null;
    }
    const choices = renderRows(rows);
    if (!choices.size) {
      disableForm();
      if (!groupsContainer.childElementCount) {
        renderGroupMessage("没有可迁移的凭据，请先在扩展设置中保存 API Key。");
      }
      status.textContent = "没有可迁移的凭据，请先在扩展设置中保存 API Key。";
      return null;
    }
    code.disabled = false;
    return choices;
  };

  let choices: Map<HTMLInputElement, TransferRow> | null = null;
  const bootstrap = async (): Promise<void> => {
    const loaded = await loadRows();
    if (!loaded) return;
    choices = loaded;
    mountInteractive(loaded);
  };
  await bootstrap();
  if (!choices) return;

  function mountInteractive(activeChoices: Map<HTMLInputElement, TransferRow>): void {
  let revision = 0;
  let digest = "";
  let pending = false;

  function selected() {
    return Array.from(activeChoices).filter(([box]) => box.checked).map(([, row]) => row);
  }

  function update() {
    const size = selected().length;
    count.textContent = size ? "已选 " + size + " 项" : "";
    all.textContent = size === activeChoices.size ? "取消全选" : "全选";
    all.disabled = false;
    confirmed.disabled = !digest;
    generate.disabled = pending || !size || !digest || !confirmed.checked;
    generate.setAttribute("aria-busy", String(pending));
    const suffix = generate.disabled ? "" : "（" + size + " 项）";
    generate.textContent = pending ? "正在生成…" : generateLabel + suffix;

    const needsPlatform = !pending && confirmed.checked && !size;
    let message = "";
    if (needsPlatform) message = "请至少选择一个迁移平台";
    else if (!pending && digest && !confirmed.checked) message = "请核对并确认两端指纹一致";
    else if (!pending && !code.value.trim() && size) message = "请输入 Android 接收码";
    nextAction.textContent = message;
    choose.hidden = !needsPlatform;
    hint.hidden = !message;
  }

  function invalidate() {
    revision++;
    result.hidden = true;
    canvas.width = 0;
    status.textContent = "";
    update();
  }

  async function verify() {
    digest = "";
    codeError.textContent = "";
    confirmed.checked = false;
    fingerprint.value = "";
    invalidate();
    const input = code.value;
    if (!input.trim()) return;
    try {
      const value = await receiverFingerprint(input);
      if (input !== code.value) return;
      digest = value;
      fingerprint.value = "接收码指纹 " + value;
      update();
    } catch (error) {
      if (input === code.value) {
        codeError.textContent = error instanceof Error ? error.message : "请重新输入完整接收码。";
      }
    }
  }

  function clear() {
    code.value = "";
    void verify();
  }

  groupsContainer.addEventListener("change", invalidate);
  choose.addEventListener("click", () => {
    element<HTMLInputElement>("#groups input:enabled").focus();
  });
  all.addEventListener("click", event => {
    if (!event.isTrusted) return;
    const check = selected().length !== activeChoices.size;
    for (const box of activeChoices.keys()) box.checked = check;
    invalidate();
  });
  code.addEventListener("input", () => void verify());
  confirmed.addEventListener("change", invalidate);
  generate.addEventListener("click", async event => {
    if (!event.isTrusted || generate.disabled) return;
    pending = true;
    invalidate();
    const request = revision;
    try {
      const text = await encryptSelected(selected(), code.value, digest);
      if (revision !== request) return;
      drawTransferQr(canvas, text);
      result.hidden = false;
      result.scrollIntoView({ block: "nearest" });
    } catch (error) {
      if (revision === request) {
        status.textContent = error instanceof Error ? error.message : "无法生成二维码，请重试。";
      }
    } finally {
      pending = false;
      update();
    }
  });
  element("#clear").addEventListener("click", () => {
    clear();
    code.focus();
  });
  window.addEventListener("pagehide", clear);
  clear();
  }
}

if (window.top === window && !window.opener && location.href === chrome.runtime.getURL(CREDENTIAL_TRANSFER_PATH)) {
  void mount();
}
