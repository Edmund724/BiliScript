import { execFileSync, spawnSync } from "node:child_process";

export function normalizeWindowsProxyServer(raw) {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed) return "";
  let entry = trimmed;
  if (trimmed.includes("=")) {
    const map = new Map();
    for (const part of trimmed.split(";")) {
      const idx = part.indexOf("=");
      if (idx > 0) {
        map.set(part.slice(0, idx).trim().toLowerCase(), part.slice(idx + 1).trim());
      }
    }
    entry = map.get("https") || map.get("http") || "";
  }
  if (!entry) return "";
  return /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(entry) ? entry : `http://${entry}`;
}

export function detectWindowsSystemProxy() {
  if (process.platform !== "win32") return "";
  try {
    const out = execFileSync(
      "reg",
      ["query", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings"],
      { encoding: "utf8", windowsHide: true }
    );
    const enableMatch = out.match(/ProxyEnable\s+REG_DWORD\s+0x([0-9a-fA-F]+)/i);
    if (!enableMatch || Number.parseInt(enableMatch[1], 16) === 0) return "";
    const serverMatch = out.match(/ProxyServer\s+REG_SZ\s+(.+)/i);
    return serverMatch ? normalizeWindowsProxyServer(serverMatch[1]) : "";
  } catch {
    return "";
  }
}

export function resolveProxyEnv(baseEnv = process.env) {
  const envProxy = (
    baseEnv.HTTPS_PROXY ||
    baseEnv.https_proxy ||
    baseEnv.HTTP_PROXY ||
    baseEnv.http_proxy ||
    ""
  ).trim();
  const resolvedProxy = envProxy || detectWindowsSystemProxy();
  if (!resolvedProxy) {
    return { proxy: "", env: baseEnv };
  }

  const nextEnv = { ...baseEnv, NODE_USE_ENV_PROXY: "1" };
  if (!baseEnv.HTTPS_PROXY && !baseEnv.https_proxy) {
    nextEnv.HTTPS_PROXY = resolvedProxy;
  }
  if (!baseEnv.HTTP_PROXY && !baseEnv.http_proxy) {
    nextEnv.HTTP_PROXY = resolvedProxy;
  }
  return { proxy: resolvedProxy, env: nextEnv };
}

export function ensureProxyBootstrap(scriptPath) {
  if (process.env.NODE_USE_ENV_PROXY === "1") return;
  const { proxy, env } = resolveProxyEnv(process.env);
  if (!proxy) return;

  const result = spawnSync(process.execPath, [scriptPath, ...process.argv.slice(2)], {
    stdio: "inherit",
    env,
  });
  process.exit(result.status ?? 1);
}
