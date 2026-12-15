import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const SIGNING_ENV_KEYS = Object.freeze({
  storeFile: "BILISCRIPT_ANDROID_KEYSTORE_PATH",
  storePassword: "BILISCRIPT_ANDROID_KEYSTORE_STORE_PASSWORD",
  keyAlias: "BILISCRIPT_ANDROID_KEYSTORE_KEY_ALIAS",
  keyPassword: "BILISCRIPT_ANDROID_KEYSTORE_KEY_PASSWORD"
});

export function getDefaultUserSigningDir(homeDir = os.homedir()) {
  return path.join(homeDir, ".biliscript-keys");
}

export function getDefaultUserSigningPropsPath(homeDir = os.homedir()) {
  return path.join(getDefaultUserSigningDir(homeDir), "keystore.properties");
}

export function getDefaultUserKeystorePath(homeDir = os.homedir()) {
  return path.join(getDefaultUserSigningDir(homeDir), "release.jks");
}

export function escapeJavaPropertiesValue(value) {
  return String(value)
    .replaceAll("\\", "\\\\")
    .replaceAll("\r", "\\r")
    .replaceAll("\n", "\\n");
}

export function formatKeystoreProperties({ storeFile, storePassword, keyAlias, keyPassword }) {
  const normalizedStoreFile = String(storeFile).replaceAll("\\", "/");
  const lines = [
    `storeFile=${escapeJavaPropertiesValue(normalizedStoreFile)}`,
    `storePassword=${escapeJavaPropertiesValue(storePassword)}`,
    `keyAlias=${escapeJavaPropertiesValue(keyAlias)}`,
    `keyPassword=${escapeJavaPropertiesValue(keyPassword || storePassword)}`
  ];
  return `${lines.join("\n")}\n`;
}

export function parseSimpleProperties(text) {
  const result = {};
  for (const rawLine of String(text ?? "").split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("!")) continue;
    const eqIndex = rawLine.indexOf("=");
    if (eqIndex <= 0) continue;
    const key = rawLine.slice(0, eqIndex).trim();
    const rawValue = rawLine.slice(eqIndex + 1).trim();
    const value = rawValue.replace(/\\(.)/g, (_match, ch) => {
      if (ch === "n") return "\n";
      if (ch === "r") return "\r";
      if (ch === "t") return "\t";
      return ch;
    });
    if (key) result[key] = value;
  }
  return result;
}

function resolveStoreFilePath(rawStoreFile, baseDir) {
  const trimmed = String(rawStoreFile ?? "").trim();
  if (!trimmed) return "";
  return path.isAbsolute(trimmed) ? path.resolve(trimmed) : path.resolve(baseDir, trimmed);
}

export function resolveAndroidSigningConfig({
  env = process.env,
  androidProjectDir,
  userPropsPath = getDefaultUserSigningPropsPath()
} = {}) {
  const envStore = String(env[SIGNING_ENV_KEYS.storeFile] ?? "").trim();
  const envStorePassword = String(env[SIGNING_ENV_KEYS.storePassword] ?? "");
  const envKeyAlias = String(env[SIGNING_ENV_KEYS.keyAlias] ?? "").trim();
  const envKeyPassword = String(env[SIGNING_ENV_KEYS.keyPassword] ?? "");

  const anyEnvSet = Boolean(envStore || envStorePassword || envKeyAlias || envKeyPassword);
  if (anyEnvSet) {
    const missing = [];
    if (!envStore) missing.push(SIGNING_ENV_KEYS.storeFile);
    if (!envStorePassword) missing.push(SIGNING_ENV_KEYS.storePassword);
    if (!envKeyAlias) missing.push(SIGNING_ENV_KEYS.keyAlias);
    if (missing.length > 0) {
      return {
        ok: false,
        source: "env",
        error: `Incomplete signing environment variables: missing ${missing.join(", ")}`
      };
    }
    if (!fs.existsSync(envStore) || !fs.statSync(envStore).isFile()) {
      return {
        ok: false,
        source: "env",
        error: `Signing keystore file not found at ${SIGNING_ENV_KEYS.storeFile}: ${envStore}`
      };
    }
    return {
      ok: true,
      source: "env",
      storeFile: path.resolve(envStore),
      keyAlias: envKeyAlias
    };
  }

  const candidateFiles = [
    ...(androidProjectDir
      ? [{ source: "project-properties", filePath: path.join(androidProjectDir, "keystore.properties") }]
      : []),
    { source: "user-properties", filePath: userPropsPath }
  ];

  for (const candidate of candidateFiles) {
    if (!candidate.filePath || !fs.existsSync(candidate.filePath)) continue;
    const parsed = parseSimpleProperties(fs.readFileSync(candidate.filePath, "utf8"));
    const storeFile = resolveStoreFilePath(parsed.storeFile, path.dirname(candidate.filePath));
    const storePassword = String(parsed.storePassword ?? "");
    const keyAlias = String(parsed.keyAlias ?? "").trim();
    const missing = [];
    if (!storeFile) missing.push("storeFile");
    if (!storePassword) missing.push("storePassword");
    if (!keyAlias) missing.push("keyAlias");
    if (missing.length > 0) {
      return {
        ok: false,
        source: candidate.source,
        configPath: candidate.filePath,
        error: `Incomplete signing config in ${candidate.filePath}: missing ${missing.join(", ")}`
      };
    }
    if (!fs.existsSync(storeFile) || !fs.statSync(storeFile).isFile()) {
      return {
        ok: false,
        source: candidate.source,
        configPath: candidate.filePath,
        error: `Signing keystore file declared in ${candidate.filePath} does not exist: ${storeFile}`
      };
    }
    return {
      ok: true,
      source: candidate.source,
      configPath: candidate.filePath,
      storeFile,
      keyAlias
    };
  }

  return {
    ok: false,
    source: "none",
    error:
      `No Android release signing config found. Run "node apps/android/scripts/init-signing.mjs" once to create ${userPropsPath}, ` +
      `or provide ${SIGNING_ENV_KEYS.storeFile}, ${SIGNING_ENV_KEYS.storePassword}, and ${SIGNING_ENV_KEYS.keyAlias}.`
  };
}
