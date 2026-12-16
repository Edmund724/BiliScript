import { spawnSync } from "node:child_process";

const windows = process.platform === "win32";
const result = spawnSync(windows ? "cmd.exe" : "./gradlew", [
  ...(windows ? ["/d", "/c", "gradlew.bat"] : []),
  "--no-daemon",
  "-Pkotlin.compiler.execution.strategy=in-process",
  ":app:assembleDebug",
  ":app:assembleDebugAndroidTest"
], { cwd: new URL("../android/", import.meta.url), stdio: "inherit" });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
