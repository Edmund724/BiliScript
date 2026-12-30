import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CNB_REPO = "Edmund724/BiliScript";
const GITHUB_REPO = "Edmund724/BiliScript";
const DEFAULT_API_ENDPOINT = "https://api.cnb.cool";
const DEFAULT_WEB_ENDPOINT = "https://cnb.cool";
const APK_CONTENT_TYPE = "application/vnd.android.package-archive";
const IPA_CONTENT_TYPE = "application/octet-stream";
const IPA_ACCEPTED_CONTENT_TYPES = new Set([
  "application/octet-stream",
  "application/x-itunes-ipa",
  "application/zip",
]);
const HAP_CONTENT_TYPE = "application/octet-stream";
const HAP_ACCEPTED_CONTENT_TYPES = new Set([
  "application/octet-stream",
  "application/zip",
]);
const ANDROID_USER_AGENT =
  "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";

function parseArgs(argv) {
  const opts = {
    tag: "",
    title: "",
    notes: "",
    notesFile: "",
    apk: "",
    ipa: "",
    hap: "",
    prerelease: false,
    skipGithubCheck: false,
    dryRun: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--dry-run") {
      opts.dryRun = true;
    } else if (arg === "--prerelease") {
      opts.prerelease = true;
    } else if (arg === "--skip-github-check") {
      opts.skipGithubCheck = true;
    } else if (arg === "--tag" && argv[i + 1]) {
      opts.tag = argv[++i];
    } else if (arg === "--title" && argv[i + 1]) {
      opts.title = argv[++i];
    } else if (arg === "--notes" && argv[i + 1]) {
      opts.notes = argv[++i];
    } else if (arg === "--notes-file" && argv[i + 1]) {
      opts.notesFile = argv[++i];
    } else if (arg === "--apk" && argv[i + 1]) {
      opts.apk = argv[++i];
    } else if (arg === "--ipa" && argv[i + 1]) {
      opts.ipa = argv[++i];
    } else if (arg === "--hap" && argv[i + 1]) {
      opts.hap = argv[++i];
    } else {
      throw new Error(`Unknown or incomplete argument: ${arg}`);
    }
  }
  return opts;
}

function readPackageVersion() {
  const pkgPath = path.join(ROOT, "package.json");
  const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
  const version = String(pkg.version ?? "").trim();
  if (!version) throw new Error("package.json is missing version");
  return version;
}

function resolveNotes(opts) {
  if (opts.notesFile) {
    return fs.readFileSync(path.resolve(opts.notesFile), "utf8").replace(/\r\n/g, "\n").trim();
  }
  return opts.notes.replace(/\r\n/g, "\n").trim();
}

function normalizeText(value) {
  return String(value ?? "").replace(/\r\n/g, "\n").trim();
}

