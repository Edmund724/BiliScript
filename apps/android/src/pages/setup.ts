import type { Preferences } from "../plugins/reader.js";

function accountGuide() {
  return `<h1>B 站账号</h1>
    <p>部分 AI 字幕需要登录。请在哔哩哔哩客户端登录后查看，伴读应用暂时只读取公开字幕。</p>`;
}

function modelGuide() {
  return `<h1>AI 模型密钥</h1>
    <p>免费平台指引</p>
    <p>在魔搭社区（ModelScope）查看免费额度，在「设置 → 访问令牌」创建密钥。</p>
    <p>AI 概览和对话需要模型密钥。手机端暂不支持填写密钥或导入桌面版 JSON 配置，双语字幕可直接使用。</p>`;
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
  return { element };
}

export function onboarding(finish: (patch: Preferences) => Promise<void>, report: (error: unknown) => void) {
  const steps = [accountGuide, modelGuide, shareGuide];
  const element = document.createElement("section");
  element.className = "mobile-page";
  let index = 0;
  function back() {
    if (!index) return false;
    index--;
    render();
    return true;
  }
  function complete() {
    if (element.ariaBusy === "true") return;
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
      <div aria-live="polite">${steps[index]!()}</div>
      <button type="button" class="primary">${last ? "开始伴读" : "下一步"}</button>`;
    element.querySelector<HTMLButtonElement>("[data-prev]")!.onclick = back;
    element.querySelector<HTMLButtonElement>("[data-skip]")!.onclick = complete;
    element.querySelector<HTMLButtonElement>(".primary")!.onclick = () => {
      if (last) return complete();
      index++;
      render();
    };
  }
  render();
  return { element, back };
}
