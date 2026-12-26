import { isBrowsable, isConfirmableFormTarget } from "@biliscript/core/shared/external-host";
import { isPageDocument } from "../general/page-body.js";
import { withoutUrls } from "../general/page-source.js";

const EXTENSION = "[id^=biliscript-],[class^=biliscript-],[class*=' biliscript-']";
const PRIVATE = [
  "script,style,noscript,template,svg,canvas,iframe,object,embed,audio,video,dialog,[role=dialog]",
  "[hidden],[aria-hidden=true],[inert],[data-private],[contenteditable],[role=textbox],[role=combobox]",
  EXTENSION
].join(",");
const OMIT = PRIVATE + ",option,datalist,input[type=hidden]";
const CONTROLS = "a[href],button,summary,[role=button],[role=tab],[role=menuitem],input,textarea,select";
const SENSITIVE = "input[type=password],input[name*=captcha i],input[autocomplete~=one-time-code],input[autocomplete*=cc-],input[autocomplete*=password]";
const BLOCKED = /登录|登出|退出|注册|密码|密钥|验证码|支付|结算|付款|购买|下单|充值|下载|安全设置|银行卡|信用卡|转账|注销|改密|双重验证|\b(?:sign[\s_-]*(?:in|out|up)|log[\s_-]*(?:in|out)|register|pay(?:ment)?|buy|purchase|checkout|billing|download|security|password|passcode|otp|2fa|captcha|credit card|cvv|cvc|token|passkey|secret|api[\s_-]*key)\b/i;
const WRITE = /提交|删除|发送|点赞|关注|订阅|收藏|投币|举报|保存|发布|编辑|修改|移除|加入|取消|\b(?:subscribe|follow|star|like|save|delete|submit|send|post|publish|remove|edit|add|join|cancel|report)\b/i;
const LIMIT = 3000;

export class PageError extends Error {}

