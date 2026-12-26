import path from "node:path";
import { CDP, screenshot, waitFor } from "./harness.mjs";

const toggle = "#biliscript-reading-chat-browser-pill";
const fixture = `<title>海水观测</title>
  <details><summary>展开说明</summary>HIDDEN_SALINITY_36</details>
  <form role="search" action="/find" method="get"><input type="search" name="q" value="DRAFT_SEARCH">
    <input type="hidden" name="tracking" value="SECRET_FIELD"></form>
  <button onclick="this.dataset.written='yes'">提交评论</button>
  <a href="/next?tracking=PRIVATE_QUERY">下一页</a>`;

const readTools = [
  ["snapshot", () => ({})],
  ["interact", output => ({ action: "expand", ref: /\[(e\d+)\] expand/.exec(output)?.[1] })],
  ["navigate", output => ({ ref: /\[(e\d+)\] navigate/.exec(output)?.[1] })],
  ["search", () => ({ page: "current", query: "SALT_QUERY" })],
  ["navigate", () => ({ ref: "https://api.deepseek.com/forbidden" })]
];

function operationFixture(offscreen, tools, answer, pauseAt) {
  const requests = [];
  const gate = Promise.withResolvers();
  async function respond({ requestId, request }) {
    const body = JSON.parse(request.postData);
    const tool = tools[requests.length];
    const latest = body.messages.at(-1).content;
    requests.push(body);
    if (requests.length === pauseAt) await gate.promise;
    const delta = tool ? { tool_calls: Array.from({length:tool[2] ?? 1}, (_, index) => ({
      index, id: "lookup_" + answer + "_" + requests.length + "_" + index, type: "function",
      function: { name: "browser_" + tool[0], arguments: JSON.stringify(tool[1](latest)) }
    })) } : { content: "已收到问题 " + answer + " [1]" };
    const chunk = (delta, finish_reason) => "data: " + JSON.stringify({ choices: [{ index:0, delta, finish_reason }] }) + "\n\n";
    const text = chunk(delta, null) + chunk({}, tool ? "tool_calls" : "stop") + "data: [DONE]\n\n";
    return offscreen.send("Fetch.fulfillRequest", {
      requestId, responseCode: 200, responseHeaders: [{name:"Content-Type",value:"text/event-stream"}],
      body: Buffer.from(text).toString("base64")
    });
  }
  return { requests, respond, resume: gate.resolve };
}

