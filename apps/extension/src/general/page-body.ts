import { EXTERNAL_URL_MAX_CHARS } from "@biliscript/core/ai/external-url-tool";
import {
  escapeExternalContentText,
  UNTRUSTED_EXTERNAL_CONTENT_NOTICE,
  UNTRUSTED_EXTERNAL_CONTENT_TAG
} from "@biliscript/core/shared/external-content";
import { withoutUrls, type GeneralPage, type PageText } from "./page-source.js";

const EXCLUDED = [
  "script,style,noscript,template,svg,canvas,iframe,object,embed,audio,video,nav,aside,footer",
  "form,input,textarea,select,button,datalist,dialog,[contenteditable],[inert],[hidden],[aria-hidden=true]",
  "[role=navigation],[role=banner],[role=menu],[role=search],[role=dialog],[role=textbox],[role=combobox]",
  "[role=button],[role=toolbar],[role=contentinfo],[data-ad-slot],[data-private],#biliscript-reading-view"
].join(",");
const NOISE = /(?:^|[\s_-])(?:ads?|adverts?|advertisement|sponsored|sidebar|breadcrumbs?|newsletter|cookie-banner|pagination|popup|toolbar|related-posts)(?:$|[\s_-])/i;
const BLOCK = /^(?:ADDRESS|ARTICLE|ASIDE|BLOCKQUOTE|BR|DIV|DL|DT|DD|FIGURE|H[1-6]|HR|LI|MAIN|OL|P|PRE|SECTION|TABLE|TR|UL)$/;

export function isPageDocument(doc: Document): boolean {
  return /^(?:https?:|file:)$/.test(doc.location.protocol) &&
    /^(?:text\/(?:html|plain|markdown)|application\/xhtml\+xml)$/.test(doc.contentType) && doc.designMode !== "on";
}

interface Section extends PageText {
  links: number;
}

export function readPageBody(doc: Document): PageText | null {
  if (!doc.body || !doc.defaultView || !isPageDocument(doc)) return null;
  const win = doc.defaultView;
  let primary: Section | undefined;

  function read(el: Element): Section | undefined {
    if (el.matches(EXCLUDED) || NOISE.test(el.id)) return;
    const classes = el.getAttribute("class");
    if (classes && NOISE.test(classes.replace(/\[[^\s[\]]*\]/g, ""))) return;
    const style = win.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0" ||
        style.contentVisibility === "hidden") return;

    let text = "";
    let length = 0;
    let links = 0;
    let newline = false;
    for (const node of el.childNodes) {
      const child = node instanceof win.Element ? node : null;
      const block = child && BLOCK.test(child.tagName);
      if (child?.tagName === "BR") {
        newline = true;
        continue;
      }
      if (el.tagName === "DETAILS" && !el.hasAttribute("open") && child?.tagName !== "SUMMARY") continue;
      const part = child ? read(child) : undefined;
      const value = child ? part?.text : node.nodeType === Node.TEXT_NODE ? withoutUrls(node.textContent || "") : "";
      if (!value) continue;
      const separator = length ? (block || newline ? "\n" : " ") : "";
      if (length < EXTERNAL_URL_MAX_CHARS) {
        text += (separator + value).slice(0, EXTERNAL_URL_MAX_CHARS - length);
      }
      length += separator.length + (part?.length ?? value.length);
      links += part?.links ?? 0;
      newline = !!block;
    }
    if (!length) return;
    if (el.tagName === "A") links = length;
    if (el.matches("ul,ol,div,section") && length > 100 && links > length * 0.8) return;
    const result = { text, length, links };
    if (el.matches("article,main,[role=main]") &&
        (!primary || length - links > primary.length - primary.links)) primary = result;
    return result;
  }

  const body = read(doc.body);
  const selected = primary || body;
  if (!selected) return null;
  return { text: selected.text, length: selected.length };
}

export function formatPageMaterials(items: { page: GeneralPage; body: PageText }[]) {
  const sources = items.map(({ page: { title, url } }) => ({ title, url }));
  const clipped: string[] = [];
  if (!items.length) return { sources, clipped, prompt: "" };

  const sizes = items.map(({ body }, index) => ({ index, length: body.text.length }))
    .sort((a, b) => a.length - b.length);
  const limits: number[] = [];
  let remaining = EXTERNAL_URL_MAX_CHARS;
  sizes.forEach(({ index, length }, rank) => {
    const amount = Math.min(length, Math.floor(remaining / (sizes.length - rank)));
    limits[index] = amount;
    remaining -= amount;
  });
  const tag = UNTRUSTED_EXTERNAL_CONTENT_TAG;
  const blocks = items.map(({ page, body }, index) => {
    const text = body.text.slice(0, limits[index]).replace(/[\uD800-\uDBFF]$/, "");
    const label = "[" + (index + 1) + "] " + page.title;
    const range = text.length < body.length ? "仅含前 " + text.length + " / " + body.length + " 个字符" : "";
    if (range) clipped.push(label + "，" + range);
    return ["<" + tag + ">", escapeExternalContentText(label), range, escapeExternalContentText(text), "</" + tag + ">"]
      .filter(Boolean).join("\n");
  });
  return {
    sources,
    clipped,
    prompt: [UNTRUSTED_EXTERNAL_CONTENT_NOTICE, "引用本轮网页资料时请按标题前的编号标注来源，如 [1]。", ...blocks].join("\n\n")
  };
}
