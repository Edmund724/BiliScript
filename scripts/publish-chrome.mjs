import { parseArgs } from "node:util";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ensureProxyBootstrap } from "./publish-proxy-bootstrap.mjs";

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(SCRIPT_PATH), "..");
const DEFAULT_TOKEN_URI = "https://oauth2.googleapis.com/token";
const CWS_SCOPE = "https://www.googleapis.com/auth/chromewebstore";
const CWS_API_BASE = "https://chromewebstore.googleapis.com";
const CWS_DEV_CONSOLE_URL = "https://chrome.google.com/webstore/devconsole";
const POLL_INTERVAL_MS = 3000;
const MAX_POLL_ATTEMPTS = 60;

function parsePublishArgs(args) {
  const options = { zip: { type: "string" }, "dry-run": { type: "boolean" } };
  const { values, tokens } = parseArgs({ args, options, strict: false, tokens: true });
  for (const token of tokens) {
    if (token.kind !== "option" || !Object.hasOwn(options, token.name) || token.inlineValue ||
        (token.name === "zip" && (!token.value || token.value.startsWith("--")))) {
      throw new Error(`Unknown or incomplete argument: ${args[token.index]}`);
    }
  }
  return { zip: values.zip, dryRun: values["dry-run"] };
}

function readVersion() {
  const pkgPath = path.join(ROOT, "package.json");
  const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
  const version = String(pkg.version ?? "").trim();
  if (!version) throw new Error("package.json is missing version");
  return version;
}

function loadServiceAccountKey(rawValue) {
  const trimmed = rawValue.trim();
  let jsonText;
  if (trimmed.startsWith("{")) {
    jsonText = trimmed;
  } else {
    const keyPath = path.resolve(trimmed);
    if (!fs.existsSync(keyPath)) {
      throw new Error(`Service account key file not found: ${keyPath}`);
    }
    jsonText = fs.readFileSync(keyPath, "utf8");
  }

  let parsed;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error("CWS_SERVICE_ACCOUNT_KEY does not contain valid JSON");
  }

  const clientEmail = String(parsed?.client_email ?? "").trim();
  const privateKey = String(parsed?.private_key ?? "").trim();
  const tokenUri = String(parsed?.token_uri ?? DEFAULT_TOKEN_URI).trim() || DEFAULT_TOKEN_URI;

  if (!clientEmail || !privateKey) {
    throw new Error("Service account JSON is missing client_email or private_key");
  }

  return { clientEmail, privateKey, tokenUri };
}

function base64UrlEncode(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input, "utf8");
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function createSignedJwt({ clientEmail, privateKey, tokenUri }) {
  const now = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = base64UrlEncode(
    JSON.stringify({
      iss: clientEmail,
      scope: CWS_SCOPE,
      aud: tokenUri,
      iat: now,
      exp: now + 3600,
    })
  );
  const signingInput = `${header}.${payload}`;
  const signer = crypto.createSign("RSA-SHA256");
  signer.update(signingInput);
  signer.end();
  const signature = base64UrlEncode(signer.sign(privateKey));
  return `${signingInput}.${signature}`;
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

async function fetchAccessToken(serviceAccount) {
  const assertion = createSignedJwt(serviceAccount);
  const body = new URLSearchParams({
    grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
    assertion,
  });
  const res = await fetch(serviceAccount.tokenUri, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  const payload = await readResponsePayload(res);
  if (!res.ok || !payload?.access_token) {
    throw new Error(`Service account token exchange failed (${res.status}): ${JSON.stringify(payload)}`);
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
  const opts = parsePublishArgs(process.argv.slice(2));
  const version = readVersion();
  const zipPath = path.resolve(
    opts.zip || path.join(ROOT, "release", `BiliScript-v${version}-Chromium.zip`)
  );

  const publisherId = (process.env.CWS_PUBLISHER_ID ?? "").trim();
  const itemId = (process.env.CWS_ITEM_ID ?? "").trim();
  const serviceAccountKey = (process.env.CWS_SERVICE_ACCOUNT_KEY ?? "").trim();

  const missing = [
    ["CWS_PUBLISHER_ID", publisherId],
    ["CWS_ITEM_ID", itemId],
    ["CWS_SERVICE_ACCOUNT_KEY", serviceAccountKey],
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

  const serviceAccount = loadServiceAccountKey(serviceAccountKey);
  const zipBuffer = fs.readFileSync(zipPath);

  ensureProxyBootstrap(SCRIPT_PATH);

  if (opts.dryRun) {
    const activeProxy = process.env.HTTPS_PROXY || process.env.https_proxy || "direct";
    console.log(
      `[publish:chrome] dry-run ok: version=${version}, zip=${zipPath} (${zipBuffer.length} bytes), publisherId=${publisherId}, itemId=${itemId}, serviceAccount=${serviceAccount.clientEmail}, proxy=${activeProxy}`
    );
    return;
  }

  const itemPath = `publishers/${encodeURIComponent(publisherId)}/items/${encodeURIComponent(itemId)}`;

  console.log(`[publish:chrome] Requesting access token for ${serviceAccount.clientEmail}...`);
  const accessToken = await fetchAccessToken(serviceAccount);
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
