import { isBrowsable } from "@biliscript/core/shared/external-host";
import { isPageDocument } from "../general/page-body.js";
import { withoutUrls } from "../general/page-source.js";

const EXTENSION = "[id^=biliscript-],[class^=biliscript-],[class*=' biliscript-']";
const PRIVATE = [
  "script,style,noscript,template,svg,canvas,iframe,object,embed,audio,video,dialog,[role=dialog]",
  "[hidden],[aria-hidden=true],[inert],[data-private],[contenteditable],[role=textbox],[role=combobox]",
  EXTENSION
].join(",");
const OMIT = PRIVATE + ",form,input,textarea,select,option,datalist";
const SENSITIVE = "input[type=password],input[autocomplete~=one-time-code],input[autocomplete*=cc-],input[autocomplete~=current-password]";
const BLOCKED = /登录|登出|退出|注册|支付|结算|付款|购买|订阅|删除|点赞|收藏|关注|投币|提交|举报|发送|下单|充值|下载|\b(?:sign\s*(?:in|out|up)|log\s*(?:in|out)|register|pay|buy|checkout|subscribe|delete|submit|send|download)\b/i;
const MUTATION = /(?:^|[/?&=_-])(?:delete|remove|unsubscribe|follow|unfollow|vote|like|buy|purchase|refund|submit|send|download)(?:$|[/?&=_-])/i;
const LIMIT = 6000;

export class PageError extends Error {}

export interface Target {
  element: HTMLElement;
  action: "navigate" | "expand" | "more" | "next";
  label: string;
  href?: string;
}

function visible(element: Element) {
  const style = getComputedStyle(element);
  return style.display !== "none" && style.visibility === "visible" && style.opacity !== "0" && style.contentVisibility !== "hidden";
}

function displayed(element: Element) {
  if (!element.isConnected || element.closest(EXTENSION) || !element.getClientRects().length) return false;
  for (let node: Element | null = element; node; node = node.parentElement) {
    if (!visible(node)) return false;
  }
  return true;
}

export function checkPage(url: string) {
  if (window.top !== window || location.href !== url || !isBrowsable(url) || !document.body || document.body.closest(PRIVATE) || !isPageDocument(document)) {
    throw new PageError("网页地址或文档已变化，请重新选择网页。");
  }
  if (/^(?:登录|注册|支付|结算|收银台|付款|sign in|log in|checkout|payment)(?:\s|[·|_-]|$)/i.test(document.title.trim()) ||
      Array.from(document.querySelectorAll(SENSITIVE)).some(displayed)) {
    throw new PageError("网页包含登录、验证或支付信息，请手动处理后选择其他页面。");
  }
}

export function hit(element: HTMLElement) {
  const box = element.getBoundingClientRect();
  const x = box.left + box.width / 2;
  const y = box.top + box.height / 2;
  return box.width > 0 && box.height > 0 && element.contains(document.elementFromPoint(x, y));
}

function buttonAction(label: string) {
  if (/^(?:展开(?:全部|全文|更多|详情|内容|评论|回复)?|查看全文|阅读全文|expand(?: all)?|read more|show more)$/i.test(label)) return "expand";
  if (/^(?:加载更多(?:内容|评论|回复|结果)?|查看更多(?:内容|评论|回复|结果)?|load more(?: results)?)$/i.test(label)) return "more";
  if (/^(?:下一页|下页|next(?: page)?)\s*[›»>→]?$/i.test(label)) return "next";
  return null;
}

export function identify(element: HTMLElement): Target | null {
  if (element.closest(OMIT + ",[aria-disabled=true],:disabled") || !displayed(element) ||
      element.querySelector("form,input,textarea,select,[contenteditable],[data-private]," + EXTENSION)) return null;
  const text = element.innerText.trim().replace(/\s+/g, " ");
  const aria = element.getAttribute("aria-label")?.trim();
  const label = text || aria || element.title.trim();
  if (!label || BLOCKED.test([label, aria, element.title].join(" "))) return null;
  if (element instanceof HTMLAnchorElement) {
    const raw = element.getAttribute("href")?.trim();
    if (!raw || raw.startsWith("#") || element.hasAttribute("download") || !isBrowsable(element.href)) return null;
    if (MUTATION.test(element.pathname + element.search)) return null;
    return { element, label, action: "navigate", href: element.href };
  }
  if (element.parentElement instanceof HTMLDetailsElement && element.tagName === "SUMMARY") {
    return element.parentElement.open ? null : { element, label, action: "expand" };
  }
  if (element.closest("a,label,[form],[formaction],[aria-expanded=true]") || element.matches("[type=submit],[type=reset],[popovertarget],[commandfor]")) return null;
  const action = buttonAction(label);
  if (!action || (aria && buttonAction(aria) !== action)) return null;
  return { element, label, action };
}

