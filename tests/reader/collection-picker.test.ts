import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { queryBiliCollections } from "@biliscript/core/bilibili/collections-api";
import { pickCollectionVideos } from "../../packages/reader/src/views/collection-picker.js";

const original = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, "showModal");
beforeAll(() => {
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
    configurable: true,
    value(this: HTMLDialogElement) { this.open = true; }
  });
});
afterAll(() => {
  if (original) Object.defineProperty(HTMLDialogElement.prototype, "showModal", original);
  else Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
});
afterEach(() => document.body.replaceChildren());

const videos = [
  { bvid: "BV1first0001", title: "第一讲", duration: 100 },
  { bvid: "BV1hidden001", title: "已失效视频", duration: 200 },
  { bvid: "BV1second001", title: "第二讲", duration: 300 },
  { bvid: "BV1third0001", title: "第三讲", duration: 400 }
];

function fixture(secondPage?: Promise<unknown>) {
  const controller = new AbortController();
  const state: { mid: number; failSecondPage: boolean; pending?: Promise<unknown> } = { mid: 11, failSecondPage: false };
  async function transport(raw: string) {
    const { pathname, searchParams } = new URL(raw);
    const ok = (data: object) => ({ code: 0, data });
    if (pathname.endsWith("/nav")) return ok({ isLogin: true, mid: state.mid });
    if (pathname.endsWith("/created/list-all")) return ok({ list: [{ id: 1, title: "课程" }] });
    if (pathname.endsWith("/collected/list")) return ok({ list: [{ id: 2, type: 21, title: "合集" }] });
    if (pathname.endsWith("/toview/web")) return ok({ list: [videos[3]] });
    if (pathname.endsWith("/resource/list")) {
      if (searchParams.get("pn") === "1") return ok({ medias: videos.slice(0, 3), has_more: true });
      if (state.failSecondPage) throw new Error("翻页请求失败");
      if (secondPage) return secondPage;
      return ok({ medias: videos.slice(2), has_more: false });
    }
    throw new Error("意外请求：" + pathname);
  }
  const result = pickCollectionVideos({
    root: document.body,
    source: "folders",
    signal: controller.signal,
    query: args => {
      const page = queryBiliCollections(transport, args);
      if (args.page === 2) state.pending = page;
      return page;
    }
  });
  return { state, result, controller };
}

function control<T extends HTMLElement = HTMLButtonElement>(name: string) {
  const el = document.querySelector<T>("[data-collection-" + name + "]");
  if (!el) throw new Error("未找到 " + name);
  return el;
}

const row = (id: string) => control<HTMLInputElement>('video="' + id + '"');

it("跨页保留选择，Shift 跳过失效项，反选仅影响当前页并按 BV 去重", async () => {
  const { result } = fixture();
  await vi.waitFor(() => expect(row("BV1hidden001").disabled).toBe(true));
  row("BV1first0001").click();
  row("BV1second001").dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true }));
  expect(control("count").textContent).toContain("已选 2 个");
  control("next").click();
  await vi.waitFor(() => expect(row("BV1third0001").checked).toBe(false));
  expect(row("BV1second001").checked).toBe(true);
  control("invert").click();
  control("continue").click();
  expect(await result).toEqual(["BV1first0001", "BV1third0001"]);
  expect(document.querySelector("dialog")).toBeNull();
});

it("全部匹配读到中途失败保留原选项，重试成功后排除失效和重复视频", async () => {
  const { result, state } = fixture();
  state.failSecondPage = true;
  await vi.waitFor(() => row("BV1first0001"));
  row("BV1first0001").click();
  control("match").click();
  await vi.waitFor(() => expect(control("status").textContent).toContain("翻页请求失败"));
  expect(control("count").textContent).toContain("已选 1 个");
  state.failSecondPage = false;
  control("retry").click();
  await vi.waitFor(() => expect(control("status").textContent).toContain("跳过 1 个失效条目"));
  control("continue").click();
  expect(await result).toEqual(["BV1first0001", "BV1second001", "BV1third0001"]);
});

it("换账号后不能使用旧账号的勾选，宿主退出会清除弹窗", async () => {
  const { result, state, controller } = fixture();
  await vi.waitFor(() => row("BV1first0001"));
  control("all").click();
  state.mid = 22;
  control("next").click();
  await vi.waitFor(() => expect(control("status").textContent).toContain("账号已变更"));
  expect(control("continue").disabled).toBe(true);
  controller.abort();
  expect(await result).toBeNull();
  expect(document.querySelector("dialog")).toBeNull();
});

it("从收藏夹切换到稍后再看时清除选择并丢弃迟到的旧页", async () => {
  let release!: (value: unknown) => void;
  const oldPage = new Promise(resolve => { release = resolve; });
  const { result, state } = fixture(oldPage);
  await vi.waitFor(() => row("BV1first0001"));
  control("all").click();
  control("next").click();
  await vi.waitFor(() => expect(state.pending).toBeDefined());
  const source = control<HTMLSelectElement>("source");
  source.value = "watchlater";
  source.dispatchEvent(new Event("change"));
  await vi.waitFor(() => row("BV1third0001"));
  expect(control("continue").disabled).toBe(true);
  release({ code: 0, data: { medias: videos.slice(0, 2), has_more: false } });
  await state.pending;
  await vi.waitFor(() => expect(control("order").hidden).toBe(true));
  row("BV1third0001").click();
  control("continue").click();
  expect(await result).toEqual(["BV1third0001"]);
});
