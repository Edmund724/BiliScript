import type { Preferences } from "../plugins/reader.js";
import { providerSettings } from "./providers.js";

function accountGuide() {
  return `<h1>B 站账号</h1>
    <p>从首页打开 B 站官方片单，在网页内登录并选择视频。登录仅在官方网页内生效，伴读只读取公开字幕。</p>`;
}

function modelGuide() {
  return `<h1>模型与服务</h1>
    <p>在魔搭社区（ModelScope）查看免费额度，到「设置 → 访问令牌」创建密钥。</p>
    <p>配置 AI 模型即可生成概览和对话。双语字幕可直接使用。</p>
    <div data-providers></div>`;
}

function shareGuide() {
  return `<h1>打开视频</h1>
    <p>在哔哩哔哩视频页点「分享」，选择 BiliScript。</p>
    <p>也可以在其他应用中选中视频链接或编号，点「BiliScript 伴读」。</p>`;
}

export function setupPage(back: () => void) {
  const element = document.createElement("section");
  element.className = "mobile-page";
  element.innerHTML = `<nav><button type="button">返回</button></nav>${modelGuide()}`;
  element.querySelector("button")!.onclick = back;
  const panel = providerSettings(element.querySelector<HTMLElement>("[data-providers]")!);
  return { element, back: panel.back };
}

export function onboarding(finish: (patch: Preferences) => Promise<void>, report: (error: unknown) => void) {
  const steps = [accountGuide, modelGuide, shareGuide];
  const element = document.createElement("section");
  element.className = "mobile-page";
  let index = 0;
  let panel: ReturnType<typeof providerSettings> | undefined;
  function back() {
    if (panel?.back()) return true;
    if (!index) return false;
    index--;
    render();
    return true;
  }
  function complete() {
    if (element.ariaBusy === "true" || (panel && !panel.canLeave())) return;
    element.ariaBusy = "true";
    void finish({ onboarded: true }).catch(report).finally(() => { element.ariaBusy = "false"; });
  }
  function render() {
    const last = index === steps.length - 1;
    element.innerHTML = `<nav>
        <button type="button" data-prev ${index ? "" : "hidden"}>上一步</button>
        <span>第 ${index + 1} 步，共 ${steps.length} 步</span>
        <button type="button" data-skip>跳过</button>
      </nav>
      <div>${steps[index]!()}</div>
      <button type="button" class="primary">${last ? "开始伴读" : "下一步"}</button>`;
    element.scrollTop = 0;
    element.querySelector<HTMLButtonElement>("[data-prev]")!.onclick = back;
    element.querySelector<HTMLButtonElement>("[data-skip]")!.onclick = complete;
    element.querySelector<HTMLButtonElement>(".primary")!.onclick = () => {
      if (last) return complete();
      if (panel?.back()) return;
      index++;
      render();
    };
    const providers = element.querySelector<HTMLElement>("[data-providers]");
    panel = providers ? providerSettings(providers) : undefined;
  }
  render();
  return { element, back };
}
