import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchBiliArticle, parseBiliArticleTarget } from "@biliscript/core/bilibili/article";
import { createAgentBridgeVideoService } from "../../apps/extension/src/agent-bridge/video-service.js";
import { createPublicBiliTransport } from "../../apps/extension/src/agent-bridge/public-transport.js";

const base = "https://api.bilibili.com/x/polymer/web-dynamic/v1/";
const dynamic = parseBiliArticleTarget("https://t.bilibili.com/123456789012345678")!;
const opus = base + "opus/detail?id=" + dynamic.id + "&features=htmlNewStyle";
const detail = base + "detail?id=" + dynamic.id + "&features=onlyfansAssetsV2";
const bvid = "BV1xx411c7mD";
const cdn = "https://aisubtitle.hdslb.com/bfs/subtitle/" + "b".repeat(40) + ".json";

function player(url: string) {
  return { code: 0, data: { subtitle: { subtitles: [{ id_str: "cc", lan: "zh", subtitle_url: url }] } } };
}

function videoHost(payload: unknown) {
  return vi.fn(async (url: string) => {
    switch (new URL(url).pathname) {
      case "/x/web-interface/view":
        return { code: 0, data: { aid: 100, cid: 101, title: "公开课", duration: 30 } };
      case "/x/tag/archive/tags":
        return { code: 0, data: [] };
      case "/x/player/v2":
      case "/x/player/wbi/v2":
        return payload;
      default:
        throw new Error("未预期的宿主请求");
    }
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("已配对 Bridge 的公开读取", () => {
  it.each(["https://api.openai.com/v1/models", "https://api.bilibili.com/x/web-interface/nav", cdn + "/../other"])(
    "拒绝宿主提供的非法字幕地址 %s，不访问浏览器网络或启动转写", async url => {
      const browser = vi.fn(async () => Response.json({ body: [{ from: 0, to: 2, content: "字幕" }] }));
      vi.stubGlobal("fetch", browser);
      const service = createAgentBridgeVideoService({ transport: createPublicBiliTransport(videoHost(player(url))) });
      await expect(service.getSubtitles({ bvid })).rejects.toThrow("字幕地址");
      expect(browser).not.toHaveBeenCalled();
    }
  );

  it("登录后取得的签名字幕仅由浏览器读取且不携带 Cookie", async () => {
    const signed = cdn + "?auth_key=browser";
    const browser = vi.fn()
      .mockResolvedValueOnce(Response.json(player(signed)))
      .mockResolvedValueOnce(Response.json({ body: [{ from: 0, to: 10, content: "已登录字幕" }] }));
    vi.stubGlobal("fetch", browser);
    const host = videoHost({ code: 0, data: { login_mid: 0, need_login_subtitle: true } });
    const service = createAgentBridgeVideoService({ transport: createPublicBiliTransport(host) });
    await expect(service.getSubtitles({ bvid })).resolves.toMatchObject({
      subtitle: { items: [{ content: "已登录字幕" }] }
    });
    expect(browser).toHaveBeenLastCalledWith(signed, expect.objectContaining({ credentials: "omit" }));
    expect(JSON.stringify(host.mock.calls)).not.toContain("auth_key");
  });

  it("动态未收录为 Opus 时继续由宿主读取原动态", async () => {
    const browser = vi.fn(async () => { throw new Error("浏览器网络不可用"); });
    vi.stubGlobal("fetch", browser);
    const host = vi.fn().mockResolvedValueOnce({ code: -404 }).mockResolvedValueOnce({
      code: 0, data: { item: { modules: { module_dynamic: { desc: { text: "动态正文" } } } } }
    });
    await expect(fetchBiliArticle(createPublicBiliTransport(host), dynamic)).resolves.toMatchObject({ text: "动态正文" });
    expect(host.mock.calls.map(([url]) => url)).toEqual([opus, detail]);
    expect(browser).not.toHaveBeenCalled();
  });

  it("原动态网络中断时不改写成权限错误", async () => {
    const host = vi.fn().mockResolvedValueOnce({ code: -404 }).mockRejectedValueOnce(new Error("网络中断"));
    await expect(fetchBiliArticle(createPublicBiliTransport(host), dynamic)).rejects.toThrow("网络中断");
  });

  it("动态请求身份校验失败时保留原错误", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ code: -101, message: "登录凭据无效" }));
    const host = vi.fn().mockResolvedValue({ code: -101 });
    await expect(fetchBiliArticle(createPublicBiliTransport(host), dynamic)).rejects.toThrow("登录凭据无效");
    expect(host).toHaveBeenCalledTimes(1);
  });
});