export interface Target {
  element: HTMLElement;
  action: "navigate" | "expand" | "more" | "next" | "click" | "fill";
  form?: HTMLFormElement;
  checked?: boolean;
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
  if (/^(?:登录|注册|支付|结算|收银台|付款|验证码|人机验证|安全验证|captcha|sign in|log in|checkout|payment)(?:\s|[·|_-]|$)/i.test(document.title.trim()) ||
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
  if (/^(?:更多|more|(?:加载|查看)更多(?:内容|评论|回复|结果)?|load more(?: results)?)$/i.test(label)) return "more";
  if (/^(?:下一页|下页|next(?: page)?)\s*[›»>→]?$/i.test(label)) return "next";
  return null;
}

export type Field = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

export function isField(element: Element): element is Field {
  return element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement;
}

function isButtonInput(element: HTMLInputElement) {
  return element.type === "submit" || element.type === "button";
}

function controlName(element: HTMLElement) {
  if (element instanceof HTMLInputElement && isButtonInput(element)) {
    return withoutUrls(element.value || element.getAttribute("aria-label") || (element.type === "submit" ? "提交" : ""));
  }
  const text = isField(element)
    ? element.getAttribute("aria-label") || fieldLabel(element) || element.getAttribute("placeholder") || element.name
    : element.innerText || element.getAttribute("aria-label") || element.title;
  return withoutUrls(text || "").replace(/\s+/g, " ").trim();
}

function fieldLabel(element: Field) {
  const label = element.labels?.[0];
  if (!label || label.closest(PRIVATE)) return "";
  if (!label.contains(element)) return label.innerText;
  return Array.from(label.childNodes).filter(node => node.nodeType === Node.TEXT_NODE).map(node => node.textContent).join(" ");
}

function sensitiveField(item: Element) {
  if (item.matches(SENSITIVE + ",input[type=file]") || item.closest("[data-private]")) return true;
  if (!isField(item) || item.matches("input[type=hidden]")) return false;
  return BLOCKED.test([item.name, item.id, item.getAttribute("aria-label"), item.getAttribute("placeholder"), fieldLabel(item)].join(" ").replace(/_/g, " "));
}

function formTarget(form: HTMLFormElement) {
  const raw = form.getAttribute("action") || location.href;
  if (!URL.canParse(raw, document.baseURI) ||
      form.matches("[target]:not([target='_self' i]),[method=dialog i]") || form.closest(PRIVATE)) return;
  const url = new URL(raw, document.baseURI);
  if (url.origin !== location.origin || !isConfirmableFormTarget(url.href) || BLOCKED.test(decodeURIComponent(url.pathname))) return;
  if (Array.from(form.elements).some(sensitiveField)) return;
  return url;
}

function pagination(button: HTMLElement, form: HTMLFormElement, url: URL) {
  return button instanceof HTMLButtonElement && button.type === "submit" &&
    form.matches("[method=get i]") && form.elements.length === 1 && form.elements.item(0) === button &&
    (!button.name || button.name === "button") && !button.value && isBrowsable(url.href) &&
    /(?:^|[\s_-])pagination(?:$|[\s_-])/i.test(form.className + " " + button.className) &&
    Array.from(url.searchParams.keys()).some(key => /^(page|cursor|offset|after)$/i.test(key));
}

export function identify(element: HTMLElement, forms?: Map<HTMLFormElement, URL | undefined>): Target | null {
  if (element.closest(PRIVATE + ",[aria-disabled=true],:disabled") || !displayed(element) ||
      element.querySelector("form,input,textarea,select,[contenteditable],[data-private]," + EXTENSION)) return null;
  const label = controlName(element);
  const aria = element.getAttribute("aria-label")?.trim();
  const description = [label, aria, element.title, element.getAttribute("name"), element.id].join(" ").replace(/_/g, " ");
  if (!label || BLOCKED.test(description)) return null;
  if (element instanceof HTMLAnchorElement) {
    const raw = element.getAttribute("href")?.trim();
    if (!raw || raw.startsWith("#") || element.hasAttribute("download") || !isBrowsable(element.href) || WRITE.test(description)) return null;
    return { element, label, action: "navigate", href: element.href };
  }
  if (element.parentElement instanceof HTMLDetailsElement && element.tagName === "SUMMARY") {
    return element.parentElement.open ? null : { element, label, action: "expand" };
  }
  if (element.matches("[type=reset],[popovertarget],[commandfor],[formaction],[formmethod],[formtarget],[formenctype]")) return null;
  const field = isField(element);
  if (!field && element.closest("a,label")) return null;
  const form = field || element instanceof HTMLButtonElement ? element.form : element.closest("form");
  const url = form && (forms?.has(form) ? forms.get(form) : formTarget(form));
  if (form) forms?.set(form, url ?? undefined);
  if (form && !url) return null;
  const base = { element, label, ...(form && url ? { form, href: url.href } : {}) };
  if (field) {
    if (sensitiveField(element) || ("readOnly" in element && element.readOnly)) return null;
    if (element instanceof HTMLInputElement) {
      if (isButtonInput(element)) return { ...base, action: "click" };
      if (/^(checkbox|radio)$/.test(element.type)) return { ...base, action: "click", checked: element.checked };
      if (!/^(text|search|url|tel|email|number)$/.test(element.type)) return null;
    }
    if (element instanceof HTMLSelectElement && element.multiple) return null;
    return { ...base, action: "fill" };
  }
  const action = buttonAction(label);
  if (!WRITE.test(description) && !element.matches("[aria-pressed],[aria-checked],[aria-expanded=true]")) {
    if (!form && element.matches("[role=tab][aria-controls],[aria-haspopup=menu][aria-expanded=false]")) {
      return { ...base, action: "expand" };
    }
    const readable = form && url ? action === "more" && pagination(element, form, url) : !element.matches("[type=submit],[form]");
    if (readable && action && (!aria || buttonAction(aria) === action)) {
      return { ...base, action };
    }
  }
  return { ...base, action: "click" };
}

interface Search {
  input: HTMLInputElement;
  url?: URL;
}

export function findSearch(): Search | null {
  for (const input of document.querySelectorAll("input")) {
    if (input.type !== "search" && !(input.type === "text" &&
        (input.closest("[role=searchbox],[role=search],search") || /搜索|站内搜|search/i.test(input.placeholder + input.getAttribute("aria-label"))))) continue;
    if (input.readOnly || sensitiveField(input) || input.closest(PRIVATE + ",:disabled,[aria-disabled=true]") || !displayed(input) || !hit(input)) continue;
    const form = input.form;
    if (!form) return { input };
    if (!/^(q|s|query|search|keyword|keywords|wd|kw|text)$/i.test(input.name) ||
        !/^(get)?$/i.test(form.getAttribute("method") || "")) continue;
    const action = form.getAttribute("action") || location.href;
    if (!URL.canParse(action, document.baseURI)) continue;
    const url = new URL(action, document.baseURI);
    if (url.origin !== location.origin || !isBrowsable(url.href)) continue;
    url.search = "";
    url.hash = "";
    return { input, url };
  }
  return null;
}

function inView(box: DOMRect) {
  return box.width > 0 && box.height > 0 && box.right > 0 && box.left < innerWidth && box.bottom > 0 && box.top < innerHeight;
}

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

function pageNodes(seeking: boolean) {
  return document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (node.parentElement instanceof HTMLDetailsElement && !node.parentElement.open &&
          !(node instanceof Element && node.tagName === "SUMMARY")) return NodeFilter.FILTER_REJECT;
      if (!(node instanceof Element)) return node.parentElement?.closest("form") ? NodeFilter.FILTER_SKIP : NodeFilter.FILTER_ACCEPT;
      if (node.matches(OMIT) || !visible(node)) return NodeFilter.FILTER_REJECT;
      if (!seeking) {
        const box = node.getBoundingClientRect();
        if (box.width && box.height && !inView(box)) return NodeFilter.FILTER_REJECT;
      }
      if (node instanceof HTMLElement && node.matches(CONTROLS)) return NodeFilter.FILTER_ACCEPT;
      return NodeFilter.FILTER_SKIP;
    }
  });
}

