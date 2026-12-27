#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"

if [[ "$(uname -s)" != Darwin || "$(uname -m)" != arm64 ]]; then
    echo "请在 Apple Silicon Mac 上打开终端，使用 arm64 环境运行此脚本。" >&2
    exit 1
fi
xcodebuild -version
JAVA_HOME=$(/usr/libexec/java_home -v 21)
export JAVA_HOME
"$JAVA_HOME/bin/java" -version
# 先确认真机架构能完成链接，构建框架无需开发团队或签名证书。
sh gradlew :prepareSample :linkDebugFrameworkIosArm64
mkdir -p build/reports
report=$(mktemp -d "$PWD/build/reports/ios.XXXXXX")
echo "测试报告目录 $report"
xcrun simctl list -j > "$report/devices-before.json"
read -r device runtime < <(python3 - "$report/devices-before.json" <<'PY'
from pathlib import Path
import json, sys

devices = json.loads(Path(sys.argv[1]).read_text())
target = next(line.split("=")[1].strip() for line in Path("iosApp/Deployment.xcconfig").read_text().splitlines()
              if line.startswith("IPHONEOS_DEPLOYMENT_TARGET"))
def version(text):
    return tuple(int(v) for v in text.split("."))

available = [item for item in devices["runtimes"]
             if item.get("isAvailable") and ".iOS-" in item["identifier"]
             and version(item["version"]) >= version(target)]
if not available:
    sys.exit(f"请通过 Xcode 安装 iOS {target} 或更新的模拟器运行时。")
runtime = max(available, key=lambda item: version(item["version"]))
iphones = [item for item in runtime["supportedDeviceTypes"] if item["name"].startswith("iPhone")]
if not iphones:
    sys.exit("当前运行时没有 iPhone 设备类型，请检查 Xcode 的模拟器安装。")
print(iphones[0]["identifier"], runtime["identifier"])
PY
)

udid=
collected=0
collect_results() {
    local status=0
    collected=1
    xcrun xcresulttool get test-results summary --path "$report/Reader.xcresult" > "$report/summary.json" || status=1
    xcrun xcresulttool export attachments --path "$report/Reader.xcresult" --output-path "$report/screenshots" || status=1
    return "$status"
}
cleanup() {
    local status=$?
    trap - EXIT
    trap '' HUP INT TERM
    set +e
    if [[ -n "$udid" ]]; then
        xcrun simctl shutdown "$udid" >/dev/null 2>&1
        if ! xcrun simctl delete "$udid"; then
            echo "专用模拟器 $udid 未能删除，请检查占用。" >&2
            if [[ "$status" == 0 ]]; then status=1; fi
        fi
    fi
    xcrun simctl list -j > "$report/devices-after.json"
    if [[ "$collected" == 0 && -d "$report/Reader.xcresult" ]]; then
        collect_results || echo "测试报告未完整生成，请检查 $report/xcodebuild.log" >&2
    fi
    exit "$status"
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
udid=$(xcrun simctl create "BiliScript-$$" "$device" "$runtime")
echo "本次专用模拟器 $udid，设备 $device，运行时 $runtime"
xcrun simctl bootstatus "$udid" -b
xcodebuild -project iosApp/BiliScript.xcodeproj -scheme BiliScript \
    -configuration Debug -destination "platform=iOS Simulator,id=$udid" \
    -derivedDataPath "$PWD/build/DerivedData" \
    -parallel-testing-enabled NO -resultBundlePath "$report/Reader.xcresult" \
    test 2>&1 | tee "$report/xcodebuild.log"
collect_results
sh gradlew "-PiosVerificationDevice=$udid" iosSimulatorArm64Test --rerun 2>&1 | tee "$report/kotlin-tests.log"
cp build/test-results/iosSimulatorArm64Test/TEST-*.xml "$report/"
python3 - "$report" <<'PY'
from pathlib import Path
from xml.etree import ElementTree
import json, sys

report = Path(sys.argv[1])
summary = json.loads((report / "summary.json").read_text())
if summary.get("passedTests") != 17 or summary.get("totalTestCount") != 17:
    sys.exit(f"17 项验收测试未全部通过，请检查 {report / 'summary.json'}")
cases = [test for xml in report.glob("TEST-*.xml") for test in ElementTree.parse(xml).iter("testcase")]
if len(cases) < 11 or any(test.find(tag) is not None for test in cases for tag in ("skipped", "error", "failure")):
    sys.exit(f"原生 Kotlin 验收未全部通过，请检查 {report / 'kotlin-tests.log'}")
print(f"Kotlin/Native 通过 {len(cases)} 项。")
images = [p for p in (report / "screenshots").rglob("*")
          if p.suffix.lower() in (".png", ".jpeg", ".jpg", ".heic") and p.stat().st_size]
if len(images) < 3:
    sys.exit(f"缺少验收截图，请检查 {report / 'Reader.xcresult'}")
app = Path("build/DerivedData/Build/Products/Debug-iphonesimulator/BiliScript.app")
resources = Path("build/compose-resources")
fonts = sorted(resources.rglob("*.ttf"))
if not {"katex_main_regular.ttf", "katex_math_italic.ttf"} <= {font.name for font in fonts}:
    sys.exit("缺少 KaTeX 字体，请检查 prepareAppleFonts 的输出。")
assets = [Path("sample") / name for name in (
    "biliscript-core.js", "rich-media.html", "rich-media.js",
    "compose_latex_license.txt", "provider_icons_license.txt", "logo.png",
    "reading-font.json", "MiSans-LICENSE.pdf", "sample-15.webp", "sample-20.webp",
    "about.json", "settings-search-index.json",
)]
expected = [(path, path) for path in assets] + [(font, font.relative_to("build")) for font in fonts]
for product in (app, app / "PlugIns/BiliScriptShare.appex"):
    for source, relative in expected:
        installed = product / relative
        if not source.is_file() or not source.stat().st_size or not installed.is_file():
            sys.exit(f"{product.name} 缺少 {relative}，请检查准备脚本和 Xcode 复制资源阶段。")
        if source.read_bytes() != installed.read_bytes():
            sys.exit(f"{product.name} 的 {relative} 与本次生成的资源不一致。")
    print(f"{product.name} 已校验 {len(fonts)} 个字体文件、渲染页面、脚本及许可声明。")
PY
echo "验收完成，测试结果和截图在 $report"
