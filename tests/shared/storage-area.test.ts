import { describe, expect, it } from "vitest";
import { isStorageArea, type StorageArea } from "../../apps/extension/src/shared/storage-area.js";

describe("shared/storage-area StorageArea 守卫与类型兼容", () => {
  it("接受具备 get/set 与可选 remove 的存储对象", () => {
    const minimal: StorageArea = {
      get: async () => ({}),
      set: async () => {}
    };
    const withRemove: StorageArea = {
      get: async () => ({}),
      set: async () => {},
      remove: async () => {}
    };
    expect(isStorageArea(minimal)).toBe(true);
    expect(isStorageArea(withRemove)).toBe(true);
    expect(isStorageArea({ get: async () => ({}), set: async () => {}, remove: undefined })).toBe(true);
  });

  it("拒绝缺少方法或 remove 非函数的非法对象与原始值", () => {
    expect(isStorageArea(null)).toBe(false);
    expect(isStorageArea(undefined)).toBe(false);
    expect(isStorageArea("storage")).toBe(false);
    expect(isStorageArea({})).toBe(false);
    expect(isStorageArea({ get: async () => ({}) })).toBe(false);
    expect(isStorageArea({ set: async () => {} })).toBe(false);
    expect(isStorageArea({ get: "bad", set: async () => {} })).toBe(false);
    expect(isStorageArea({ get: async () => ({}), set: async () => {}, remove: "bad" })).toBe(false);
  });
});
