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
  ["navigate", (_, first) => ({ ref: /\[(e\d+)\] navigate/.exec(first)?.[1] })],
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
      function: { name: "browser_" + tool[0], arguments: JSON.stringify(tool[1](latest, requests[1]?.messages.at(-1).content)) }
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
      "/next": '<title>第二页</title><p>PAGE_TWO_EVIDENCE</p><a href="/reading">首页</a>',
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
  const previousSegment = await panel.evaluate("window.biliscriptGeneralPanel.activeSegmentId");
  await click(panel, "#biliscript-reading-chat-more-btn");
  await click(panel, "#biliscript-reading-chat-new-btn");
  await waitFor("切换到浏览任务", () => panel.evaluate(child(`window.biliscriptGeneralPanel.activeSegmentId !== ${JSON.stringify(previousSegment)} && !!input`)));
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
  check("展开只回传增量，保留未变化的链接编号", !output(2).includes("navigate") && !output(3).includes("已变化"));
  check("用展开前的编号在后台读取下一页并保留原始页面", output(3).includes("PAGE_TWO_EVIDENCE") &&
    await cdp.evaluate('location.pathname === "/reading"'));
  const otherRef = /\[(e\d+)\] navigate/.exec(output(3))?.[1];
  check("同一轮不同标签页的编号不冲突", otherRef && !output(1).includes("[" + otherRef + "]"));
  check("搜索只提交本次查询词", visited.includes("/find?q=SALT_QUERY") && output(4).includes("SEARCH_EVIDENCE"));
  check("拒绝直接构造导航地址", !visited.includes("/forbidden") && output(5).includes("参数无效"));
  await waitFor("回收后台页", () => worker.evaluate('chrome.tabs.query({url:"https://api.deepseek.com/*"}).then(t=>t.length===1)'));
  const trigger = ".chat-msg-actions .chat-sources-button";
  const dismiss = '.chat-sources-sheet [aria-label="关闭来源"]';
  await click(panel, trigger);
  const sources = await panel.evaluate(child(`[...d.querySelectorAll(".chat-sources-sheet a")].map(a=>a.href)`));
  check("保留可点击来源，移除跟踪参数和查询词", sources.length === 3 && sources[1] === "https://api.deepseek.com/next" &&
    sources.every(url => !/[?#]/.test(url)));
  check("浏览器来源折叠到同一入口，展开后对应原始编号", await panel.evaluate(child(`d.querySelectorAll("${trigger}").length === 1 &&
    !d.querySelector(".chat-messages").innerText.includes("第二页") &&
    [...d.querySelectorAll(".chat-source-indices")].map(el => el.textContent).join() === "1,2,3"`)));
  await waitFor("展开来源", () => panel.evaluate(child('!d.querySelector(".chat-sources-sheet").getAnimations().length')));
  await screenshot(panel, path.join(out, "browser-sources-sheet.png"));
  await click(panel, dismiss);
  await waitFor("收起来源", () => panel.evaluate(child('!d.querySelector(".chat-sources-sheet")')));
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
  await waitFor("切到接管的页面", () => panel.evaluate(`window.biliscriptGeneralPanel.currentTab() === ${target.id}`));
  await worker.evaluate(`chrome.tabs.update(${current},{active:true})`);
  await waitFor("切回原标签页", () => panel.evaluate(`window.biliscriptGeneralPanel.currentTab() === ${current}`));
  await waitFor("切回后保留浏览开关", isEnabled);
  again.resume();
  await waitFor("完成已接管的任务", () => panel.evaluate(child('d.body.innerText.includes("已收到问题 14")')));
  check("接管后停止操作且不关闭用户页", again.requests[3].messages.at(-1).content.includes("接管") &&
    await worker.evaluate(`chrome.tabs.get(${target.id}).then(tab=>tab.url.endsWith("/next"))`));
  await worker.evaluate(`chrome.tabs.remove(${target.id})`);
  await click(panel, trigger);
  check("回放来源且不把临时页加入共享", await panel.evaluate(child(
    '!!d.querySelector(".chat-sources-sheet a[href$=next]") && !d.querySelector(".general-page-chip")')));
  await click(panel, dismiss);

  const feed = `<main><p style="height:180vh">FEED_TOP</p><article>OpenNPU</article>
    <form class="ajax-pagination-form js-ajax-pagination" method="get" action="/conduit/for_you_feed?page=2"
      onsubmit="event.preventDefault();this.outerHTML='<article>OLDER_FEED</article>'">
      <button class="ajax-pagination-btn" name="button" type="submit">更多</button></form></main><footer>Footer</footer>`;
  await cdp.evaluate('document.title = "Feed"; document.body.innerHTML = ' + JSON.stringify(feed));
  await waitFor("动态页标题更新", () => worker.evaluate(`chrome.tabs.get(${current}).then(tab=>tab.title==="Feed")`));
  await click(panel, ".chat-tools-btn");
  await click(panel, ".chat-tools-menu .general-page-add");
  await click(panel, ".general-page-row", "Feed");
  await click(panel, ".general-page-dialog .confirm-dialog-confirm", "完成");
  await waitFor("共享动态页", () => panel.evaluate(child('d.querySelector(".general-page-label")?.textContent === "Feed"')));
  const pagination = operationFixture(offscreen, [
    ["snapshot", () => ({find:"更多"})],
    ["interact", () => ({action:"scroll_down"})],
    ["interact", (_, first) => ({action:"click",ref:/\[(e\d+)\] more/.exec(first)?.[1]})],
    ["interact", (_, first) => ({action:"click",ref:/\[(e\d+)\] more/.exec(first)?.[1]})]
  ], 19);
  listen(pagination.respond);
  await send(panel, "查找更多并加载早期动态", 19);
  const pageResult = i => pagination.requests[i].messages.at(-1).content;
  check("跨视口定位 GET 分页表单里的更多", /\[e\d+\] more 更多/.test(pageResult(1)) && !pageResult(1).includes("FEED_TOP"));
  check("触底不丢失编号，可直接加载更多", pageResult(2).includes("边界") && pageResult(3).includes("OLDER_FEED") &&
    await cdp.evaluate('location.pathname === "/reading" && !!document.querySelector("article + article")'));
  check("旧编号失效时直接带回新快照", pageResult(4).includes("已变化") && pageResult(4).includes("OLDER_FEED"));
  const latest = ".chat-msg-assistant:not(:has(~ .chat-msg-assistant))";
  await waitFor("动态页回答完成", () => panel.evaluate(child(`!!d.querySelector("${latest} ${trigger}")`)));
  check("提问和回答均不附加网页标题", await panel.evaluate(child('!d.querySelector(".chat-messages").innerText.includes("Feed")')));
  await screenshot(panel, path.join(out, "feed.png"));
  await click(panel, latest + " " + trigger);
  check("共享并查阅同一页时合并网址，保留两个引用编号", await panel.evaluate(child(
    'd.querySelectorAll(".chat-search-source-row").length === 1 && d.querySelector(".chat-search-source-title").textContent === "Feed" && d.querySelector(".chat-source-indices").textContent === "1、2"')));
  await waitFor("展开动态页来源", () => panel.evaluate(child('!d.querySelector(".chat-sources-sheet").getAnimations().length')));
  await screenshot(panel, path.join(out, "feed-sources.png"));
  await click(panel, dismiss);
  await click(panel, ".general-page-remove");

  const form = `<main><form method="post" action="/submit" onsubmit="event.preventDefault();this.outerHTML='<p>SAVED_ONCE</p>'">
    <input name="title" aria-label="标题" value="PRIVATE_DRAFT">
    <select name="color" aria-label="颜色"><option>蓝</option><option>红</option></select>
    <input type="hidden" name="csrf" value="PRIVATE_HIDDEN"><button type="submit">提交评论</button></form>
    <button onclick="this.dataset.clicked='yes'">重建索引</button>
    <input type="checkbox" id="news" aria-label="接收动态提醒">
    <button>支付</button><form method="post" action="/account/security"><button>安全入口</button></form>
    <form action="https://other.example/response"><button>跨站提交</button></form>
    <form method="post" class="ajax-pagination-form" action="/vote?page=2"><button>更多</button></form>
    <form method="get" action="/conduit/for_you_feed?page=2" class="ajax-pagination-form">
      <input type="hidden" name="draft" value="PRIVATE_TEXT"><button>More</button></form></main>`;
  await cdp.evaluate("document.body.innerHTML = " + JSON.stringify(form));
  const submit = ["interact", (_, first) => ({ action:"click",ref:/\[(e\d+)\] click 提交评论/.exec(first)?.[1] })];
  const writes = operationFixture(offscreen, [
    ["snapshot", () => ({})],
    ["interact", (_, first) => ({action:"more", ref:/\[(e\d+)\] click 提交评论/.exec(first)?.[1]})],
    ["interact", (_, first) => ({action:"fill",fields:[
      {ref:/\[(e\d+)\] fill 标题/.exec(first)?.[1],value:"NEW_TITLE"},
      {ref:/\[(e\d+)\] fill 颜色/.exec(first)?.[1],value:"红"}
    ]})],
    submit, submit,
    ["interact", (_, first) => ({action:"click",ref:/\[(e\d+)\] click 重建索引/.exec(first)?.[1]})],
    ["interact", (_, first) => ({action:"click", ref:/\[(e\d+)\] click 接收动态提醒/.exec(first)?.[1]})],
    ["interact", () => ({action:"scroll_top"})], ["snapshot", () => ({find:"SAVED_ONCE"})]
  ], 20);
  const result = i => writes.requests[i].messages.at(-1).content;
  listen(writes.respond);
  const card = '.chat-tool-approval-card[data-approval-state="pending"]';
  const waitApproval = label => waitFor("确认 " + label, () => panel.evaluate(child(
    `d.querySelector('${card}')?.innerText.includes("${label}")`)));
  const approve = () => click(panel, card + ' [data-approval-action="allow"]');
  await ask("填写并提交测试评论，检查索引操作");
  await waitApproval("NEW_TITLE");
  check("写操作不允许伪装成加载更多，快照排除已有值、隐藏字段和敏感操作",
    result(2).includes("不匹配") && !/PRIVATE_|支付|安全入口|跨站提交/.test(result(1) + result(2)));
  check("带其他字段或使用 POST 的更多按钮需确认", result(1).includes("click 更多") && result(1).includes("click More"));
  check("多个字段合并预览且仅能确认本次", await panel.evaluate(child(
    `d.querySelector('${card}').innerText.includes("红") && !d.querySelector('${card} [data-approval-action="allow-session"]')`)) &&
    await cdp.evaluate('document.querySelector("input").value === "PRIVATE_DRAFT"'));
  await screenshot(panel, path.join(out,"browser-approval.png"));
  await approve();
  await waitApproval("提交评论");
  check("填表后单独确认提交，预览最终值", result(3).includes("已填写") && await panel.evaluate(child(
    `d.querySelector('${card}').innerText.includes("NEW_TITLE") && !d.querySelector('${card}').innerText.includes("PRIVATE_HIDDEN")`)) &&
    await cdp.evaluate('document.querySelector("select").value === "红"'));
  await cdp.evaluate('document.querySelector("input").value = "EDITED_LOCALLY"');
  await approve();
  await waitApproval("EDITED_LOCALLY");
  check("确认期间字段变化取消提交且不发给模型", result(4).includes("已变化") &&
    !JSON.stringify(writes.requests).includes("EDITED_LOCALLY") && await cdp.evaluate('!!document.querySelector("select")'));
  await approve();
  await waitApproval("重建索引");
  await click(panel, card + ' [data-approval-action="deny"]');
  await waitApproval("接收动态提醒");
  await cdp.evaluate('document.querySelector("#news").checked = true');
  await approve();
  await waitFor("完成填表", () => panel.evaluate(child('d.body.innerText.includes("已收到问题 20")')));
  check("确认前独立复选框状态变化，保留用户选择", result(7).includes("已变化") &&
    await cdp.evaluate('document.querySelector("#news").checked'));
  check("确认一次后提交，拒绝未知点击，超过八轮仍可读取", result(5).includes("SAVED_ONCE") &&
    result(6).includes("拒绝") && result(9).includes("SAVED_ONCE") &&
    await cdp.evaluate('!document.querySelector("button").dataset.clicked'));
  const saved = await panel.evaluate(`chrome.runtime.sendMessage({type:"subtitle-cache",op:"get-conversation",
    id:window.biliscriptGeneralPanel.id}).then(r=>JSON.stringify(r.conversation))`);
  check("历史不保留填表参数或确认卡内容", !/PRIVATE_|EDITED_LOCALLY|NEW_TITLE|SAVED_ONCE/.test(saved));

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
    ["snapshot", () => ({page:"pages"}), 37]
  ], 18, 2);
  listen(quota.respond);
  await ask("对照 https://api.deepseek.com/next");
  await waitFor("并发请求完成", () => quota.requests.length === 2);
  check("同轮打开四页后仅保留三个临时页", await worker.evaluate(
    'chrome.tabs.query({url:"https://api.deepseek.com/next"}).then(t=>t.length===3)'));
  quota.resume();
  await waitFor("操作数限制后仍可作答", () => panel.evaluate(child('d.body.innerText.includes("已收到问题 18")')));
  check("单轮多工具调用按动作计数，第 41 次被拒绝", quota.requests[2].messages.at(-1).content.includes("已达上限") &&
    !quota.requests[2].messages.at(-2).content.includes("已达上限"));
  await waitFor("释放预算测试标签页", () => worker.evaluate('chrome.tabs.query({url:"https://api.deepseek.com/next"}).then(t=>!t.length)'));

  const pending = operationFixture(offscreen, [
    ["snapshot", () => ({find:"重建索引"})],
    ["interact", output => ({action:"click",ref:/\[(e\d+)\] click 重建索引/.exec(output)?.[1]})]
  ], 21);
  listen(pending.respond);
  await ask("确认前关闭浏览器操作");
  await waitApproval("重建索引");
  await click(panel, ".chat-tools-btn");
  await click(panel, toggle);
  await click(panel, ".chat-tools-btn");
  await waitFor("取消待确认操作后继续回答", () => panel.evaluate(child('d.body.innerText.includes("已收到问题 21")')));
  check("关闭浏览器操作撤销待确认点击", pending.requests[2].messages.at(-1).content.includes("已关闭") &&
    !await panel.evaluate(child(`!!d.querySelector('${card}')`)) && await cdp.evaluate('!document.querySelector("button").dataset.clicked'));
  await click(panel, ".chat-tools-btn");
  await click(panel, toggle);
  await click(panel, ".chat-tools-btn");
  await waitFor("重新允许查阅", isEnabled);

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