function locate(find: string) {
  const needle = find.toLowerCase();
  const walker = pageNodes(true);
  let match: Element | Range | undefined;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node instanceof HTMLElement) {
      const label = controlName(node).toLowerCase();
      if (!label.includes(needle) || !identify(node)) continue;
      if (label === needle && !(node instanceof HTMLAnchorElement)) return node;
      if (label === needle) match = node;
      match ??= node;
    } else if (node instanceof Text && !match && !node.parentElement?.closest(CONTROLS)) {
      const start = node.data.toLowerCase().indexOf(needle);
      if (start < 0 || start >= node.length) continue;
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, Math.min(node.length, start + needle.length));
      if (range.getClientRects().length) match = range;
    }
  }
  return match;
}

export function findOnPage(find: string) {
  const match = locate(find);
  if (!match) throw new PageError("页面未找到可见的匹配项，请缩短搜索文字或读取当前视口。");
  if (match instanceof Element) match.scrollIntoView({ block: "center", behavior: "instant" });
  else window.scrollBy({ top: match.getBoundingClientRect().top - innerHeight / 2, behavior: "instant" });
}

function describe(target: Target) {
  const { element, label, action } = target;
  if (element instanceof HTMLSelectElement) {
    const options = Array.from(element.options).filter(option => !option.matches(":disabled,[hidden]"));
    return label + "（可选 " + options.slice(0, 10).map(o => withoutUrls(o.label)).join("、") + (options.length > 10 ? "…" : "") + "）";
  }
  const state = target.checked === undefined ? "" : target.checked ? " 已选" : " 未选";
  return label + state + (action === "click" ? "（需确认）" : "");
}

function* viewportNodes(walker: TreeWalker) {
  const secondary: Node[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.parentElement?.closest("nav,aside,footer,[role=navigation],[role=banner],[role=contentinfo]")) {
      secondary.push(node);
    } else yield node;
  }
  yield* secondary;
}

export function snapshot(register: (target: Target) => string, find?: string) {
  const needle = find?.toLowerCase();
  let output = !needle && findSearch() ? "[search]\n" : "";
  const range = document.createRange();
  const forms = new Map<HTMLFormElement, URL | undefined>();
  let truncated = false;
  for (const node of viewportNodes(pageNodes(false))) {
    if (node instanceof HTMLElement) {
      const target = identify(node, forms);
      if (!target || !hit(node) || (needle && !target.label.toLowerCase().includes(needle))) continue;
      if (output.length + 160 > LIMIT) {
        truncated = true;
        continue;
      }
      output += "[" + register(target) + "] " + target.action + " " + describe(target).replace(/\s+/g, " ").slice(0, 120) + "\n";
      continue;
    }
    if (!(node instanceof Text) || !node.data.trim() || node.parentElement?.closest(CONTROLS)) continue;
    range.selectNodeContents(node);
    const rect = range.getBoundingClientRect();
    if (!inView(rect)) continue;
    const start = rect.top < 0 ? offsetAt(range, node, 0) : 0;
    const end = rect.bottom > innerHeight ? offsetAt(range, node, innerHeight) : node.length;
    let text = withoutUrls(node.data.slice(start, end)).replace(/\s+/g, " ");
    if (needle) {
      const at = text.toLowerCase().indexOf(needle);
      if (at < 0) continue;
      text = text.slice(Math.max(0, at - 80), at + needle.length + 80);
    }
    if (!text) continue;
    const room = LIMIT - output.length - 1;
    if (text.length > room) truncated = true;
    if (room > 0) output += text.slice(0, room) + "\n";
    if (output.length >= LIMIT) break;
  }
  const above = scrollY > 0 ? "scroll_up" : "";
  const below = scrollY + innerHeight + 1 < document.documentElement.scrollHeight ? "scroll_down" : "";
  return [output.trim() || (find ? "匹配项不可操作或已被遮挡。" : ""), truncated ? "内容已截断，可用 find 定位。" : "", above, below].filter(Boolean).join("\n");
}
