import { describe, expect, it } from "vitest";
import {
  extractReadableHtml,
  fetchExternalWebPage,
  fetchPublicVideoSubtitles,
  isBlockedHostname,
  isBlockedIpAddress,
  validateAndResolvePublicUrl
} from "../../skills/biliscript/scripts/biliscript.mjs";

const PUBLIC_DNS = async () => [{ address: "93.184.216.34", family: 4 }];

function createStubRawRequest(
  routes: Record<
    string,
    {
      status: number;
      headers?: Record<string, string>;
      body?: string;
      redirectLocation?: string;
      delayMs?: number;
    }
  >
) {
  return async (
    resolved: { parsed: URL; hostname: string; address: string; family: number },
    options: Record<string, unknown>
  ) => {
    const url = resolved.parsed.toString();
    const matched = routes[url];
    if (!matched) {
      return { status: 404, headers: { "content-type": "text/plain" }, body: "not found" };
    }
    const signal = options.signal as AbortSignal | undefined;
    if (matched.delayMs) {
      await new Promise<void>((resolve, reject) => {
        const onAbort = () => {
          clearTimeout(timer);
          reject(new Error("请求已取消"));
        };
        const timer = setTimeout(() => {
          signal?.removeEventListener("abort", onAbort);
          resolve();
        }, matched.delayMs);
        signal?.addEventListener("abort", onAbort, { once: true });
      });
    }
    return {
      status: matched.status,
      headers: matched.headers ?? { "content-type": "text/html; charset=utf-8" },
      body: matched.body ?? "",
      ...(matched.redirectLocation ? { redirectLocation: matched.redirectLocation } : {})
    };
  };
}

