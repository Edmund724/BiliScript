import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OAUTH_TOKEN_URL = "https://oauth2.googleapis.com/token";
const CWS_API_BASE = "https://chromewebstore.googleapis.com";
const CWS_DEV_CONSOLE_URL = "https://chrome.google.com/webstore/devconsole";
const POLL_INTERVAL_MS = 3000;
const MAX_POLL_ATTEMPTS = 60;

function parseArgs(argv) {
  const opts = { zip: "", dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--dry-run") {
      opts.dryRun = true;
    } else if (arg === "--zip" && argv[i + 1]) {
      opts.zip = argv[++i];
    } else {
      throw new Error(`Unknown or incomplete argument: ${arg}`);
    }
  }
  return opts;
}

function readVersion() {
  const pkgPath = path.join(ROOT, "package.json");
  const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
  const version = String(pkg.version ?? "").trim();
  if (!version) throw new Error("package.json is missing version");
  return version;
}

async function readResponsePayload(res) {
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchAccessToken(clientId, clientSecret, refreshToken) {
  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: refreshToken,
    grant_type: "refresh_token",
  });
  const res = await fetch(OAUTH_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  const payload = await readResponsePayload(res);
  if (!res.ok || !payload?.access_token) {
    throw new Error(`OAuth token refresh failed (${res.status}): ${JSON.stringify(payload)}`);
  }
  return String(payload.access_token);
}

async function pollUploadStatus(statusUrl, authHeaders) {
  for (let attempt = 1; attempt <= MAX_POLL_ATTEMPTS; attempt++) {
    const res = await fetch(statusUrl, { method: "GET", headers: authHeaders });
    const payload = await readResponsePayload(res);
    if (!res.ok) {
      throw new Error(`Upload status check failed (${res.status}): ${JSON.stringify(payload)}`);
    }
    const state = String(payload?.lastAsyncUploadState ?? "");
    if (state === "SUCCEEDED") {
      return payload;
    }
    if (state === "FAILED") {
      throw new Error(`Async upload failed: ${JSON.stringify(payload)}`);
    }
    await sleep(POLL_INTERVAL_MS);
  }
  throw new Error(`Upload status polling timed out after ${(MAX_POLL_ATTEMPTS * POLL_INTERVAL_MS) / 1000}s`);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const version = readVersion();
  const zipPath = path.resolve(
    opts.zip || path.join(ROOT, "release", `BiliScript-v${version}-Chromium.zip`)
  );

  const publisherId = (process.env.CWS_PUBLISHER_ID ?? "").trim();
  const itemId = (process.env.CWS_ITEM_ID ?? "").trim();
  const clientId = (process.env.CWS_CLIENT_ID ?? "").trim();
  const clientSecret = (process.env.CWS_CLIENT_SECRET ?? "").trim();
  const refreshToken = (process.env.CWS_REFRESH_TOKEN ?? "").trim();

  const missing = [
    ["CWS_PUBLISHER_ID", publisherId],
    ["CWS_ITEM_ID", itemId],
    ["CWS_CLIENT_ID", clientId],
    ["CWS_CLIENT_SECRET", clientSecret],
    ["CWS_REFRESH_TOKEN", refreshToken],
  ]
    .filter(([, value]) => !value)
    .map(([name]) => name);

  if (missing.length > 0) {
    console.log(
      `[publish:chrome] 跳过自动提审：缺少环境变量 ${missing.join(", ")}。`
    );
    console.log(
      `[publish:chrome] 请手动前往 ${CWS_DEV_CONSOLE_URL} 上传 ${zipPath}`
    );
    return;
  }

  if (!fs.existsSync(zipPath)) {
    throw new Error(`Chromium release zip not found: ${zipPath}`);
  }

  const zipBuffer = fs.readFileSync(zipPath);

  if (opts.dryRun) {
    console.log(
      `[publish:chrome] dry-run ok: version=${version}, zip=${zipPath} (${zipBuffer.length} bytes), publisherId=${publisherId}, itemId=${itemId}`
    );
    return;
  }

  const itemPath = `publishers/${encodeURIComponent(publisherId)}/items/${encodeURIComponent(itemId)}`;

  console.log("[publish:chrome] Refreshing OAuth access token...");
  const accessToken = await fetchAccessToken(clientId, clientSecret, refreshToken);
  const authHeaders = { Authorization: `Bearer ${accessToken}` };

  console.log(`[publish:chrome] Uploading ${path.basename(zipPath)} (${zipBuffer.length} bytes)...`);
  const uploadRes = await fetch(`${CWS_API_BASE}/upload/v2/${itemPath}:upload`, {
    method: "POST",
    headers: {
      ...authHeaders,
      "Content-Type": "application/zip",
    },
    body: zipBuffer,
  });
  const uploadPayload = await readResponsePayload(uploadRes);
  if (!uploadRes.ok) {
    throw new Error(`Package upload failed (${uploadRes.status}): ${JSON.stringify(uploadPayload)}`);
  }

  const uploadState = String(uploadPayload?.uploadState ?? "");
  if (uploadState === "IN_PROGRESS") {
    console.log("[publish:chrome] Waiting for async package validation...");
    await pollUploadStatus(`${CWS_API_BASE}/v2/${itemPath}:fetchStatus`, authHeaders);
  } else if (uploadState !== "SUCCEEDED") {
    throw new Error(`Package upload did not succeed (uploadState=${uploadState}): ${JSON.stringify(uploadPayload)}`);
  }

  console.log("[publish:chrome] Submitting item for review...");
  const publishRes = await fetch(`${CWS_API_BASE}/v2/${itemPath}:publish`, {
    method: "POST",
    headers: {
      ...authHeaders,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ publishType: "DEFAULT_PUBLISH" }),
  });
  const publishPayload = await readResponsePayload(publishRes);
  if (!publishRes.ok) {
    throw new Error(`Publish submission failed (${publishRes.status}): ${JSON.stringify(publishPayload)}`);
  }

  const state = String(publishPayload?.state ?? "unknown");
  console.log(`[publish:chrome] Chrome Web Store v${version} 已提交审核（state=${state}）。`);
}

main().catch((err) => {
  console.error(`[publish:chrome] ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
