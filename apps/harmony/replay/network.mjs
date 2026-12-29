import { checkIdle } from "../../../packages/mobile-core/replay/host.mjs";
import fixture from "../../../tests/fixtures/mobile-replay/stream.json";

const { request, response, expected } = fixture;
const origin = __network.origin();
const reference = __network.reference();
const open = __httpOpen;
const read = __httpRead;
let streamId;
let received;
let events;
let attempt;
let stage;
const enter = name => { stage = name; __network.stage(name); };
function check(value) {
  if (!value) throw new Error("assertion");
}

async function get(path, options) {
  return biliscriptCore.http.request({ url: origin + path, ...options });
}

Object.assign(globalThis, {
  async __httpOpen(id, options, bytes) {
    if (JSON.parse(options).url === origin + "/v1/chat/completions") {
      streamId = id;
      received = 0;
    }
    return open(id, options, bytes);
  },
  async __httpRead(id) {
    const block = await read(id);
    if (id === streamId && block) {
      received += block.byteLength;
      if (cuts.includes(received) && !(attempt === "cancelled" && received === response.cuts[1])) {
        const ack = await get("/advance", { credentials: "omit" });
        check(await ack.text() === "ok");
      }
    }
    return block;
  },
  __aiTakeSteers: async () => "[]",
  __aiEvent(raw) {
    const { requestId, event } = JSON.parse(raw);
    check(requestId === attempt);
    events.push(event.type === "token" ? "delta:" + event.data : event.type);
    if (attempt === "cancelled" && event.type === "token") {
      __network.hold();
      biliscriptCore.abortGeneration();
    }
  }
});

let cuts;
async function generate(name) {
  enter(name);
  events = [];
  attempt = name;
  const clipKey = biliscriptCore.GENERAL_CHAT_CONTEXT_KEY;
  try {
    await biliscriptCore.generate({
      kind: "chat", clipKey, requestId: name, conversationId: __winterUuid(),
      messages: [{ role: "user", content: request.question }]
    }, { isVideoContext: false }, {
      provider: { protocol: "openai", baseUrl: origin + "/v1", model: request.model, apiKey: reference, requiresKey: true },
      settings: { enableCostGuard: false, autoGenerateQuestions: false, webSearchEnabled: false }, searchProviders: []
    });
  } catch (error) {
    if (error.name !== "AbortError") throw error;
    events.push("cancelled");
  }
  check(JSON.stringify(events) === JSON.stringify(expected[name]));
}

globalThis.runNetwork = async () => {
  enter("anonymous");
  const anonymous = await get("/anonymous", {
    credentials: "omit", headers: { Cookie: "ignored", Authorization: "Bearer " + reference }
  });
  check(anonymous.status === 200);
  cuts = (await anonymous.json()).cuts;
  enter("redirect");
  const authorized = { credentials: "include", headers: { Authorization: "Bearer " + reference } };
  const redirect = await get("/v1/models", authorized);
  check(redirect.status === 200 && await redirect.text() === "redirected");
  await generate("cancelled");
  enter("late");
  const bytes = new TextEncoder().encode(response.sse);
  __network.late(bytes.subarray(response.cuts[1], response.cuts[2]));
  check(received === response.cuts[1] && JSON.stringify(events) === JSON.stringify(expected.cancelled));
  await generate("retry");
  enter("timeout");
  const slow = await get("/timeout", { timeoutMs: 1500 });
  await slow.bytes().then(() => { throw new Error("timeout"); }, error => check(error.message === "RCP 1007900028"));
  enter("revoked");
  __network.replace();
  await get("/v1/models", authorized).then(() => { throw new Error("revoked"); }, error => check(error.message === "invalid-reference"));
  checkIdle();
  enter("destroy");
  const pending = await get("/destroy");
  check(pending.status === 200);
};

globalThis.networkFailure = error => {
  const code = /^(?:RCP (?:(?:submit |session )?\d+|status|library|binary)|Asset \d+|assertion|invalid-reference|route-denied|Check failed\.|Failed requirement\.|Required value was null\.|流式请求需要 HarmonyOS API 21 或更高版本)$/.test(error.message)
    ? error.message : "worker";
  __network.stage(stage + " " + code);
};
