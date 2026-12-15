import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import {
  formatKeystoreProperties,
  getDefaultUserKeystorePath,
  getDefaultUserSigningDir,
  getDefaultUserSigningPropsPath
} from "./signing-config.mjs";

const DEFAULT_ALIAS = "biliscript";
const DEFAULT_DNAME = "CN=BiliScript, OU=Mobile, O=BiliScript, L=Unknown, ST=Unknown, C=CN";
const MIN_PASSWORD_LENGTH = 6;

function resolveKeytoolBinary() {
  const exe = process.platform === "win32" ? "keytool.exe" : "keytool";
  const javaHome = process.env.JAVA_HOME?.trim();
  if (javaHome) {
    const candidate = path.join(javaHome, "bin", exe);
    if (fs.existsSync(candidate)) return candidate;
  }
  return exe;
}

function promptLine(question, defaultValue = "") {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const suffix = defaultValue ? ` [${defaultValue}]` : "";
    rl.question(`${question}${suffix}: `, (answer) => {
      rl.close();
      resolve(answer.trim() || defaultValue);
    });
  });
}

function promptHidden(question) {
  return new Promise((resolve, reject) => {
    if (!process.stdin.isTTY) {
      reject(new Error("Interactive TTY is required to read keystore password safely."));
      return;
    }
    const stdin = process.stdin;
    const stdout = process.stdout;
    stdout.write(`${question}: `);
    let value = "";
    const wasRaw = Boolean(stdin.isRaw);
    stdin.setRawMode(true);
    stdin.resume();

    function cleanup() {
      stdin.removeListener("data", onData);
      stdin.setRawMode(wasRaw);
      stdin.pause();
    }

    function onData(chunk) {
      const text = chunk.toString("utf8");
      for (const ch of text) {
        if (ch === "\u0003") {
          cleanup();
          stdout.write("\n");
          reject(new Error("Aborted by user."));
          return;
        }
        if (ch === "\r" || ch === "\n") {
          cleanup();
          stdout.write("\n");
          resolve(value);
          return;
        }
        if (ch === "\u007f" || ch === "\b") {
          if (value.length > 0) {
            value = value.slice(0, -1);
            stdout.write("\b \b");
          }
          continue;
        }
        if (ch >= " ") {
          value += ch;
          stdout.write("*");
        }
      }
    }

    stdin.on("data", onData);
  });
}

function tightenPermissions(dirPath, files) {
  if (process.platform === "win32") {
    const user = process.env.USERDOMAIN
      ? `${process.env.USERDOMAIN}\\${process.env.USERNAME}`
      : process.env.USERNAME;
    if (!user) return;
    try {
      execFileSync("icacls", [dirPath, "/inheritance:r", "/grant:r", `${user}:(OI)(CI)F`], {
        stdio: "ignore"
      });
      for (const filePath of files) {
        if (fs.existsSync(filePath)) {
          execFileSync("icacls", [filePath, "/inheritance:r", "/grant:r", `${user}:F`], {
            stdio: "ignore"
          });
        }
      }
    } catch {
      console.warn(`Warning: unable to tighten ACLs on ${dirPath}; verify folder permissions manually.`);
    }
    return;
  }
  fs.chmodSync(dirPath, 0o700);
  for (const filePath of files) {
    if (fs.existsSync(filePath)) {
      fs.chmodSync(filePath, 0o600);
    }
  }
}

async function main() {
  const signingDir = getDefaultUserSigningDir();
  const keystorePath = getDefaultUserKeystorePath();
  const propsPath = getDefaultUserSigningPropsPath();
  const keytool = resolveKeytoolBinary();

  fs.mkdirSync(signingDir, { recursive: true });
  const keystoreExists = fs.existsSync(keystorePath);

  if (keystoreExists) {
    console.log(`Existing release keystore detected: ${keystorePath}`);
    const reuse = await promptLine("Reuse this existing keystore and update keystore.properties? (y/N)", "N");
    if (!/^y(?:es)?$/i.test(reuse)) {
      console.log("No changes made. Existing keystore was left untouched.");
      return;
    }
  }

  const keyAlias = await promptLine("Key alias", DEFAULT_ALIAS);
  const storePassword = await promptHidden(
    keystoreExists ? "Existing keystore password" : "New keystore password (min 6 chars)"
  );
  if (storePassword.length < MIN_PASSWORD_LENGTH) {
    throw new Error(`Keystore password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
  }

  if (!keystoreExists) {
    const confirmPassword = await promptHidden("Confirm keystore password");
    if (confirmPassword !== storePassword) {
      throw new Error("Passwords do not match.");
    }
    console.log(`Generating PKCS12 release keystore at ${keystorePath} ...`);
    execFileSync(
      keytool,
      [
        "-genkeypair",
        "-keystore",
        keystorePath,
        "-storetype",
        "PKCS12",
        "-keyalg",
        "RSA",
        "-keysize",
        "2048",
        "-validity",
        "10000",
        "-alias",
        keyAlias,
        "-dname",
        DEFAULT_DNAME,
        "-storepass:env",
        "BILISCRIPT_INIT_STOREPASS",
        "-keypass:env",
        "BILISCRIPT_INIT_STOREPASS"
      ],
      {
        stdio: "inherit",
        env: {
          ...process.env,
          BILISCRIPT_INIT_STOREPASS: storePassword
        }
      }
    );
  } else {
    execFileSync(
      keytool,
      [
        "-list",
        "-keystore",
        keystorePath,
        "-alias",
        keyAlias,
        "-storepass:env",
        "BILISCRIPT_INIT_STOREPASS"
      ],
      {
        stdio: "ignore",
        env: {
          ...process.env,
          BILISCRIPT_INIT_STOREPASS: storePassword
        }
      }
    );
  }

  const propsContent = formatKeystoreProperties({
    storeFile: keystorePath,
    storePassword,
    keyAlias,
    keyPassword: storePassword
  });
  fs.writeFileSync(propsPath, propsContent, { encoding: "utf8", mode: 0o600 });
  tightenPermissions(signingDir, [keystorePath, propsPath]);

  console.log("");
  console.log(`Release signing configured successfully.`);
  console.log(`- Keystore:   ${keystorePath}`);
  console.log(`- Properties: ${propsPath}`);
  console.log(`Next step: back up "${signingDir}" to an encrypted offline store or password manager.`);
  console.log(`You can now run "pnpm build:android" from the main repo or any worktree without setting env vars.`);
}

main().catch((error) => {
  console.error(`[init-signing] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
