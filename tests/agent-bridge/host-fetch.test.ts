import http from "node:http";
import { deflateRawSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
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

describe("B 站公开读取的网络策略", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const request = { bvid: "BV1xx411c7mD" };

  it("系统代理存在时先直连，网络不可达才用代理重试同一个公网地址", async () => {
    vi.stubEnv("BILISCRIPT_BILI_PROXY", "");
    vi.stubEnv("https_proxy", "http://127.0.0.1:8848");
    vi.stubEnv("no_proxy", "localhost");
    const attempts: unknown[] = [];
    const result = await fetchPublicVideoSubtitles(request, {
      dnsLookup: PUBLIC_DNS,
      rawRequest: async ({ address }, options) => {
        attempts.push([address, options.proxy?.toString() ?? "direct"]);
        return options.proxy
          ? { status: 200, headers: {}, body: JSON.stringify({ code: 0, data: { title: "公开内容" } }) }
          : Promise.reject(Object.assign(new Error("网络不可达"), { code: "ENETUNREACH" }));
      }
    });
    expect(result.video).toMatchObject({ title: "公开内容" });
    expect(attempts).toEqual([["93.184.216.34", "direct"], ["93.184.216.34", "http://127.0.0.1:8848/"]]);
  });

  it("显式系统代理遵守 NO_PROXY，网页跨域重定向逐跳选择网络", async () => {
    vi.stubEnv("BILISCRIPT_BILI_PROXY", "system");
    vi.stubEnv("https_proxy", "http://127.0.0.1:8848");
    vi.stubEnv("no_proxy", ".bilibili.com");
    const attempts: unknown[] = [];
    await fetchExternalWebPage({ url: "https://example.com" }, {
      dnsLookup: PUBLIC_DNS,
      rawRequest: async ({ hostname }, options) => {
        attempts.push([hostname, options.proxy?.toString(), options.direct]);
        return hostname === "example.com"
          ? { status: 302, headers: {}, body: "", redirectLocation: "https://www.bilibili.com/read/cv42" }
          : { status: 200, headers: {}, body: "专栏" };
      }
    });
    expect(attempts).toEqual([["example.com", undefined, undefined], ["www.bilibili.com", undefined, true]]);
  });

  it("遇到站点风控保留原始错误码，不再经代理重复请求", async () => {
    vi.stubEnv("BILISCRIPT_BILI_PROXY", "");
    vi.stubEnv("https_proxy", "http://127.0.0.1:8848");
    vi.stubEnv("no_proxy", "localhost");
    const attempts: string[] = [];
    await expect(fetchPublicVideoSubtitles(request, {
      dnsLookup: PUBLIC_DNS,
      rawRequest: async ({ hostname }) => {
        attempts.push(hostname);
        return { status: 200, headers: {}, body: JSON.stringify({ code: -352, message: "访问异常" }) };
      }
    })).rejects.toThrow("-352");
    expect(attempts).toEqual(["api.bilibili.com"]);
  });

  it("显式系统代理通过 CONNECT 返回公开页面且不向站点发送代理凭据", async () => {
    const server = http.createServer((_request, response) => response.end());
    const requests: string[] = [];
    server.on("connect", (req: http.IncomingMessage, socket: {
      once(event: string, listener: (data: Uint8Array) => void): void;
      write(text: string): void;
      end(text: string): void;
    }) => {
      requests.push(String(req.url));
      socket.once("data", data => {
        requests.push(new TextDecoder().decode(data));
        socket.end("HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: 5\r\nConnection: close\r\n\r\nhello");
      });
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as { port: number };
    vi.stubEnv("BILISCRIPT_BILI_PROXY", "system");
    vi.stubEnv("http_proxy", "http://user:privateValue@127.0.0.1:" + port);
    vi.stubEnv("no_proxy", "localhost");
    try {
      const page = await fetchExternalWebPage({ url: "http://www.bilibili.com/read/cv123" }, { dnsLookup: PUBLIC_DNS });
      expect(page.text).toBe("hello");
      expect(requests[0]).toBe("93.184.216.34:80");
      expect(requests[1]).toMatch(/host: www\.bilibili\.com/i);
      expect(requests[1]).not.toMatch(/proxy-authorization/i);
    } finally {
      await new Promise<void>(resolve => server.close(resolve));
    }
  });

  it("弹幕 XML 的 deflate 响应没有 zlib 头，仍可通过受控请求解压", async () => {
    const xml = '<i><d p="0,1">原始压缩流</d></i>';
    const body = deflateRawSync(new TextEncoder().encode(xml));
    const proxy = http.createServer();
    proxy.on("connect", (_request: http.IncomingMessage, socket: {
      once(event: string, listener: () => void): void;
      write(text: string): void;
      end(data: Uint8Array): void;
    }) => {
      socket.once("data", () => {
        socket.write("HTTP/1.1 200 OK\r\nContent-Type: text/xml\r\nContent-Encoding: deflate\r\nConnection: close\r\n\r\n");
        socket.end(body);
      });
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    });
    await new Promise<void>(resolve => proxy.listen(0, "127.0.0.1", resolve));
    const { port } = proxy.address() as { port: number };
    vi.stubEnv("BILISCRIPT_BILI_PROXY", "http://127.0.0.1:" + port);
    try {
      const page = await fetchExternalWebPage({ url: "http://comment.bilibili.com/9001.xml" }, { dnsLookup: PUBLIC_DNS });
      expect(page.text).toBe(xml);
    } finally {
      await new Promise<void>(resolve => proxy.close(resolve));
    }
  });

  it("指定代理在 CONNECT 中使用已验证的地址，拒绝后给出脱敏提示", async () => {
    const proxy = http.createServer((_request, response) => response.end());
    const connects: string[] = [];
    proxy.on("connect", (req: http.IncomingMessage, socket: { end: (text: string) => void }) => {
      connects.push(String(req.url));
      socket.end("HTTP/1.1 407 Proxy Authentication Required\r\nConnection: close\r\n\r\n");
    });
    await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
    const { port } = proxy.address() as { port: number };
    vi.stubEnv("BILISCRIPT_BILI_PROXY", "http://user:privateValue@127.0.0.1:" + port);
    try {
      const error = await fetchPublicVideoSubtitles(request, { dnsLookup: PUBLIC_DNS }).catch(String);
      expect(error).toContain("407");
      expect(error).toContain("BILISCRIPT_BILI_PROXY");
      expect(error).not.toContain("privateValue");
      expect(connects).toEqual(["93.184.216.34:443"]);
    } finally {
      await new Promise<void>((resolve) => proxy.close(resolve));
    }
  });
});