function runGit(args, env = process.env) {
  const result = spawnSync("git", args, {
    cwd: ROOT,
    encoding: "utf8",
    env,
    windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const detail = String(result.stderr || result.stdout || "").trim();
    throw new Error(`git ${args[0]} failed: ${detail}`);
  }
  return String(result.stdout ?? "").trim();
}

function readLocalTag(tag) {
  if (!tag || /\s/.test(tag)) throw new Error(`Invalid tag: ${tag}`);
  const tagObject = runGit(["rev-parse", "--verify", `refs/tags/${tag}`]);
  const commit = runGit(["rev-parse", "--verify", `refs/tags/${tag}^{commit}`]);
  return { tagObject, commit };
}

function readRemoteTag(gitUrl, tag) {
  const output = runGit(["ls-remote", "--refs", gitUrl, `refs/tags/${tag}`]);
  const line = output.split(/\r?\n/).find(Boolean);
  if (!line) return "";
  return line.split(/\s+/)[0] ?? "";
}

function gitAuthEnv(token, gitUrl) {
  let origin = "";
  try {
    const url = new URL(gitUrl);
    if (url.protocol === "http:" || url.protocol === "https:") origin = url.origin;
  } catch {
    origin = "";
  }
  if (!origin) return { ...process.env, GIT_TERMINAL_PROMPT: "0" };
  const credentials = Buffer.from(`cnb:${token}`, "utf8").toString("base64");
  return {
    ...process.env,
    GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: `http.${origin}/.extraHeader`,
    GIT_CONFIG_VALUE_0: `Authorization: Basic ${credentials}`,
  };
}

function ensureRemoteTag(gitUrl, token, tag, localTagObject) {
  const existing = readRemoteTag(gitUrl, tag);
  if (existing) {
    if (existing !== localTagObject) {
      throw new Error(`CNB 标签 ${tag} 与本地标签对象不一致，停止发布`);
    }
    return;
  }
  console.log(`[publish:cnb] 推送标签 ${tag} 到 CNB...`);
  runGit(
    ["push", "--no-follow-tags", gitUrl, `refs/tags/${tag}:refs/tags/${tag}`],
    gitAuthEnv(token, gitUrl)
  );
  const pushed = readRemoteTag(gitUrl, tag);
  if (pushed !== localTagObject) {
    throw new Error(`CNB 标签 ${tag} 推送后复核不一致`);
  }
}

function resolveToken() {
  const envToken = (process.env.CNB_TOKEN ?? "").trim();
  if (envToken) return envToken;
  const localAppData =
    process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
  const tokenFile = path.resolve(
    process.env.BILISCRIPT_CNB_TOKEN_FILE ||
      path.join(localAppData, "BiliScript", "cnb-release-token.dpapi")
  );
  if (!fs.existsSync(tokenFile)) return "";
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "$raw = (Get-Content -LiteralPath $env:BILISCRIPT_CNB_TOKEN_FILE -Raw).Trim()",
    "$secure = ConvertTo-SecureString -String $raw",
    "$ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)",
    "try { [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }",
  ].join("; ");
  const shells = process.platform === "win32" ? ["pwsh", "powershell.exe"] : ["pwsh"];
  let lastError = "";
  for (const shell of shells) {
    const result = spawnSync(shell, ["-NoProfile", "-NonInteractive", "-Command", script], {
      encoding: "utf8",
      env: { ...process.env, BILISCRIPT_CNB_TOKEN_FILE: tokenFile },
      windowsHide: true,
    });
    if (result.error?.code === "ENOENT") continue;
    if (result.error) throw result.error;
    if (result.status !== 0) {
      lastError = String(result.stderr || result.stdout || "").trim();
      continue;
    }
    const token = String(result.stdout ?? "").trim();
    if (token) return token;
    lastError = "解密结果为空";
  }
  if (lastError) {
    throw new Error(`无法解密 CNB 访问令牌（DPAPI）：${lastError}`);
  }
  throw new Error("未找到 PowerShell，无法解密 CNB 访问令牌；请设置 CNB_TOKEN 环境变量");
}

function verifyGithubDigest(tag, assetName, expectedSha) {
  const result = spawnSync(
    "gh",
    ["api", `repos/${GITHUB_REPO}/releases/tags/${encodeURIComponent(tag)}`],
    { encoding: "utf8", windowsHide: true }
  );
  if (result.error?.code === "ENOENT") {
    throw new Error(`未找到 gh，无法核对 GitHub Release ${assetName} digest；获批 CNB 单独预览版请加 --skip-github-check`);
  }
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const detail = String(result.stderr || result.stdout || "").trim();
    throw new Error(`读取 GitHub Release ${tag} 失败：${detail}`);
  }
  let payload;
  try {
    payload = JSON.parse(result.stdout);
  } catch {
    throw new Error(`GitHub Release ${tag} 响应不是有效 JSON`);
  }
  const asset = (payload.assets ?? []).find((item) => item.name === assetName);
  if (!asset) {
    throw new Error(`GitHub Release ${tag} 缺少附件 ${assetName}`);
  }
  const digest = String(asset.digest ?? "").trim().toLowerCase();
  if (!digest) {
    throw new Error(`GitHub Release ${tag} 的 ${assetName} 缺少 digest，无法核对一致性`);
  }
  const actualSha = digest.startsWith("sha256:") ? digest.slice(7) : digest;
  if (actualSha !== expectedSha) {
    throw new Error(
      `GitHub ${assetName} digest 与本地 SHA-256 不一致：GitHub=${actualSha}，本地=${expectedSha}`
    );
  }
}