describe("宿主机 SSRF 校验与外部网页受控代抓", () => {
  it("准确拦截环回、私网、云元数据、IPv4 映射 IPv6 与数字变形 IP", () => {
    const blockedIps = [
      "0.0.0.0",
      "127.0.0.1",
      "127.255.255.254",
      "10.0.0.1",
      "100.64.0.1",
      "100.100.100.200",
      "169.254.169.254",
      "172.16.0.1",
      "172.31.255.254",
      "192.168.1.1",
      "224.0.0.1",
      "::",
      "::1",
      "::ffff:127.0.0.1",
      "::ffff:7f00:1",
      "::ffff:a9fe:a9fe",
      "fc00::1",
      "fd12:3456::1",
      "fe80::1",
      "64:ff9b::7f00:1",
      "2002:7f00:0001::1"
    ];
    expect(blockedIps.every((ip) => isBlockedIpAddress(ip))).toBe(true);
    expect(isBlockedIpAddress("93.184.216.34")).toBe(false);
    expect(isBlockedIpAddress("2606:2800:220:1:248:1893:25c8:1946")).toBe(false);
    expect(isBlockedHostname("localhost")).toBe(true);
    expect(isBlockedHostname("api.localhost")).toBe(true);
    expect(isBlockedHostname("metadata.google.internal")).toBe(true);
    expect(isBlockedHostname("example.com")).toBe(false);
  });

  it("拒绝非 http/https 协议、内嵌凭据、环回变形 URL 与解析至私网 IP 的域名", async () => {
    await expect(validateAndResolvePublicUrl("file:///etc/passwd", { dnsLookup: PUBLIC_DNS })).rejects.toThrow("仅允许抓取公网");
    await expect(validateAndResolvePublicUrl("ftp://example.com/a", { dnsLookup: PUBLIC_DNS })).rejects.toThrow("仅允许抓取公网");
    await expect(validateAndResolvePublicUrl("https://user:pass@example.com/", { dnsLookup: PUBLIC_DNS })).rejects.toThrow("内嵌凭据");
    await expect(validateAndResolvePublicUrl("http://2130706433/", { dnsLookup: PUBLIC_DNS })).rejects.toThrow("安全策略拦截");
    await expect(validateAndResolvePublicUrl("http://0x7f000001/", { dnsLookup: PUBLIC_DNS })).rejects.toThrow("安全策略拦截");
    await expect(validateAndResolvePublicUrl("http://[::ffff:169.254.169.254]/", { dnsLookup: PUBLIC_DNS })).rejects.toThrow("安全策略拦截");
    await expect(
      validateAndResolvePublicUrl("https://rebind.example.com/", {
        dnsLookup: async () => [
          { address: "93.184.216.34", family: 4 },
          { address: "10.0.0.8", family: 4 }
        ]
      })
    ).rejects.toThrow("安全策略拦截");
  });

  it("重定向跳转到内网或云元数据地址时立即拦截", async () => {
    const rawRequest = createStubRawRequest({
      "https://example.com/start": {
        status: 302,
        redirectLocation: "http://169.254.169.254/latest/meta-data/"
      }
    });
    await expect(
      fetchExternalWebPage({ url: "https://example.com/start" }, { dnsLookup: PUBLIC_DNS, rawRequest })
    ).rejects.toThrow("安全策略拦截");
  });

  it("提取 HTML 正文并去除脚本样式与外围导航，支持上限截断与偏移续读", async () => {
    const bodyParagraph = "这是一段公开技术文章正文内容，用于验证主内容提取与偏移截断功能。".repeat(8);
    const html = `<!doctype html><html><head><title>测试 &amp; 文档</title><style>.x{color:red}</style></head><body><nav>顶部导航栏</nav><article><h1>主标题</h1><p>${bodyParagraph}</p><script>alert(1)</script></article><footer>页脚版权</footer></body></html>`;
    const extracted = extractReadableHtml(html);
    expect(extracted.title).toBe("测试 & 文档");
    expect(extracted.text).toContain("主标题");
    expect(extracted.text).not.toContain("alert(1)");
    expect(extracted.text).not.toContain("顶部导航栏");

    const rawRequest = createStubRawRequest({
      "https://example.com/article": {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
        body: html
      }
    });
    const firstPage = await fetchExternalWebPage(
      { url: "https://example.com/article", maxChars: 60 },
      { dnsLookup: PUBLIC_DNS, rawRequest }
    );
    expect(firstPage).toMatchObject({
      url: "https://example.com/article",
      status: 200,
      title: "测试 & 文档",
      offset: 0,
      returnedChars: 60,
      truncated: true,
      nextOffset: 60
    });

    const secondPage = await fetchExternalWebPage(
      { url: "https://example.com/article", maxChars: 1000, offset: 60 },
      { dnsLookup: PUBLIC_DNS, rawRequest }
    );
    expect(secondPage.offset).toBe(60);
    expect(secondPage.truncated).toBe(false);
    expect(secondPage.nextOffset).toBeNull();
    expect(`${String(firstPage.text)}${String(secondPage.text)}`).toBe(extracted.text);
  });

  it("支持通过 AbortSignal 中断进行中的网页抓取", async () => {
    const controller = new AbortController();
    const rawRequest = createStubRawRequest({
      "https://example.com/slow": {
        status: 200,
        body: "<html><body>slow</body></html>",
        delayMs: 5000
      }
    });
    const pending = fetchExternalWebPage(
      { url: "https://example.com/slow" },
      { signal: controller.signal, dnsLookup: PUBLIC_DNS, rawRequest }
    );
    controller.abort(new Error("用户手动中止"));
    await expect(pending).rejects.toThrow("用户手动中止");
  });
});

