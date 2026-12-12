import { describe, expect, it, vi } from "vitest";
import {
  createClipSwitchTransaction,
  isIdempotentClipSignatureRewrite,
  type ClipSwitchTransactionDeps
} from "../../apps/extension/src/entry/clip-switch-transaction.js";

const URL = "https://www.bilibili.com/video/BV1fake/";

function createDeps() {
  const calls: string[] = [];
  const deps: ClipSwitchTransactionDeps = {
    readUrl: () => {
      calls.push("readUrl");
      return URL;
    },
    computeSignature: () => {
      calls.push("computeSignature");
      return "sig-new";
    },
    readSignature: () => {
      calls.push("readSignature");
      return "sig-old";
    },
    writeIdentity: (url, signature) => {
      calls.push(`writeIdentity ${url} ${signature}`);
    },
    readRunId: () => {
      calls.push("readRunId");
      return 5;
    },
    writeRunId: (runId) => {
      calls.push(`writeRunId ${runId}`);
    },
    enforceNormalPageStateIfNeeded: (url) => {
      calls.push(`enforceNormalPageStateIfNeeded ${url}`);
    },
    isReaderViewOpen: () => {
      calls.push("isReaderViewOpen");
      return false;
    },
    isReaderMode: (url) => {
      calls.push(`isReaderMode ${url}`);
      return false;
    },
    isSupportedVideoPage: (url) => {
      calls.push(`isSupportedVideoPage ${url}`);
      return true;
    },
    isPlayerAiLoaded: () => {
      calls.push("isPlayerAiLoaded");
      return false;
    },
    ensureUiReady: async () => {
      calls.push("ensureUiReady");
    },
    resetClipState: () => {
      calls.push("resetClipState");
    },
    syncPlayerAiQuickAction: () => {
      calls.push("syncPlayerAiQuickAction");
    },
    enterReaderShellOnUrlNavigation: async () => {
      calls.push("enterReaderShellOnUrlNavigation");
    },
    refreshReaderClip: async () => {
      calls.push("refreshReaderClip");
    },
    exitReaderShell: async () => {
      calls.push("exitReaderShell");
    },
    startSubtitlePrefetch: () => {
      calls.push("startSubtitlePrefetch");
    },
    logWarn: (message) => {
      calls.push(`logWarn ${message}`);
    }
  };
  return { deps, calls };
}

function times(calls: string[], name: string): number {
  return calls.filter((call) => call === name || call.startsWith(`${name} `)).length;
}

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

describe("同步段：签名守卫与 runId 递增", () => {
  it("签名变化 → 同步段写身份、递增 runId，且递增先于任何异步步骤启动", async () => {
    const { deps, calls } = createDeps();
    deps.isReaderViewOpen = () => {
      calls.push("isReaderViewOpen");
      return true;
    };
    const transaction = createClipSwitchTransaction(deps);
    const settled = vi.fn();
    transaction.subscribeSettled(settled);

    transaction.handleUrlChange();

    expect(calls).toContain(`writeIdentity ${URL} sig-new`);
    expect(calls).toContain("writeRunId 6");
    expect(calls).not.toContain("resetClipState");
    expect(calls.indexOf("writeRunId 6")).toBeLessThan(calls.indexOf("ensureUiReady"));

    await vi.waitFor(() => expect(settled).toHaveBeenCalledTimes(1));
    expect(calls).toContain("resetClipState");
    expect(calls.indexOf("writeRunId 6")).toBeLessThan(calls.indexOf("resetClipState"));
  });

  it("同 clip 普通 URL 不变 → 零步骤、不发完成边", async () => {
    const { deps, calls } = createDeps();
    deps.readSignature = () => {
      calls.push("readSignature");
      return "sig-new";
    };
    const transaction = createClipSwitchTransaction(deps);
    const settled = vi.fn();
    transaction.subscribeSettled(settled);

    transaction.handleUrlChange();
    await flush();

    expect(calls).toEqual(["readUrl", "computeSignature", "readSignature", `isReaderMode ${URL}`]);
    expect(settled).not.toHaveBeenCalled();
  });

  it("同 clip 仅新增 reader 参数：只进入阅读壳，不写身份、不重置、不递增 runId", async () => {
    const { deps, calls } = createDeps();
    const readerUrl = `${URL}?biliscript_reader=1`;
    deps.readUrl = () => {
      calls.push("readUrl");
      return readerUrl;
    };
    deps.readSignature = () => {
      calls.push("readSignature");
      return "sig-new";
    };
    deps.isReaderMode = (url) => {
      calls.push(`isReaderMode ${url}`);
      return new globalThis.URL(url).searchParams.get("biliscript_reader") === "1";
    };
    const transaction = createClipSwitchTransaction(deps);
    const settled = vi.fn();
    transaction.subscribeSettled(settled);

    transaction.handleUrlChange();
    await vi.waitFor(() => expect(settled).toHaveBeenCalledTimes(1));

    expect(times(calls, "enterReaderShellOnUrlNavigation")).toBe(1);
    expect(times(calls, "writeIdentity")).toBe(0);
    expect(times(calls, "writeRunId")).toBe(0);
    expect(times(calls, "ensureUiReady")).toBe(0);
    expect(times(calls, "resetClipState")).toBe(0);
    expect(times(calls, "refreshReaderClip")).toBe(0);
    expect(times(calls, "startSubtitlePrefetch")).toBe(0);
  });
});

