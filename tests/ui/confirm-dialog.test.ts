import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState } from "../setup.js";

function fireClick(el: Element) {
  el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
}

function fireClickWithDetail(el: Element, detail: number) {
  el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail }));
}

function mountView() {
  document.body.innerHTML = `
    <div id="biliscript-reading-view">
      <section id="biliscript-reading-settings-panel"></section>
    </div>
  `;
}

async function loadDialog() {
  (await import("../../apps/extension/src/ui/desktop-controls.js")).installDesktopReaderControls();
  return import("@biliscript/reader/ui/confirm-dialog");
}

describe("confirm-dialog：面板内二次确认弹层", () => {
  beforeEach(() => {
    resetModuleState();
    document.body.innerHTML = "";
  });

  it("打开即渲染：宿主挂 view 直下，mask + role=dialog + aria-modal，可见标题与描述关联，报文转义，danger 键类名", async () => {
    mountView();
    const { confirmDialog, isConfirmDialogOpen } = await loadDialog();
    const pending = confirmDialog({
      title: "删除平台",
      message: "确定要删除这个平台吗？",
      confirmText: "删除",
      danger: true
    });

    expect(isConfirmDialogOpen()).toBe(true);
    const view = document.getElementById("biliscript-reading-view")!;
    const host = view.querySelector<HTMLElement>(".confirm-dialog-host")!;
    expect(host).not.toBeNull();
    expect(host.dataset.panelModalHost).toBe("1");
    expect(host.parentElement).toBe(view);
    expect(host.querySelector(".confirm-dialog-mask")).not.toBeNull();

    const dialog = host.querySelector(".confirm-dialog")!;
    expect(dialog.getAttribute("role")).toBe("dialog");
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    const title = host.querySelector<HTMLElement>(".confirm-dialog-title")!;
    const message = host.querySelector<HTMLElement>(".confirm-dialog-message")!;
    expect(title.textContent).toBe("删除平台");
    expect(dialog.getAttribute("aria-labelledby")).toBe(title.id);
    expect(dialog.getAttribute("aria-describedby")).toBe(message.id);
    expect(message.textContent).toBe("确定要删除这个平台吗？");
    expect(host.querySelector(".confirm-dialog-confirm")!.textContent).toBe("删除");
    expect(host.querySelector(".confirm-dialog-confirm")!.classList.contains("confirm-dialog-confirm-danger")).toBe(true);
    expect(host.querySelector(".confirm-dialog-cancel")!.textContent).toBe("取消");

    fireClick(host.querySelector(".confirm-dialog-cancel")!);
    await expect(pending).resolves.toBe(false);
  });

  it("未给标题时回退可见的「请确认」", async () => {
    mountView();
    const { confirmDialog } = await loadDialog();
    const pending = confirmDialog({ message: "m" });
    expect(document.querySelector(".confirm-dialog-title")!.textContent).toBe("请确认");
    fireClick(document.querySelector(".confirm-dialog-cancel")!);
    await expect(pending).resolves.toBe(false);
  });

  it("报文含 HTML 时按文本渲染", async () => {
    mountView();
    const { confirmDialog } = await loadDialog();
    const pending = confirmDialog({ message: "<img src=x onerror=1>" });
    const message = document.querySelector(".confirm-dialog-message")!;
    expect(message.querySelector("img")).toBeNull();
    expect(message.textContent).toBe("<img src=x onerror=1>");
    fireClick(document.querySelector(".confirm-dialog-cancel")!);
    await expect(pending).resolves.toBe(false);
  });

  it("取消键文案可定制（授权类双动作给具体语义），缺省仍是「取消」", async () => {
    mountView();
    const { confirmDialog } = await loadDialog();
    const pending = confirmDialog({
      title: "联网搜索授权",
      message: "m",
      confirmText: "允许并继续",
      cancelText: "关闭联网搜索"
    });
    expect(document.querySelector(".confirm-dialog-confirm")!.textContent).toBe("允许并继续");
    expect(document.querySelector(".confirm-dialog-cancel")!.textContent).toBe("关闭联网搜索");
    fireClick(document.querySelector(".confirm-dialog-cancel")!);
    await expect(pending).resolves.toBe(false);
  });

  it("点确认键 resolve true 并清场", async () => {
    mountView();
    const { confirmDialog, isConfirmDialogOpen } = await loadDialog();
    const pending = confirmDialog({ message: "确定？", confirmText: "删除", danger: true });
    fireClick(document.querySelector(".confirm-dialog-confirm")!);
    await expect(pending).resolves.toBe(true);
    expect(isConfirmDialogOpen()).toBe(false);
    expect(document.querySelector(".confirm-dialog-host")).toBeNull();
  });

  it("点取消键 / 点遮罩 / Esc 均 resolve false 并清场", async () => {
    mountView();
    const { confirmDialog, isConfirmDialogOpen } = await loadDialog();

    let pending = confirmDialog({ message: "m1" });
    fireClick(document.querySelector(".confirm-dialog-cancel")!);
    await expect(pending).resolves.toBe(false);
    expect(document.querySelector(".confirm-dialog-host")).toBeNull();

    pending = confirmDialog({ message: "m2" });
    fireClick(document.querySelector(".confirm-dialog-mask")!);
    await expect(pending).resolves.toBe(false);
    expect(document.querySelector(".confirm-dialog-host")).toBeNull();

    pending = confirmDialog({ message: "m3" });
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await expect(pending).resolves.toBe(false);
    expect(isConfirmDialogOpen()).toBe(false);
    expect(document.querySelector(".confirm-dialog-host")).toBeNull();
  });

  it("刚挂载的确认框忽略保护期内 detail>1 的遮罩/取消点击，保护期后取消、遮罩与确认键均正常", async () => {
    mountView();
    const { confirmDialog, isConfirmDialogOpen } = await loadDialog();
    vi.useFakeTimers();
    try {
      let pending = confirmDialog({ message: "m" });
      const host = document.querySelector<HTMLElement>(".confirm-dialog-host")!;
      fireClickWithDetail(host.querySelector(".confirm-dialog-mask")!, 2);
      fireClickWithDetail(host.querySelector(".confirm-dialog-cancel")!, 3);
      expect(isConfirmDialogOpen()).toBe(true);
      expect(document.querySelector(".confirm-dialog-host")).toBe(host);

      vi.advanceTimersByTime(1000);
      fireClickWithDetail(host.querySelector(".confirm-dialog-cancel")!, 2);
      await expect(pending).resolves.toBe(false);
      expect(document.querySelector(".confirm-dialog-host")).toBeNull();

      pending = confirmDialog({ message: "m2" });
      const maskHost = document.querySelector<HTMLElement>(".confirm-dialog-host")!;
      fireClickWithDetail(maskHost.querySelector(".confirm-dialog-mask")!, 2);
      expect(isConfirmDialogOpen()).toBe(true);
      vi.advanceTimersByTime(1000);
      fireClickWithDetail(maskHost.querySelector(".confirm-dialog-mask")!, 2);
      await expect(pending).resolves.toBe(false);
      expect(document.querySelector(".confirm-dialog-host")).toBeNull();

      pending = confirmDialog({ message: "m3" });
      fireClickWithDetail(document.querySelector(".confirm-dialog-cancel")!, 1);
      await expect(pending).resolves.toBe(false);

      pending = confirmDialog({ message: "m4" });
      fireClickWithDetail(document.querySelector(".confirm-dialog-confirm")!, 2);
      await expect(pending).resolves.toBe(true);
      expect(document.querySelector(".confirm-dialog-host")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("重复 keydown（repeat: true）的 Enter/Space/Escape 不关闭确认框；非 repeat Escape 正常取消", async () => {
    mountView();
    const { confirmDialog, isConfirmDialogOpen } = await loadDialog();
    const pending = confirmDialog({ message: "m" });
    const cancel = document.querySelector<HTMLButtonElement>(".confirm-dialog-cancel")!;
    expect(document.activeElement).toBe(cancel);

    const repeatEnter = new KeyboardEvent("keydown", { key: "Enter", repeat: true, bubbles: true, cancelable: true });
    cancel.dispatchEvent(repeatEnter);
    expect(repeatEnter.defaultPrevented).toBe(true);
    const repeatSpace = new KeyboardEvent("keydown", { key: " ", repeat: true, bubbles: true, cancelable: true });
    cancel.dispatchEvent(repeatSpace);
    expect(repeatSpace.defaultPrevented).toBe(true);
    const repeatDocumentEnter = new KeyboardEvent("keydown", { key: "Enter", repeat: true, bubbles: true, cancelable: true });
    document.dispatchEvent(repeatDocumentEnter);
    expect(repeatDocumentEnter.defaultPrevented).toBe(true);

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", repeat: true, bubbles: true, cancelable: true }));
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", repeat: true, bubbles: true, cancelable: true }));
    expect(isConfirmDialogOpen()).toBe(true);
    expect(document.querySelector(".confirm-dialog-host")).not.toBeNull();

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await expect(pending).resolves.toBe(false);
    expect(isConfirmDialogOpen()).toBe(false);
    expect(document.querySelector(".confirm-dialog-host")).toBeNull();
  });

  it("设置抽屉收起（hidden）时按取消结算", async () => {
    mountView();
    const { confirmDialog, isConfirmDialogOpen } = await loadDialog();
    const pending = confirmDialog({ message: "m" });
    expect(isConfirmDialogOpen()).toBe(true);

    const panel = document.getElementById("biliscript-reading-settings-panel")!;
    panel.hidden = true;
    await expect(pending).resolves.toBe(false);
    expect(isConfirmDialogOpen()).toBe(false);
    expect(document.querySelector(".confirm-dialog-host")).toBeNull();
  });

  it("重复打开：前一个未决弹层按取消结算，新弹层接管", async () => {
    mountView();
    const { confirmDialog } = await loadDialog();
    const first = confirmDialog({ message: "第一个" });
    expect(document.querySelector(".confirm-dialog-message")!.textContent).toBe("第一个");

    const second = confirmDialog({ message: "第二个" });
    await expect(first).resolves.toBe(false);
    expect(document.querySelector(".confirm-dialog-message")!.textContent).toBe("第二个");

    fireClick(document.querySelector(".confirm-dialog-confirm")!);
    await expect(second).resolves.toBe(true);
  });

  it("阅读视图不在：无界面可弹，按取消结算", async () => {
    const { confirmDialog, isConfirmDialogOpen } = await loadDialog();
    await expect(confirmDialog({ message: "m" })).resolves.toBe(false);
    expect(isConfirmDialogOpen()).toBe(false);
  });

  it("面板外点击 capture 拦截：事件不外泄（抽屉外点关闭委托收不到）", async () => {
    mountView();
    const { confirmDialog } = await loadDialog();
    const pending = confirmDialog({ message: "m" });

    const outside = document.createElement("button");
    document.body.appendChild(outside);
    let bubbledToDocument = false;
    document.addEventListener("click", () => {
      bubbledToDocument = true;
    });
    fireClick(outside);
    expect(bubbledToDocument).toBe(false);
    await expect(pending).resolves.toBe(false);
  });

  it("弹层内点击不外泄到 document（host 委托 stopPropagation）", async () => {
    mountView();
    const { confirmDialog } = await loadDialog();
    const pending = confirmDialog({ message: "m" });

    let documentClicks = 0;
    document.addEventListener("click", () => {
      documentClicks += 1;
    });
    fireClick(document.querySelector(".confirm-dialog-confirm")!);
    expect(documentClicks).toBe(0);
    await expect(pending).resolves.toBe(true);
  });

  it("安全默认焦点落在取消键；Tab / Shift+Tab 在层内环绕", async () => {
    mountView();
    const { confirmDialog } = await loadDialog();
    const pending = confirmDialog({ message: "确定删除？", confirmText: "删除", danger: true });

    const cancel = document.querySelector<HTMLElement>(".confirm-dialog-cancel")!;
    const confirm = document.querySelector<HTMLElement>(".confirm-dialog-confirm")!;
    expect(document.activeElement).toBe(cancel);

    confirm.focus();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(cancel);

    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true })
    );
    expect(document.activeElement).toBe(confirm);

    fireClick(cancel);
    await expect(pending).resolves.toBe(false);
  });

  it("关闭 / 取消后焦点归还仍有效的触发控件", async () => {
    mountView();
    const trigger = document.createElement("button");
    trigger.textContent = "删除";
    document.getElementById("biliscript-reading-view")!.appendChild(trigger);
    trigger.focus();

    const { confirmDialog } = await loadDialog();
    const pending = confirmDialog({ message: "m" });
    expect(document.activeElement).toBe(document.querySelector(".confirm-dialog-cancel"));

    fireClick(document.querySelector(".confirm-dialog-confirm")!);
    await expect(pending).resolves.toBe(true);
    expect(document.activeElement).toBe(trigger);
  });

  it("触发控件已从文档移除时不归还焦点（也不抛错）", async () => {
    mountView();
    const trigger = document.createElement("button");
    document.getElementById("biliscript-reading-view")!.appendChild(trigger);
    trigger.focus();

    const { confirmDialog } = await loadDialog();
    const pending = confirmDialog({ message: "m" });
    trigger.remove();
    expect(document.activeElement).toBe(document.querySelector(".confirm-dialog-cancel"));

    fireClick(document.querySelector(".confirm-dialog-cancel")!);
    await expect(pending).resolves.toBe(false);
    expect(document.activeElement).not.toBe(trigger);
  });

  it("视图销毁按 view-destroyed 结算并释放事件捕获；重开可新建弹层", async () => {
    mountView();
    const { confirmDialogWithResult, dismissConfirmDialog, isConfirmDialogOpen } = await loadDialog();
    const pending = confirmDialogWithResult({ message: "m" });

    dismissConfirmDialog();
    await expect(pending).resolves.toBe("view-destroyed");
    expect(isConfirmDialogOpen()).toBe(false);
    expect(document.querySelector(".confirm-dialog-host")).toBeNull();

    const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    document.dispatchEvent(escape);
    expect(escape.defaultPrevented).toBe(false);
    const outside = document.createElement("button");
    document.body.appendChild(outside);
    const documentClick = vi.fn();
    document.addEventListener("click", documentClick);
    fireClick(outside);
    expect(documentClick).toHaveBeenCalledTimes(1);

    mountView();
    const reopened = confirmDialogWithResult({ message: "重开" });
    fireClick(document.querySelector(".confirm-dialog-confirm")!);
    await expect(reopened).resolves.toBe("confirmed");
  });

  it("allowHostPortal：文摘面板未展开时挂载宿主页轻 DOM 弹层（无 Shadow DOM），支持四象限主题、焦点圈禁与 Escape 取消且不弹开面板", async () => {
    const { state } = await import("@biliscript/reader/state/page-state");
    state.setSettings({
      ...state.settings,
      readerTheme: "dark",
      readerThemeUserSet: true,
      readerPalette: "editorial"
    });
    const { confirmDialog, isConfirmDialogOpen } = await loadDialog();

    const pending = confirmDialog({
      title: "确认生成全片概览",
      message: "预计约 12 次调用 / 约 200,000 token，可取消",
      confirmText: "继续",
      allowHostPortal: true
    });

    await vi.waitFor(() => {
      expect(document.getElementById("biliscript-host-confirm-portal")).not.toBeNull();
    });
    const portal = document.getElementById("biliscript-host-confirm-portal");
    expect(portal).not.toBeNull();
    expect(portal?.shadowRoot).toBeNull();
    expect(portal?.dataset.theme).toBe("dark");
    expect(portal?.dataset.palette).toBe("editorial");
    expect(document.getElementById("biliscript-reading-view")).toBeNull();
    expect(isConfirmDialogOpen()).toBe(true);

    const cancelBtn = portal!.querySelector<HTMLButtonElement>(".confirm-dialog-cancel")!;
    const confirmBtn = portal!.querySelector<HTMLButtonElement>(".confirm-dialog-confirm")!;
    expect(document.activeElement).toBe(cancelBtn);

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(confirmBtn);

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await expect(pending).resolves.toBe(false);
    expect(document.getElementById("biliscript-host-confirm-portal")).toBeNull();
    expect(document.getElementById("biliscript-reading-view")).toBeNull();
  });

  it("allowHostPortal：系统全屏态挂载于 fullscreenElement 内且位于伴看浮窗之后，点击确认后清理弹层", async () => {
    const player = document.createElement("div");
    player.className = "bpx-player-container";
    const liveOverlay = document.createElement("div");
    liveOverlay.id = "biliscript-fullscreen-live-overlay";
    player.appendChild(liveOverlay);
    document.body.appendChild(player);

    const readingView = document.createElement("div");
    readingView.id = "biliscript-reading-view";
    readingView.classList.add("open");
    document.body.appendChild(readingView);

    Object.defineProperty(document, "fullscreenElement", {
      configurable: true,
      get: () => player
    });

    try {
      const { confirmDialog } = await loadDialog();
      const pending = confirmDialog({
        title: "确认生成全片概览",
        message: "预计约 1 次调用 / 约 240,000 token，可取消",
        confirmText: "继续",
        allowHostPortal: true
      });

      await vi.waitFor(() => {
        expect(document.getElementById("biliscript-host-confirm-portal")).not.toBeNull();
      });
      const portal = document.getElementById("biliscript-host-confirm-portal");
      expect(portal?.parentElement).toBe(player);
      expect(player.lastElementChild).toBe(portal);
      expect(readingView.querySelector(".confirm-dialog-host")).toBeNull();

      fireClick(portal!.querySelector(".confirm-dialog-confirm")!);
      await expect(pending).resolves.toBe(true);
      expect(document.getElementById("biliscript-host-confirm-portal")).toBeNull();
    } finally {
      Object.defineProperty(document, "fullscreenElement", {
        configurable: true,
        get: () => null
      });
    }
  });

  it("allowHostPortal：网页全屏隐藏文摘面板时也改走宿主轻 DOM 弹层而非挂进不可见面板", async () => {
    const player = document.createElement("div");
    player.className = "bpx-player-container bpx-state-web-fullscreen";
    document.body.appendChild(player);
    const readingView = document.createElement("div");
    readingView.id = "biliscript-reading-view";
    readingView.classList.add("open");
    document.body.appendChild(readingView);

    const { confirmDialog } = await loadDialog();
    const pending = confirmDialog({
      message: "预计约 12 次调用 / 约 180,000 token，可取消",
      allowHostPortal: true
    });

    await vi.waitFor(() => {
      expect(document.getElementById("biliscript-host-confirm-portal")).not.toBeNull();
    });
    const portal = document.getElementById("biliscript-host-confirm-portal");
    expect(portal?.parentElement).toBe(document.body);
    expect(readingView.querySelector(".confirm-dialog-host")).toBeNull();

    fireClick(portal!.querySelector(".confirm-dialog-mask")!);
    await expect(pending).resolves.toBe(false);
    expect(document.getElementById("biliscript-host-confirm-portal")).toBeNull();
  });

  it("allowHostPortal：等待样式就绪后再挂载宿主弹层；样式加载期间取消不残留孤儿节点", async () => {
    const styleResolvers: Array<(value: unknown) => void> = [];
    const sendMessageSpy = vi.spyOn(chrome.runtime, "sendMessage").mockImplementation(((msg: unknown, cb?: unknown) => {
      if (msg && typeof msg === "object" && (msg as { type?: string }).type === "content-style-insert") {
        return new Promise((resolve) => {
          styleResolvers.push((val) => {
            if (typeof cb === "function") cb(val);
            resolve(val);
          });
        });
      }
      if (typeof cb === "function") cb({ ok: true });
      return Promise.resolve({ ok: true });
    }) as typeof chrome.runtime.sendMessage);

    try {
      const { confirmDialog, closeConfirmDialog, isConfirmDialogOpen } = await loadDialog();
      const first = confirmDialog({ message: "等待样式", allowHostPortal: true });
      expect(isConfirmDialogOpen()).toBe(true);
      expect(document.getElementById("biliscript-host-confirm-portal")).toBeNull();

      closeConfirmDialog();
      await expect(first).resolves.toBe(false);
      for (const resolveStyle of styleResolvers) {
        resolveStyle({ ok: true });
      }
      await Promise.resolve();
      await Promise.resolve();
      expect(document.getElementById("biliscript-host-confirm-portal")).toBeNull();
    } finally {
      sendMessageSpy.mockRestore();
    }
  });

  it("reader-gate.css 为 #biliscript-host-confirm-portal 覆盖降低透明度规则", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const css = fs.readFileSync(
      path.resolve(process.cwd(), "packages/reader/src/styles/reader-gate.css"),
      "utf8"
    );
    expect(css).toContain('#biliscript-host-confirm-portal#biliscript-host-confirm-portal[data-biliscript-reduce-transparency="1"]');
    expect(css).toContain('#biliscript-host-confirm-portal#biliscript-host-confirm-portal[data-biliscript-reduce-transparency="1"]:not([data-theme="dark"]):not([data-palette="editorial"])');
    expect(css).toContain('#biliscript-host-confirm-portal#biliscript-host-confirm-portal[data-biliscript-reduce-transparency="1"][data-theme="dark"]:not([data-palette="editorial"])');
    expect(css).toContain('#biliscript-host-confirm-portal#biliscript-host-confirm-portal:not([data-theme="dark"]):not([data-palette="editorial"])');
    expect(css).toContain('#biliscript-host-confirm-portal#biliscript-host-confirm-portal[data-theme="dark"]:not([data-palette="editorial"])');
  });
});
