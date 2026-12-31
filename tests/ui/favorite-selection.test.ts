import { describe, expect, it } from "vitest";
import { createFavoriteSelection } from "../../apps/extension/src/bilibili/favorite-selection.js";

const first = "BV17x411w7KC";
const second = "BV1oi4y1x7j3";

function card(id: string, selected: boolean) {
  const item = document.createElement("div");
  item.className = "items__item";
  const anchor = document.createElement("a");
  anchor.href = "https://www.bilibili.com/video/" + id;
  const box = document.createElement("div");
  box.className = "bili-card-checkbox bili-card-checkbox--visible";
  box.classList.toggle("bili-card-checkbox--checked", selected);
  item.append(anchor, box);
  return item;
}

function nativePage() {
  const read = createFavoriteSelection();
  const root = document.createElement("div");
  const count = document.createElement("span");
  return (total: number, ...items: Element[]) => {
    root.replaceChildren(...items);
    count.textContent = "已选择" + total + "个视频";
    return read(root, count);
  };
}

describe("B 站收藏夹原生批量选择", () => {
  it("只按视频身份取消选择，列表插入新视频后仍保留其他页", () => {
    const read = nativePage();
    expect(read(1, card(first, true))).toEqual([first]);
    expect(read(2, card(second, true))).toEqual([first, second]);
    expect(read(2, card("BV1test00000", false), card(first, true))).toEqual([first, second]);
    expect(read(1, card("BV1test00000", false), card(first, false))).toEqual([second]);
  });

  it("中途接入时不提交部分结果，回看选择所在页后可恢复", () => {
    const read = nativePage();
    expect(read(2, card(second, true))).toBeNull();
    expect(read(2, card(first, true))).toEqual([second, first]);
    expect(read(0, card(first, false))).toEqual([]);
    expect(read(1, card(first, false))).toBeNull();
  });

  it("跨页全选即使总数未变也按当前页覆盖", () => {
    const read = nativePage();
    expect(read(1, card(first, true))).toEqual([first]);
    expect(read(1, card(second, true))).toEqual([second]);
    expect(read(1, card(first, false))).toEqual([second]);
  });

  it("拒绝缺少有效 BV 的已选项，不用旧页同数量的记录代替", () => {
    const read = nativePage();
    expect(read(1, card(first, true))).toEqual([first]);
    expect(read(1, card("BVbad", true))).toBeNull();
  });
});