describe("宿主机公开视频字幕受控代抓", () => {
  it("解析 YouTube 公开视频元数据、简介章节与 json3 手动字幕轨", async () => {
    const playerResponse = {
      videoDetails: {
        videoId: "dQw4w9WgXcQ",
        title: "Demo Tech Talk",
        author: "Channel A",
        lengthSeconds: "180",
        shortDescription: "00:00 Intro\n01:30 Architecture\nDetails here"
      },
      microformat: {
        playerMicroformatRenderer: { publishDate: "2026-01-15" }
      },
      captions: {
        playerCaptionsTracklistRenderer: {
          captionTracks: [
            {
              baseUrl: "https://www.youtube.com/api/timedtext?v=dQw4w9WgXcQ&lang=en&kind=asr",
              vssId: "a.en",
              languageCode: "en",
              kind: "asr",
              name: { simpleText: "English (auto)" }
            },
            {
              baseUrl: "https://www.youtube.com/api/timedtext?v=dQw4w9WgXcQ&lang=zh-Hans",
              vssId: ".zh-Hans",
              languageCode: "zh-Hans",
              name: { simpleText: "中文（简体）" }
            }
          ]
        }
      }
    };
    const json3 = JSON.stringify({
      events: [
        { tStartMs: 1000, dDurationMs: 2500, segs: [{ utf8: "大家好，" }, { utf8: "欢迎观看" }] },
        { tStartMs: 4000, dDurationMs: 3000, segs: [{ utf8: "今天聊架构" }] }
      ]
    });
    const rawRequest = createStubRawRequest({
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ&hl=en": {
        status: 200,
        body: `<html><script>var ytInitialPlayerResponse = ${JSON.stringify(playerResponse)};</script></html>`
      },
      "https://www.youtube.com/api/timedtext?v=dQw4w9WgXcQ&lang=zh-Hans&fmt=json3": {
        status: 200,
        headers: { "content-type": "application/json" },
        body: json3
      }
    });

    const result = await fetchPublicVideoSubtitles(
      { url: "https://youtu.be/dQw4w9WgXcQ" },
      { dnsLookup: PUBLIC_DNS, rawRequest }
    );
    expect(result).toMatchObject({
      site: "youtube",
      video: {
        site: "youtube",
        bvid: "dQw4w9WgXcQ",
        cid: "yt:dQw4w9WgXcQ",
        title: "Demo Tech Talk",
        author: "Channel A",
        uploadDate: "2026-01-15",
        duration: 180
      },
      chapters: [
        { title: "Intro", from: 0, to: 90, source: "description" },
        { title: "Architecture", from: 90, to: 180, source: "description" }
      ],
      subtitle: {
        source: "youtube-cc",
        language: "zh-Hans",
        items: [
          { from: 1, to: 3.5, content: "大家好，欢迎观看" },
          { from: 4, to: 7, content: "今天聊架构" }
        ]
      }
    });
    expect((result.availableTracks as unknown[]).length).toBe(2);
  });

  it("解析 B 站公开分 P 视频元数据与公开字幕", async () => {
    const rawRequest = createStubRawRequest({
      "https://api.bilibili.com/x/web-interface/view?bvid=BV1xx411c7mD": {
        status: 200,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          code: 0,
          data: {
            bvid: "BV1xx411c7mD",
            aid: 12345,
            cid: 1001,
            title: "B 站公开测试视频",
            desc: "视频简介",
            duration: 240,
            pubdate: 1700000000,
            owner: { name: "UP主" },
            pages: [
              { cid: 1001, page: 1, part: "第一讲", duration: 120 },
              { cid: 1002, page: 2, part: "第二讲", duration: 120 }
            ]
          }
        })
      },
      "https://api.bilibili.com/x/player/v2?bvid=BV1xx411c7mD&cid=1002": {
        status: 200,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          code: 0,
          data: {
            subtitle: {
              subtitles: [
                {
                  id_str: "sub-2",
                  lan: "zh-CN",
                  lan_doc: "中文（中国）",
                  subtitle_url: "//aisubtitle.hdslb.com/bfs/subtitle/test.json"
                }
              ]
            }
          }
        })
      },
      "https://aisubtitle.hdslb.com/bfs/subtitle/test.json": {
        status: 200,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          body: [
            { from: 0.5, to: 2.5, content: "第二讲开场" }
          ]
        })
      }
    });

    const result = await fetchPublicVideoSubtitles(
      { url: "https://www.bilibili.com/video/BV1xx411c7mD?p=2" },
      { dnsLookup: PUBLIC_DNS, rawRequest }
    );
    expect(result).toMatchObject({
      site: "bilibili",
      video: {
        site: "bilibili",
        bvid: "BV1xx411c7mD",
        cid: "1002",
        title: "B 站公开测试视频",
        page: 2,
        pageCount: 2
      },
      subtitle: {
        source: "bilibili-cc",
        trackId: "sub-2",
        language: "zh-CN",
        items: [{ from: 0.5, to: 2.5, content: "第二讲开场" }]
      }
    });
  });
});