describe("异步段：三档互斥分支的步骤集合", () => {
  it("普通页换片：不建 UI 壳但仍重置 clip，只起字幕预抓取", async () => {
    const { deps, calls } = createDeps();
    const transaction = createClipSwitchTransaction(deps);
    const settled = vi.fn();
    transaction.subscribeSettled(settled);

    transaction.handleUrlChange();
    await vi.waitFor(() => expect(settled).toHaveBeenCalledTimes(1));

    expect(times(calls, "ensureUiReady")).toBe(0);
    expect(times(calls, "resetClipState")).toBe(1);
    expect(times(calls, "startSubtitlePrefetch")).toBe(1);
    expect(times(calls, "refreshReaderClip")).toBe(0);
    expect(times(calls, "enterReaderShellOnUrlNavigation")).toBe(0);
  });

  it("阅读视图已开：建壳 + 重置 + 刷新阅读字幕，不起预抓取、不进壳", async () => {
    const { deps, calls } = createDeps();
    deps.isReaderViewOpen = () => {
      calls.push("isReaderViewOpen");
      return true;
    };
    const transaction = createClipSwitchTransaction(deps);
    const settled = vi.fn();
    transaction.subscribeSettled(settled);

    transaction.handleUrlChange();
    await vi.waitFor(() => expect(settled).toHaveBeenCalledTimes(1));

    expect(times(calls, "ensureUiReady")).toBe(1);
    expect(times(calls, "resetClipState")).toBe(1);
    expect(times(calls, "refreshReaderClip")).toBe(1);
    expect(times(calls, "enterReaderShellOnUrlNavigation")).toBe(0);
    expect(times(calls, "startSubtitlePrefetch")).toBe(0);
  });

  it("非支持页带 reader 参数且视图已开：退出阅读壳，不刷新、不预抓取", async () => {
    const { deps, calls } = createDeps();
    const unsupportedUrl = "https://www.bilibili.com/read/cv123/?biliscript_reader=1";
    deps.readUrl = () => {
      calls.push("readUrl");
      return unsupportedUrl;
    };
    deps.isReaderMode = () => true;
    deps.isSupportedVideoPage = (url) => {
      calls.push(`isSupportedVideoPage ${url}`);
      return false;
    };
    deps.isReaderViewOpen = () => {
      calls.push("isReaderViewOpen");
      return true;
    };
    const transaction = createClipSwitchTransaction(deps);
    const settled = vi.fn();
    transaction.subscribeSettled(settled);

    transaction.handleUrlChange();
    await vi.waitFor(() => expect(settled).toHaveBeenCalledTimes(1));

    expect(times(calls, "exitReaderShell")).toBe(1);
    expect(times(calls, "refreshReaderClip")).toBe(0);
    expect(times(calls, "enterReaderShellOnUrlNavigation")).toBe(0);
    expect(times(calls, "startSubtitlePrefetch")).toBe(0);
  });

  it("非支持页带 reader 参数且视图未开：不进壳、不刷新、不预抓取", async () => {
    const { deps, calls } = createDeps();
    deps.isReaderMode = () => true;
    deps.isSupportedVideoPage = () => false;
    const transaction = createClipSwitchTransaction(deps);
    const settled = vi.fn();
    transaction.subscribeSettled(settled);

    transaction.handleUrlChange();
    await vi.waitFor(() => expect(settled).toHaveBeenCalledTimes(1));

    expect(times(calls, "exitReaderShell")).toBe(0);
    expect(times(calls, "enterReaderShellOnUrlNavigation")).toBe(0);
    expect(times(calls, "refreshReaderClip")).toBe(0);
    expect(times(calls, "startSubtitlePrefetch")).toBe(0);
  });

  it("进入阅读模式档：建壳 + 重置 + 进壳，不刷新、不起预抓取", async () => {
    const { deps, calls } = createDeps();
    deps.isReaderMode = () => {
      calls.push("isReaderMode");
      return true;
    };
    const transaction = createClipSwitchTransaction(deps);
    const settled = vi.fn();
    transaction.subscribeSettled(settled);

    transaction.handleUrlChange();
    await vi.waitFor(() => expect(settled).toHaveBeenCalledTimes(1));

    expect(times(calls, "ensureUiReady")).toBe(1);
    expect(times(calls, "resetClipState")).toBe(1);
    expect(times(calls, "enterReaderShellOnUrlNavigation")).toBe(1);
    expect(times(calls, "refreshReaderClip")).toBe(0);
    expect(times(calls, "startSubtitlePrefetch")).toBe(0);
  });

  it("onClipSwitch 在 shouldAutoOpen 之前同步触发，可动态更新抑制上下文决定是否自动展开", async () => {
    const { deps, calls } = createDeps();
    let suppressed = true;
    deps.onClipSwitch = ({ nextUrl }) => {
      calls.push(`onClipSwitch ${nextUrl}`);
      suppressed = false;
    };
    deps.shouldAutoOpen = (url) => {
      calls.push(`shouldAutoOpen ${url}`);
      return !suppressed;
    };
    const transaction = createClipSwitchTransaction(deps);
    const settled = vi.fn();
    transaction.subscribeSettled(settled);

    transaction.handleUrlChange();
    await vi.waitFor(() => expect(settled).toHaveBeenCalledTimes(1));

    expect(calls.indexOf(`onClipSwitch ${URL}`)).toBeGreaterThan(-1);
    expect(calls.indexOf(`onClipSwitch ${URL}`)).toBeLessThan(calls.indexOf(`shouldAutoOpen ${URL}`));
    expect(times(calls, "enterReaderShellOnUrlNavigation")).toBe(1);
  });

  it("player-ai 未加载不起同步步骤；已加载恰起一次", async () => {
    const { deps, calls } = createDeps();
    const transaction = createClipSwitchTransaction(deps);
    transaction.handleUrlChange();
    await flush();
    expect(times(calls, "syncPlayerAiQuickAction")).toBe(0);

    const loaded = createDeps();
    loaded.deps.isPlayerAiLoaded = () => {
      loaded.calls.push("isPlayerAiLoaded");
      return true;
    };
    createClipSwitchTransaction(loaded.deps).handleUrlChange();
    await flush();
    expect(times(loaded.calls, "syncPlayerAiQuickAction")).toBe(1);
  });
});