export async function checkBrowserOperations({ctx, panel, cdp, worker, offscreen, listen, out, check, child, click, send}) {
  const interceptor = await CDP.connect(ctx.browser.version.webSocketDebuggerUrl);
  ctx.cdps.push(interceptor);
  const visited = [];
  interceptor.on("Fetch.requestPaused", ({ requestId, request }) => {
    const url = new URL(request.url);
    visited.push(url.pathname + url.search);
    const content = {
      "/next": "<title>第二页</title><p>PAGE_TWO_EVIDENCE</p>",
      "/find": "<title>搜索结果</title><p>SEARCH_EVIDENCE</p>",
      "/reading": fixture
    }[url.pathname] ?? "未找到";
    void interceptor.send("Fetch.fulfillRequest", { requestId, responseCode:200,
      responseHeaders:[{name:"Content-Type",value:"text/html; charset=utf-8"}],
      body: Buffer.from("<!doctype html><meta charset=utf-8>" + content).toString("base64")
    }).catch(() => {});
  });
  await interceptor.send("Fetch.enable", { patterns: [{ urlPattern: "https://api.deepseek.com/*" }] });
  await cdp.evaluate("document.body.innerHTML = " + JSON.stringify(fixture));
  const model = operationFixture(offscreen, readTools, 12);
  listen(model.respond);
  const oldId = await panel.evaluate("window.biliscriptGeneralPanel.id");
  await click(panel, "#biliscript-reading-chat-more-btn");
  await click(panel, "#biliscript-reading-chat-new-btn");
  await waitFor("切换到浏览任务", () => panel.evaluate(child(`window.biliscriptGeneralPanel?.id !== "${oldId}" && !!input`)));
  const isEnabled = () => panel.evaluate(child(`d.querySelector("${toggle}").getAttribute("aria-pressed") === "true"`));
  check("新对话默认关闭浏览器操作", !await isEnabled());
  await click(panel, ".chat-tools-btn");
  await click(panel, toggle);
  await waitFor("当前对话允许操作", isEnabled);
  await waitFor("菜单展开完成", () => panel.evaluate(child('!d.querySelector(".chat-tools-menu").getAnimations().length')));
  await screenshot(panel, path.join(out, "browser-enabled.png"));
  await click(panel, ".chat-tools-btn");
  await send(panel, "展开此页，翻页并站内搜索", 12);
  const output = i => model.requests[i]?.messages.at(-1).content ?? "";
  const tools = i => model.requests[i]?.tools?.filter(t => t.function?.name.startsWith("browser_")) ?? [];
  check("联网关闭时仍可独立使用四个浏览器工具", tools(0).length === 4);
  check("原页快照不带编辑区、折叠正文或敏感 URL", output(1).includes("展开说明") &&
    !/DRAFT_SEARCH|PRIVATE_QUERY|SECRET_FIELD|HIDDEN_SALINITY/.test(output(1)));
  check("按元素编号展开并读取，未操作业务按钮", output(2).includes("HIDDEN_SALINITY_36") &&
    await cdp.evaluate('document.querySelector("details").open && !document.querySelector("button").dataset.written'));
  check("在后台读取下一页并保留原始页面", output(3).includes("PAGE_TWO_EVIDENCE") &&
    await cdp.evaluate('location.pathname === "/reading"'));
  check("搜索只提交本次查询词", visited.includes("/find?q=SALT_QUERY") && output(4).includes("SEARCH_EVIDENCE"));
  check("拒绝直接构造导航地址", !visited.includes("/forbidden") && output(5).includes("参数无效"));
  await waitFor("回收后台页", () => worker.evaluate('chrome.tabs.query({url:"https://api.deepseek.com/*"}).then(t=>t.length===1)'));
  const sources = await panel.evaluate(child(`[...d.querySelectorAll(".chat-browser-sources a")].map(a=>a.href)`));
  check("保留可点击来源，移除跟踪参数和查询词", sources.includes("https://api.deepseek.com/next") &&
    sources.every(url => !/[?#]/.test(url)));
  const stored = await panel.evaluate(`chrome.runtime.sendMessage({type:"subtitle-cache",op:"get-conversation",
    id:window.biliscriptGeneralPanel.id}).then(r=>JSON.stringify(r.conversation))`);
  check("历史保留操作摘要，不留快照和工具参数", stored.includes("browser-receipt:") &&
    !/SALT_QUERY|HIDDEN_SALINITY|PAGE_TWO_EVIDENCE|PRIVATE_QUERY|SECRET_FIELD|forbidden/.test(stored));
  await screenshot(panel, path.join(out, "browser-sources.png"));

  async function ask(text) {
    await click(panel, "#biliscript-reading-chat-input");
    await panel.send("Input.insertText", { text });
    await click(panel, ".chat-send-btn");
  }
  const current = await worker.evaluate("chrome.tabs.query({active:true,currentWindow:true}).then(t=>t[0].id)");
  const again = operationFixture(offscreen, [
    ["snapshot", () => ({page:"pages"})],
    ["navigate", snapshot => ({ref:/(h\d+) \[2\] 第二页/.exec(snapshot)?.[1]})],
    ["snapshot", () => ({page:"t1"})]
  ], 14, 3);
  listen(again.respond);
  await ask("重新查看第二个来源");
  await waitFor("历史查阅完成", () => again.requests.length === 3);
  check("重访历史来源时重新读取页面", again.requests[2].messages.at(-1).content.includes("PAGE_TWO_EVIDENCE"));
  const target = await worker.evaluate('chrome.tabs.query({url:"https://api.deepseek.com/next"}).then(t=>t[0])');
  check("临时页后台静音", !target.active && target.mutedInfo.muted);
  await worker.evaluate(`chrome.tabs.update(${target.id},{active:true})`);
  await waitFor("接管后离开原对话", () => panel.evaluate('!!document.querySelector(".general-chat-start")'));
  await worker.evaluate(`chrome.tabs.update(${current},{active:true})`);
  await waitFor("切回后保留浏览开关", isEnabled);
  again.resume();
  await waitFor("完成已接管的任务", () => panel.evaluate(child('d.body.innerText.includes("已收到问题 14")')));
  check("接管后停止操作且不关闭用户页", again.requests[3].messages.at(-1).content.includes("接管") &&
    await worker.evaluate(`chrome.tabs.get(${target.id}).then(tab=>tab.url.endsWith("/next"))`));
  await worker.evaluate(`chrome.tabs.remove(${target.id})`);
  check("回放来源且不把临时页加入共享", await panel.evaluate(child(
    '!!d.querySelector(".chat-browser-sources a[href$=next]") && !d.querySelector(".general-page-chip")')));

  const deny = operationFixture(offscreen, [["search", () => ({page:"bilibili",query:"查看教程"})]], 15);
  listen(deny.respond);
  await ask("在 B 站查找教程");
  const grant = await waitFor("单站授权", () => worker.evaluate(`chrome.tabs.query({}).then(t=>
    t.find(item=>item.url?.startsWith(chrome.runtime.getURL("entry/permission-grant.html?"))))`));
  check("搜索权限仅申请目标站", new URL(grant.url).searchParams.get("origins") === '["https://search.bilibili.com/*"]');
  await worker.evaluate(`chrome.windows.remove(${grant.windowId})`);
  await waitFor("拒绝后继续回答", () => panel.evaluate(child('d.body.innerText.includes("已收到问题 15")')));
  check("拒绝后不向目标站提交请求", deny.requests[1].messages.at(-1).content.includes("跳过该站") &&
    await worker.evaluate('chrome.tabs.query({url:"https://search.bilibili.com/*"}).then(t=>!t.length)'));

  const quota = operationFixture(offscreen, [
    ["navigate", () => ({ref:"u1"}), 4],
    ["snapshot", () => ({page:"pages"}), 17]
  ], 18, 2);
  listen(quota.respond);
  await ask("对照 https://api.deepseek.com/next");
  await waitFor("并发请求完成", () => quota.requests.length === 2);
  check("同轮打开四页后仅保留三个临时页", await worker.evaluate(
    'chrome.tabs.query({url:"https://api.deepseek.com/next"}).then(t=>t.length===3)'));
  quota.resume();
  await waitFor("操作数限制后仍可作答", () => panel.evaluate(child('d.body.innerText.includes("已收到问题 18")')));
  check("单轮多工具调用按动作计数，第 21 次被拒绝", quota.requests[2].messages.at(-1).content.includes("已达上限") &&
    !quota.requests[2].messages.at(-2).content.includes("已达上限"));
  await waitFor("释放预算测试标签页", () => worker.evaluate('chrome.tabs.query({url:"https://api.deepseek.com/next"}).then(t=>!t.length)'));

  const cancelled = operationFixture(offscreen, [
    ["navigate", () => ({ref:"u1"})], ["snapshot", () => ({page:"t1"})]
  ], 16, 2);
  listen(cancelled.respond);
  await ask("查看 https://api.deepseek.com/next");
  await waitFor("已读指定链接", () => cancelled.requests.length === 2);
  await click(panel, ".chat-tools-btn");
  await click(panel, toggle);
  await click(panel, ".chat-tools-btn");
  await waitFor("关闭开关立即释放临时页", () => worker.evaluate('chrome.tabs.query({url:"https://api.deepseek.com/next"}).then(t=>!t.length)'));
  cancelled.resume();
  await waitFor("已关闭工具后完成回答", () => panel.evaluate(child('d.body.innerText.includes("已收到问题 16")')));
  check("关闭后拒绝本轮后续操作", cancelled.requests[2].messages.at(-1).content.includes("已关闭"));
  const off = operationFixture(offscreen, [], 17);
  listen(off.respond);
  await send(panel, "只根据上一轮回答", 17);
  check("关闭后不再提供浏览器工具或重发快照", !off.requests[0].tools?.some(t=>t.function.name.startsWith("browser_")) &&
    !/SALT_QUERY|HIDDEN_SALINITY|PAGE_TWO_EVIDENCE|PRIVATE_QUERY|SECRET_FIELD/.test(JSON.stringify(off.requests[0])));
  await interceptor.send("Fetch.disable");
}