interface Search {
  input: HTMLInputElement;
  url?: URL;
}

export function findSearch(): Search | null {
  for (const input of document.querySelectorAll("input")) {
    if (input.type !== "search" && !(input.type === "text" &&
        (input.closest("[role=searchbox],[role=search],search") || /搜索|站内搜|search/i.test(input.placeholder + input.getAttribute("aria-label"))))) continue;
    if (input.readOnly || input.closest(PRIVATE + ",:disabled,[aria-disabled=true]") || !displayed(input) || !hit(input)) continue;
    const form = input.form;
    if (!form) return { input };
    if (!/^(q|s|query|search|keyword|keywords|wd|kw|text)$/i.test(input.name) ||
        !/^(get)?$/i.test(form.getAttribute("method") || "")) continue;
    const action = form.getAttribute("action") || location.href;
    if (!URL.canParse(action, document.baseURI)) continue;
    const url = new URL(action, document.baseURI);
    if (url.origin !== location.origin || !isBrowsable(url.href) || MUTATION.test(url.pathname)) continue;
    url.search = "";
    url.hash = "";
    return { input, url };
  }
  return null;
}

function inView(box: DOMRect) {
  return box.width > 0 && box.height > 0 && box.right > 0 && box.left < innerWidth && box.bottom > 0 && box.top < innerHeight;
}

// 长段落常只有一个文本节点，按实际换行位置截取当前视口。
function offsetAt(range: Range, node: Text, y: number) {
  let low = 0;
  let high = node.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    range.setStart(node, middle);
    range.setEnd(node, middle + 1);
    if (range.getBoundingClientRect().bottom <= y) low = middle + 1;
    else high = middle;
  }
  return low;
}

export function snapshot(register: (target: Target) => string) {
  let output = findSearch() ? "[search]\n" : "";
  const range = document.createRange();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (node.parentElement instanceof HTMLDetailsElement && !node.parentElement.open &&
          !(node instanceof Element && node.tagName === "SUMMARY")) return NodeFilter.FILTER_REJECT;
      if (!(node instanceof Element)) return NodeFilter.FILTER_ACCEPT;
      if (node.matches(OMIT) || !visible(node)) return NodeFilter.FILTER_REJECT;
      const box = node.getBoundingClientRect();
      if (box.width && box.height && !inView(box)) return NodeFilter.FILTER_REJECT;
      if (!(node instanceof HTMLElement) || !node.matches("a[href],button,summary,[role=button]")) return NodeFilter.FILTER_SKIP;
      const target = identify(node);
      if (!target) return node.matches("button,[role=button]") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP;
      if (hit(node) && output.length + 160 <= LIMIT) {
        output += "[" + register(target) + "] " + target.action + " " + withoutUrls(target.label).slice(0, 120) + "\n";
      }
      return NodeFilter.FILTER_REJECT;
    }
  });
  for (let node = walker.nextNode(); node && output.length < LIMIT; node = walker.nextNode()) {
    if (!(node instanceof Text) || !node.data.trim()) continue;
    range.selectNodeContents(node);
    const rect = range.getBoundingClientRect();
    if (!inView(rect)) continue;
    const start = rect.top < 0 ? offsetAt(range, node, 0) : 0;
    const end = rect.bottom > innerHeight ? offsetAt(range, node, innerHeight) : node.length;
    const text = withoutUrls(node.data.slice(start, end)).replace(/\s+/g, " ");
    if (text) output += text.slice(0, LIMIT - output.length) + "\n";
  }
  const above = scrollY > 0 ? "scroll_up" : "";
  const below = scrollY + innerHeight + 1 < document.documentElement.scrollHeight ? "scroll_down" : "";
  return [output.trim(), above, below].filter(Boolean).join("\n");
}