describe("步骤内的错误收口", () => {
  it("壳装载失败：记日志并中止 reset，后续分支照走", async () => {
    const { deps, calls } = createDeps();
    deps.isReaderViewOpen = () => {
      calls.push("isReaderViewOpen");
      return true;
    };
    deps.ensureUiReady = async () => {
      calls.push("ensureUiReady");
      throw new Error("chunk 装载失败");
    };
    const transaction = createClipSwitchTransaction(deps);
    const settled = vi.fn();
    transaction.subscribeSettled(settled);

    transaction.handleUrlChange();
    await vi.waitFor(() => expect(settled).toHaveBeenCalledTimes(1));

    expect(calls).toContain("logWarn [BILISCRIPT] UI shell ensure after URL change failed");
    expect(times(calls, "resetClipState")).toBe(0);
    expect(times(calls, "refreshReaderClip")).toBe(1);
  });

  it("reset 失败：记日志不中断，步骤仍算 settle", async () => {
    const { deps, calls } = createDeps();
    deps.resetClipState = () => {
      calls.push("resetClipState");
      throw new Error("总结链装载失败");
    };
    const transaction = createClipSwitchTransaction(deps);
    const settled = vi.fn();
    transaction.subscribeSettled(settled);

    transaction.handleUrlChange();
    await vi.waitFor(() => expect(settled).toHaveBeenCalledTimes(1));

    expect(calls).toContain("logWarn [BILISCRIPT] clip state reset after URL change failed");
    expect(times(calls, "startSubtitlePrefetch")).toBe(1);
  });

  it("syncPlayerAiQuickAction 失败：经 deps.logWarn 记录日志且不阻断切集流程", async () => {
    const { deps, calls } = createDeps();
    const syncError = new Error("quick-action 同步异常");
    const logWarnSpy = vi.fn((message: string) => {
      calls.push(`logWarn ${message}`);
    });
    deps.logWarn = logWarnSpy;
    deps.isPlayerAiLoaded = () => {
      calls.push("isPlayerAiLoaded");
      return true;
    };
    deps.syncPlayerAiQuickAction = () => {
      calls.push("syncPlayerAiQuickAction");
      throw syncError;
    };
    const transaction = createClipSwitchTransaction(deps);
    const settled = vi.fn();
    transaction.subscribeSettled(settled);

    transaction.handleUrlChange();
    await vi.waitFor(() => expect(settled).toHaveBeenCalledTimes(1));

    expect(logWarnSpy).toHaveBeenCalledWith(
      "[BILISCRIPT] syncPlayerAiQuickAction after URL change failed",
      syncError
    );
    expect(times(calls, "resetClipState")).toBe(1);
    expect(times(calls, "startSubtitlePrefetch")).toBe(1);
  });
});

