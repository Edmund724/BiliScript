import { isField, PageError, type Field, type Target } from "./page-dom.js";
import type { BrowserApproval, BrowserInteraction } from "./protocol.js";

type Resolve = (ref: string, action: Target["action"]) => Target;
type Write = Extract<BrowserInteraction, { action: "fill" }> | { action: "click"; ref: string };

function formState(form: HTMLFormElement | undefined) {
  if (!form) return "";
  return JSON.stringify([form.action, form.method, form.target, form.enctype, ...Array.from(form.elements, item => [
    item.tagName, item.getAttribute("name"), item.getAttribute("type"), item.matches(":disabled"), item.matches(":checked"),
    item instanceof HTMLSelectElement ? Array.from(item.selectedOptions, option => [option.value, option.label]) :
      isField(item) || item instanceof HTMLButtonElement ? item.value : null
  ])]);
}

function preview(form: HTMLFormElement | undefined) {
  if (!form) return "";
  const lines: string[] = [];
  for (const item of form.elements) {
    if (!isField(item) || item.matches(":disabled,input[type=hidden],input[type=submit],input[type=button],input[type=reset]")) continue;
    if (item.matches("[type=radio]:not(:checked),[type=checkbox]:not(:checked)")) continue;
    const name = item.getAttribute("aria-label") || item.name || item.getAttribute("placeholder") || "字段";
    const value = item instanceof HTMLSelectElement ? Array.from(item.selectedOptions, option => option.label).join("、") : item.value;
    if (value) lines.push(name + " → " + JSON.stringify(value));
  }
  return lines.join("\n");
}

function entry(target: Target, value: string) {
  const field = target.element;
  if (!isField(field)) throw new PageError("该控件无法填写，请重新读取页面。");
  if (field instanceof HTMLSelectElement) {
    const matches = Array.from(field.options).filter(option =>
      !option.matches(":disabled,[hidden]") && option.label.trim() === value);
    const option = matches[0];
    if (!option || matches.length !== 1) throw new PageError("未找到唯一可选项，请按快照中的选项名称填写。");
    return { field, value: option.value, original: field.selectedIndex, option };
  }
  if ((field.maxLength >= 0 && value.length > field.maxLength) || (field instanceof HTMLInputElement && /[\r\n]/.test(value))) {
    throw new PageError("填写内容过长或包含单行输入框不支持的换行，请调整内容。");
  }
  return { field, value, original: field.value };
}

function fill(field: Field, value: string, option?: HTMLOptionElement) {
  if (option && field instanceof HTMLSelectElement) field.selectedIndex = option.index;
  else field.value = value;
  field.dispatchEvent(new Event("input", { bubbles: true }));
  field.dispatchEvent(new Event("change", { bubbles: true }));
  if (!field.isConnected || field.value !== value) throw new PageError("网页未保留填写内容，请核对当前表单，避免重复填写。");
}

export function prepareWrite(write: Write, resolve: Resolve) {
  const entries = write.action === "fill" ? write.fields.map(({ ref, value }) => {
    const target = resolve(ref, "fill");
    return { ref, target, ...entry(target, value) };
  }) : [];
  const target = write.action === "click" ? resolve(write.ref, "click") : entries[0]?.target;
  if (!target || entries.some(item => item.target.form !== target.form)) throw new PageError("请每次只填写同一张表单。");
  const state = formState(target.form);
  const verb = target.checked === undefined ? "点击" : target.checked ? "取消选中" : "选中";
  const context = target.element.closest("article,li,tr,[role=row],[role=listitem]")?.querySelector("h1,h2,h3,h4,a[href]")?.textContent?.trim();
  const summary = write.action === "fill" ? "填写 " + entries.length + " 个字段" :
    verb + "「" + target.label + "」" + (context ? " · " + context.slice(0, 120) : "");
  const approval: BrowserApproval = {
    id: crypto.getRandomValues(new Uint32Array(4)).join("-"), summary,
    preview: write.action === "fill" ? entries.map((item, index) =>
      item.target.label + " → " + JSON.stringify(write.fields[index]?.value)).join("\n") : preview(target.form)
  };
  return {
    approval,
    perform() {
      const changed = new PageError("待确认的控件或表单内容已变化，本次操作已取消，请核对页面。");
      if (formState(target.form) !== state) throw changed;
      if (write.action === "click") {
        const current = resolve(write.ref, "click");
        if (current.element !== target.element) throw changed;
        current.element.click();
        return;
      }
      function validate(item: typeof entries[number]) {
        const current = resolve(item.ref, "fill");
        const { field, option, value } = item;
        if (current.element !== field || (field instanceof HTMLSelectElement ? field.selectedIndex : field.value) !== item.original ||
            (option && (option.closest("select") !== field || option.value !== value || option.matches(":disabled,[hidden]")))) throw changed;
      }
      entries.forEach(validate);
      for (const item of entries) {
        validate(item);
        fill(item.field, item.value, item.option);
      }
    }
  };
}
