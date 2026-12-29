import { isRecord } from "../shared/record.js";
import { decodeWebHtmlEntities } from "../shared/string-utils.js";

type Fields = Record<string, unknown>;

export function articleFields(value: unknown): Fields {
  return isRecord(value) ? value : {};
}

export function articleString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function records(value: unknown): Fields[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

export function checkArticleAccess(...parts: Fields[]): void {
  for (const part of parts) {
    if (part.module_type === "MODULE_TYPE_BLOCKED" || part.module_blocked || part.type === "MAJOR_TYPE_BLOCKED"
      || part.module_type === "MODULE_TYPE_PAYWALL" || part.module_paywall || part.blocked
      || part.type === "MAJOR_TYPE_UPOWER_COMMON" || part.upower_common
      || [part.is_only_fans, part.is_preview, part.is_pay, part.need_pay, part.is_paid_only, part.is_drm,
        part.private_pub].some(flag => flag === true || flag === 1 || flag === "1")) {
      throw new Error("这篇图文受限或仅提供预览，请在 B 站核对访问权限。");
    }
  }
}

function addImage(images: Set<string>, raw: unknown): void {
  const url = articleString(raw).trim().replace(/^(?:https?:)?\/\//i, "https://");
  if (/^https:\/\/[a-z0-9-]+\.(?:hdslb\.com|biliimg\.com)\/[^\s<>"'\\]+$/i.test(url)) images.add(url);
}

function addPictures(images: Set<string>, pictures: unknown): void {
  for (const pic of records(pictures)) addImage(images, pic.url ?? pic.src);
}

function nodeText(nodes: unknown): string {
  return records(nodes).map(node => {
    const rich = articleFields(node.rich);
    return articleString(articleFields(node.word).words) || articleString(rich.text) || articleString(rich.orig_text)
      || articleString(articleFields(node.formula).latex_content) || articleString(node.text);
  }).join("");
}

function readParagraphs(content: Fields, images: Set<string>): string {
  checkArticleAccess(content);
  const lines: string[] = [];
  for (const paragraph of records(content.paragraphs)) {
    const heading = articleFields(paragraph.heading);
    const text = nodeText(articleFields(paragraph.text).nodes) || nodeText(heading.nodes) || articleString(heading.text);
    if (text) lines.push(text);
    const code = articleString(articleFields(paragraph.code).content);
    if (code) lines.push(code);
    const list = articleFields(paragraph.list);
    for (const [index, entry] of records(list.items).entries()) {
      const line = nodeText(entry.nodes);
      if (!line) continue;
      const order = typeof entry.order === "number" ? entry.order : index + 1;
      lines.push((list.style === 1 ? order + ". " : "- ") + line);
    }
    const card = articleFields(articleFields(paragraph.link_card).card);
    const label = articleString(articleFields(card.ugc).title) || articleString(articleFields(card.opus).title);
    if (label) lines.push(label);
    addPictures(images, articleFields(paragraph.pic).pics ?? paragraph.pics);
  }
  return lines.join("\n").trim();
}

export function readOpusBody(item: Fields) {
  const modules = Array.isArray(item.modules) ? records(item.modules) : [articleFields(item.modules)];
  const basic = articleFields(item.basic);
  checkArticleAccess(item, basic, ...modules);
  const images = new Set<string>();
  const sections: string[] = [];
  let title = "";
  let author: Fields = {};
  for (const part of modules) {
    if (isRecord(part.module_author)) author = part.module_author;
    title ||= articleString(articleFields(part.module_title).text);
    const display = articleFields(articleFields(part.module_top).display);
    addPictures(images, articleFields(display.album).pics);
    const section = readParagraphs(articleFields(part.module_content), images);
    if (section) sections.push(section);
    if (isRecord(part.module_dynamic)) {
      const dynamic = part.module_dynamic;
      const major = articleFields(dynamic.major);
      checkArticleAccess(dynamic, major);
      const desc = articleFields(dynamic.desc);
      const text = articleString(desc.text) || nodeText(desc.rich_text_nodes);
      if (text) sections.push(text);
      addPictures(images, articleFields(major.draw).items);
    }
  }
  return {
    title: title || articleString(basic.title),
    author,
    text: sections.join("\n").trim(),
    images: [...images]
  };
}

function attribute(tag: string, name: string): string {
  for (const [, key, double, single, plain] of tag.matchAll(/\s+([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) {
    if (key?.toLowerCase() === name) return decodeWebHtmlEntities(double ?? single ?? plain ?? "");
  }
  return "";
}

function decodeCode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function readHtml(html: string, images: Set<string>): string {
  const text = html
    .replace(/<!--[\s\S]*?(?:-->|$)/g, "")
    .replace(/<(script|style|iframe|template|noscript|svg)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, "")
    .replace(/<(\/?[a-z][\w-]*)\b(?:[^<>"']|"[^"]*"|'[^']*')*>/gi, (tag, rawName: string) => {
      const name = rawName.toLowerCase();
      if (name === "img") {
        if (attribute(tag, "class").includes("latex")) return decodeCode(attribute(tag, "alt"));
        addImage(images, attribute(tag, "data-src") || attribute(tag, "src"));
      }
      if (name === "pre") return "\n" + decodeCode(attribute(tag, "codecontent"));
      return /^(?:br|\/(?:p|h[1-6]|li|div|pre|blockquote|figcaption|tr))$/.test(name) ? "\n" : "";
    });
  return decodeWebHtmlEntities(text).trim();
}

function readDelta(value: string, images: Set<string>): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return "";
  }
  const delta = articleFields(parsed);
  if (Array.isArray(delta.paragraphs)) return readParagraphs(delta, images);
  return records(delta.ops).map(({ insert }) => {
    if (typeof insert === "string") return insert;
    const embed = articleFields(insert);
    addImage(images, articleFields(embed["native-image"]).url ?? embed.image);
    return "";
  }).join("").trim();
}

export function readColumnBody(data: Fields) {
  const opus = articleFields(data.opus);
  checkArticleAccess(data, opus);
  const images = new Set<string>();
  const content = articleString(data.content).trim();
  const paragraphs = readParagraphs(articleFields(opus.content), images);
  const text = paragraphs || (data.type === 3 || content.startsWith("{")
    ? readDelta(content, images)
    : readHtml(content, images));
  return {
    title: articleString(data.title) || articleString(opus.title),
    author: articleFields(data.author),
    text,
    images: [...images]
  };
}
