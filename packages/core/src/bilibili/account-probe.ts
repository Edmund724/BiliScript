import { resolveJsonTransport, type BiliJsonTransport } from "./gateway-core.js";

export interface BiliAccountIdentity {
  isLogin: boolean;
  mid?: number;
  uname?: string;
}

const isRec = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const asRec = (v: unknown) => (isRec(v) ? v : null);
const pos = (v: unknown) =>
  Number.isFinite(Number(v)) && Number(v) > 0 ? Math.floor(Number(v)) : undefined;

export async function probeBiliAccountIdentity(
  transport: BiliJsonTransport
): Promise<BiliAccountIdentity> {
  const fetchJson = resolveJsonTransport(transport);
  try {
    const raw = asRec(await fetchJson("https://api.bilibili.com/x/web-interface/nav"));
    const data = raw && Number(raw.code) === 0 ? asRec(raw.data) : null;
    const mid = pos(data?.mid);
    return data?.isLogin === true && mid
      ? { isLogin: true, mid, uname: String(data.uname ?? "").trim() }
      : { isLogin: false };
  } catch {
    return { isLogin: false };
  }
}