describe("完成边", () => {
  it("步骤全部 settle 后恰发布一次——某步骤 reject 也不例外", async () => {
    const { deps, calls } = createDeps();
    deps.isReaderViewOpen = () => {
      calls.push("isReaderViewOpen");
      return true;
    };
    deps.refreshReaderClip = async () => {
      calls.push("refreshReaderClip");
      throw new Error("刷新链炸了");
    };
    const transaction = createClipSwitchTransaction(deps);
    const settled = vi.fn();
    transaction.subscribeSettled(settled);

    transaction.handleUrlChange();
    expect(settled).not.toHaveBeenCalled();

    await vi.waitFor(() => expect(settled).toHaveBeenCalledTimes(1));
    await flush();
    expect(settled).toHaveBeenCalledTimes(1);
  });

  it("shouldAutoOpen 为 true 且视图未开：触发 enterReaderShellOnUrlNavigation", async () => {
    const { deps, calls } = createDeps();
    deps.isReaderMode = () => false;
    deps.shouldAutoOpen = () => true;
    const transaction = createClipSwitchTransaction(deps);

    transaction.handleUrlChange();
    await vi.waitFor(() => {
      expect(calls).toContain("enterReaderShellOnUrlNavigation");
    });
  });

  it("订阅者抛错被吞：不影响同轮其它订阅者，也不影响下一轮", async () => {
    const { deps, calls } = createDeps();
    const transaction = createClipSwitchTransaction(deps);
    const faulty = vi.fn(() => {
      throw new Error("订阅者炸了");
    });
    const healthy = vi.fn();
    const unsubscribe = transaction.subscribeSettled(faulty);
    transaction.subscribeSettled(healthy);

    transaction.handleUrlChange();
    await vi.waitFor(() => expect(healthy).toHaveBeenCalledTimes(1));
    expect(faulty).toHaveBeenCalledTimes(1);

    unsubscribe();
    deps.readSignature = () => {
      calls.push("readSignature");
      return "sig-next";
    };
    transaction.handleUrlChange();
    await vi.waitFor(() => expect(healthy).toHaveBeenCalledTimes(2));
    expect(faulty).toHaveBeenCalledTimes(1);
  });

  it("同稿件 /video/av<aid> 自动 replaceState 为 /video/<bvid> 时幂等更新身份且不触发换片重置", async () => {
    const { deps, calls } = createDeps();
    let currentUrl = "https://www.bilibili.com/video/BV1xx411c7mD/?p=2";
    let storedSig = "av170001|2";
    deps.readUrl = () => currentUrl;
    deps.readSignature = () => storedSig;
    deps.computeSignature = () => "BV1xx411c7mD|2";
    deps.writeIdentity = (url, sig) => {
      storedSig = sig;
      calls.push(`writeIdentity ${url} ${sig}`);
    };
    deps.isEquivalentClipTransition = ({ previousSignature, nextSignature }) =>
      isIdempotentClipSignatureRewrite(previousSignature, nextSignature, {
        bvid: "BV1xx411c7mD",
        aid: "170001",
        contentKind: "ugc"
      });
    const transaction = createClipSwitchTransaction(deps);

    transaction.handleUrlChange();
    await flush();

    expect(storedSig).toBe("BV1xx411c7mD|2");
    expect(calls).toContain(`writeIdentity ${currentUrl} BV1xx411c7mD|2`);
    expect(times(calls, "resetClipState")).toBe(0);
    expect(times(calls, "refreshReaderClip")).toBe(0);
    expect(times(calls, "writeRunId")).toBe(0);
  });

  it("季度 ss<id> 路由自动跳转同集 ep<id> 时幂等消抖，切至不同 ep 时触发换片重置", async () => {
    expect(
      isIdempotentClipSignatureRewrite("bangumi|ss|28281", "bangumi|ep|229832", {
        contentKind: "bangumi",
        seasonId: "28281",
        epId: "229832",
        bvid: "pgc~229832"
      })
    ).toBe(true);
    expect(
      isIdempotentClipSignatureRewrite("bangumi|ss|28281|229832|101", "bangumi|ss|28281|229833|102", {
        contentKind: "bangumi",
        seasonId: "28281",
        epId: "229832",
        cid: "101",
        bvid: "pgc~229832"
      })
    ).toBe(false);
    expect(
      isIdempotentClipSignatureRewrite("av170001|1", "BV17x411w7KC|1", {
        contentKind: "ugc"
      })
    ).toBe(true);
  });
});