function buildApiUrls() {
  const apiEndpoint = (process.env.CNB_API_ENDPOINT || DEFAULT_API_ENDPOINT).replace(/\/+$/, "");
  const webEndpoint = (process.env.CNB_WEB_ENDPOINT || DEFAULT_WEB_ENDPOINT).replace(/\/+$/, "");
  const repoApi = `${apiEndpoint}/${CNB_REPO}`;
  return {
    apiEndpoint,
    webEndpoint,
    repoApi,
    gitUrl: process.env.CNB_GIT_URL || `${webEndpoint}/${CNB_REPO}.git`,
  };
}

async function readPayload(res) {
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

async function apiRequest(token, method, url, body) {
  const headers = {
    Accept: "application/json",
    Authorization: `Bearer ${token}`,
  };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const res = await fetch(url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const payload = await readPayload(res);
  return { res, payload };
}

function assertOk(res, payload, label) {
  if (!res.ok) {
    throw new Error(`${label} failed (${res.status}): ${JSON.stringify(payload)}`);
  }
}

function assertReleaseMatches(release, expected) {
  if (String(release.tag_name ?? "") !== expected.tag) {
    throw new Error(`CNB 已存在标签 ${expected.tag} 的发行版但标签不一致`);
  }
  if (String(release.name ?? "") !== expected.title) {
    throw new Error(`CNB 已存在发行版 ${expected.tag} 但标题与获批内容不一致`);
  }
  if (normalizeText(release.body) !== normalizeText(expected.notes)) {
    throw new Error(`CNB 已存在发行版 ${expected.tag} 但说明与获批内容不一致`);
  }
  if (Boolean(release.prerelease) !== expected.prerelease) {
    throw new Error(`CNB 已存在发行版 ${expected.tag} 但预览标记与获批内容不一致`);
  }
}

function assetMatches(asset, expected) {
  if (!asset) return false;
  if (Number(asset.size) !== expected.size) return false;
  const contentType = String(asset.content_type ?? "").toLowerCase();
  if (!expected.acceptedContentTypes.has(contentType)) return false;
  const algo = String(asset.hash_algo ?? "").toLowerCase();
  const value = String(asset.hash_value ?? "").toLowerCase();
  return algo === "sha256" && value === expected.sha;
}

function assertAssetPresent(release, expected) {
  const asset = (release.assets ?? []).find((item) => item.name === expected.name);
  if (!asset) throw new Error(`CNB 发行版缺少附件 ${expected.name}`);
  if (Number(asset.size) !== expected.size) {
    throw new Error(`CNB 附件大小不一致：期望 ${expected.size}，实际 ${asset.size}`);
  }
  const contentType = String(asset.content_type ?? "").toLowerCase();
  if (!expected.acceptedContentTypes.has(contentType)) {
    throw new Error(`CNB 附件类型不正确（${expected.label}）：${asset.content_type}`);
  }
  if (
    String(asset.hash_algo ?? "").toLowerCase() !== "sha256" ||
    String(asset.hash_value ?? "").toLowerCase() !== expected.sha
  ) {
    throw new Error("CNB 附件 SHA-256 与本地不一致");
  }
  return asset;
}

function validateVerifyUrl(verifyUrl, apiEndpoint, releaseId) {
  let url;
  try {
    url = new URL(verifyUrl);
  } catch {
    throw new Error("CNB 返回的 verify_url 无效");
  }
  const apiUrl = new URL(apiEndpoint);
  if (url.origin !== apiUrl.origin) {
    throw new Error("CNB 返回的 verify_url 不属于目标 API 域名");
  }
  const rawPrefix = `/${CNB_REPO}/-/releases/${releaseId}/asset-upload-confirmation/`;
  const encodedPrefix = `/${CNB_REPO}/-/releases/${encodeURIComponent(releaseId)}/asset-upload-confirmation/`;
  if (!url.pathname.startsWith(rawPrefix) && !url.pathname.startsWith(encodedPrefix)) {
    throw new Error("CNB 返回的 verify_url 不属于目标仓库和发行版");
  }
  return url.href;
}

function validateUploadUrl(uploadUrl) {
  let url;
  try {
    url = new URL(uploadUrl);
  } catch {
    throw new Error("CNB 返回的 upload_url 无效");
  }
  const localHost = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !(localHost && url.protocol === "http:")) {
    throw new Error("CNB 返回的 upload_url 不是 HTTPS 地址");
  }
  return url.href;
}

async function uploadAsset(token, repoApi, apiEndpoint, release, target) {
  const existing = (release.assets ?? []).find((item) => item.name === target.name);
  if (existing) {
    if (!assetMatches(existing, target)) {
      throw new Error(`CNB 已存在同名附件 ${target.name} 但校验不一致，请人工核对后再发布`);
    }
    console.log(`[publish:cnb] 复用已校验附件 ${target.name}`);
    return;
  }
  console.log(`[publish:cnb] 上传 ${target.name} (${target.size} bytes)...`);
  const uploadRes = await apiRequest(
    token,
    "POST",
    `${repoApi}/-/releases/${encodeURIComponent(release.id)}/asset-upload-url`,
    { asset_name: target.name, size: target.size, overwrite: false, ttl: 0 }
  );
  assertOk(uploadRes.res, uploadRes.payload, "CNB asset-upload-url");
  const uploadUrl = validateUploadUrl(String(uploadRes.payload?.upload_url ?? ""));
  const verifyUrl = validateVerifyUrl(
    String(uploadRes.payload?.verify_url ?? ""),
    apiEndpoint,
    release.id
  );

  const putRes = await fetch(uploadUrl, {
    method: "PUT",
    headers: { "Content-Type": target.contentType },
    body: target.buffer,
  });
  if (!putRes.ok) {
    const detail = await readPayload(putRes);
    throw new Error(`CNB 预签名上传失败 (${putRes.status}): ${JSON.stringify(detail)}`);
  }

  const verifyRes = await fetch(verifyUrl, {
    method: "POST",
    headers: { Accept: "application/json", Authorization: `Bearer ${token}` },
  });
  const verifyPayload = await readPayload(verifyRes);
  assertOk(verifyRes, verifyPayload, "CNB asset-upload-confirmation");

  const refreshed = await apiRequest(
    token,
    "GET",
    `${repoApi}/-/releases/${encodeURIComponent(release.id)}`
  );
  assertOk(refreshed.res, refreshed.payload, "CNB get release after upload");
  assertAssetPresent(refreshed.payload, target);
}

async function verifyAnonymousDownload(webEndpoint, tag, target) {
  const downloadUrl = `${webEndpoint}/${CNB_REPO}/-/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(target.name)}`;
  const res = await fetch(downloadUrl, {
    headers: { "User-Agent": ANDROID_USER_AGENT, Accept: "*/*" },
  });
  if (res.status !== 200) {
    throw new Error(`CNB 匿名下载失败 (${res.status}): ${downloadUrl}`);
  }
  const contentType = String(res.headers.get("content-type") ?? "")
    .split(";")[0]
    .trim()
    .toLowerCase();
  if (!target.acceptedContentTypes.has(contentType)) {
    throw new Error(`CNB 匿名下载 Content-Type 不正确（${target.label}）：${contentType}`);
  }
  const disposition = String(res.headers.get("content-disposition") ?? "");
  let decodedDisposition = disposition;
  try {
    decodedDisposition = decodeURIComponent(disposition);
  } catch {
    decodedDisposition = disposition;
  }
  if (
    !decodedDisposition.includes(target.name) &&
    !disposition.toLowerCase().includes(target.extension)
  ) {
    throw new Error(
      `CNB 匿名下载 Content-Disposition 未包含 ${target.label} 文件名：${disposition}`
    );
  }
  const buffer = Buffer.from(await res.arrayBuffer());
  if (buffer.length !== target.size) {
    throw new Error(`CNB 匿名下载大小不一致：期望 ${target.size}，实际 ${buffer.length}`);
  }
  const actualSha = crypto.createHash("sha256").update(buffer).digest("hex");
  if (actualSha !== target.sha) {
    throw new Error(`CNB 匿名下载 SHA-256 不一致：期望 ${target.sha}，实际 ${actualSha}`);
  }
  return downloadUrl;
}

function loadReleaseAsset({ filePath, expectedName, contentType, acceptedContentTypes, extension, label, notes }) {
  const resolvedPath = path.resolve(filePath);
  if (path.basename(resolvedPath) !== expectedName) {
    throw new Error(`${label} 文件名必须为 ${expectedName}，实际为 ${path.basename(resolvedPath)}`);
  }
  if (!fs.existsSync(resolvedPath)) {
    throw new Error(`${label} not found: ${resolvedPath}`);
  }
  const buffer = fs.readFileSync(resolvedPath);
  const size = buffer.length;
  if (size <= 0) throw new Error(`${label} is empty: ${resolvedPath}`);
  const sha = crypto.createHash("sha256").update(buffer).digest("hex");
  if (!notes.toLowerCase().includes(sha)) {
    throw new Error(`CNB 发行说明缺少 ${label} SHA-256（${sha}），请先补充校验值`);
  }
  if (!notes.includes(expectedName)) {
    throw new Error(`CNB 发行说明缺少 ${label} 文件名 ${expectedName}`);
  }
  return { name: expectedName, path: resolvedPath, contentType, acceptedContentTypes, extension, label, buffer, size, sha };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const version = readPackageVersion();
  const tag = opts.tag || `v${version}`;
  const title = opts.title || tag;
  const notes = resolveNotes(opts);
  if (!notes) throw new Error("CNB 发行说明不能为空");

  const apkName = `BiliScript-v${version}-Android.apk`;
  const ipaName = `BiliScript-v${version}-iOS-unsigned.ipa`;
  const hapName = `BiliScript-v${version}-HarmonyOS-unsigned.hap`;
  const targets = [];
  if (opts.apk || (!opts.ipa && !opts.hap)) {
    targets.push(
      loadReleaseAsset({
        filePath: opts.apk || path.join(ROOT, "release", apkName),
        expectedName: apkName,
        contentType: APK_CONTENT_TYPE,
        acceptedContentTypes: new Set([APK_CONTENT_TYPE]),
        extension: ".apk",
        label: "Android APK",
        notes,
      })
    );
  }
  if (opts.ipa) {
    targets.push(
      loadReleaseAsset({
        filePath: opts.ipa,
        expectedName: ipaName,
        contentType: IPA_CONTENT_TYPE,
        acceptedContentTypes: IPA_ACCEPTED_CONTENT_TYPES,
        extension: ".ipa",
        label: "iOS unsigned IPA",
        notes,
      })
    );
  }
  if (opts.hap) {
    targets.push(
      loadReleaseAsset({
        filePath: opts.hap,
        expectedName: hapName,
        contentType: HAP_CONTENT_TYPE,
        acceptedContentTypes: HAP_ACCEPTED_CONTENT_TYPES,
        extension: ".hap",
        label: "HarmonyOS unsigned HAP",
        notes,
      })
    );
  }
  const localTag = readLocalTag(tag);

  if (opts.dryRun) {
    const summary = targets
      .map((t) => `${t.label}=${t.path} (${t.size} bytes, sha256=${t.sha})`)
      .join(", ");
    console.log(
      `[publish:cnb] dry-run ok: tag=${tag}, title=${title}, ${summary}, prerelease=${opts.prerelease}, githubCheck=${opts.skipGithubCheck ? "skipped" : "required"}`
    );
    return;
  }

  const token = resolveToken();
  if (!token) {
    console.log("[publish:cnb] 跳过 CNB 发布：未找到 CNB 访问令牌。");
    console.log(
      "[publish:cnb] 请设置 CNB_TOKEN 或准备 %LOCALAPPDATA%\\BiliScript\\cnb-release-token.dpapi（需 repo-release:rw 与 repo-code:rw）。"
    );
    return;
  }

  if (!opts.skipGithubCheck) {
    for (const target of targets) {
      verifyGithubDigest(tag, target.name, target.sha);
      console.log(`[publish:cnb] GitHub ${target.label} digest 与本地 SHA-256 一致`);
    }
  } else {
    console.log("[publish:cnb] 已按获批预览版跳过 GitHub digest 核对");
  }

  const urls = buildApiUrls();
  ensureRemoteTag(urls.gitUrl, token, tag, localTag.tagObject);

  const expected = { tag, title, notes, prerelease: opts.prerelease };
  let release = null;
  const existingRes = await apiRequest(
    token,
    "GET",
    `${urls.repoApi}/-/releases/tags/${encodeURIComponent(tag)}`
  );
  if (existingRes.res.status === 404) {
    const createRes = await apiRequest(token, "POST", `${urls.repoApi}/-/releases`, {
      tag_name: tag,
      target_commitish: localTag.commit,
      name: title,
      body: notes,
      draft: true,
      prerelease: opts.prerelease,
      make_latest: opts.prerelease ? "false" : "true",
    });
    assertOk(createRes.res, createRes.payload, "CNB create release");
    release = createRes.payload;
    console.log(`[publish:cnb] 已创建 CNB 草稿发行版 ${tag}`);
  } else {
    assertOk(existingRes.res, existingRes.payload, "CNB get release by tag");
    release = existingRes.payload;
    assertReleaseMatches(release, expected);
    console.log(`[publish:cnb] 复用已有一致发行版 ${tag}`);
  }
  if (!release?.id) throw new Error("CNB 发行版响应缺少 id");

  for (const target of targets) {
    await uploadAsset(token, urls.repoApi, urls.apiEndpoint, release, target);
  }

  if (release.draft !== false) {
    const publishRes = await apiRequest(
      token,
      "PATCH",
      `${urls.repoApi}/-/releases/${encodeURIComponent(release.id)}`,
      { draft: false }
    );
    assertOk(publishRes.res, publishRes.payload, "CNB publish release");
  }

  const finalRes = await apiRequest(
    token,
    "GET",
    `${urls.repoApi}/-/releases/${encodeURIComponent(release.id)}`
  );
  assertOk(finalRes.res, finalRes.payload, "CNB get published release");
  const finalRelease = finalRes.payload;
  if (finalRelease.draft !== false) throw new Error("CNB 发行版仍为草稿状态");
  if (Boolean(finalRelease.prerelease) !== opts.prerelease) {
    throw new Error("CNB 发行版预览标记与获批内容不一致");
  }
  assertReleaseMatches(finalRelease, expected);
  for (const target of targets) {
    assertAssetPresent(finalRelease, target);
  }

  const releaseUrl = `${urls.webEndpoint}/${CNB_REPO}/-/releases/tag/${encodeURIComponent(tag)}`;
  console.log(`[publish:cnb] CNB Release ${tag} 已发布并通过匿名下载校验。`);
  console.log(`[publish:cnb] 页面: ${releaseUrl}`);
  for (const target of targets) {
    const downloadUrl = await verifyAnonymousDownload(urls.webEndpoint, tag, target);
    console.log(`[publish:cnb] 直链 (${target.label}): ${downloadUrl}`);
    console.log(`[publish:cnb] SHA-256 (${target.label}): ${target.sha}`);
  }
  triggerDocsDeploy(tag);
}

function triggerDocsDeploy(tag) {
  const result = spawnSync("gh", ["workflow", "run", "pages.yml", "--ref", "main"], {
    encoding: "utf8",
    windowsHide: true
  });
  if (result.error || result.status !== 0) {
    const detail = result.error?.message || String(result.stderr || result.stdout || "").trim();
    console.warn(`[publish:cnb] CNB Release ${tag} 已发布，但触发官网重建失败：${detail}`);
    console.warn("[publish:cnb] 请手动执行 gh workflow run pages.yml --ref main 更新移动端下载直链。");
    return;
  }
  console.log("[publish:cnb] 已触发官网重建（pages.yml），完成后下载页将指向本版本。");
}

main().catch((err) => {
  console.error(`[publish:cnb] ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
