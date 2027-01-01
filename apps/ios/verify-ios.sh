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
xcrun --sdk macosx swiftc -target arm64-apple-macosx13.0 iosApp/TransferEnvelope.swift \
    src/iosTest/swift/TransferEnvelopeSmoke.swift -o "$report/transfer-smoke"
"$report/transfer-smoke" | tee "$report/transfer-smoke.log"
xcrun --sdk macosx swiftc -target arm64-apple-macosx13.0 iosApp/ConfigurationCommit.swift \
    src/iosTest/swift/ConfigurationCommitSmoke.swift -o "$report/configuration-smoke"
"$report/configuration-smoke" | tee "$report/configuration-smoke.log"
xcrun --sdk macosx swiftc -target arm64-apple-macosx13.0 iosApp/ProgressiveMediaSource.swift \
    src/iosTest/swift/VideoFrameSmoke.swift -o "$report/video-frame-smoke"
"$report/video-frame-smoke" | tee "$report/video-frame-smoke.log"
xcrun simctl list -j > "$report/devices-before.json"
read -r phone tablet runtime < <(python3 - "$report/devices-before.json" <<'PY'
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
for runtime in sorted(available, key=lambda item: version(item["version"]), reverse=True):
    types = runtime["supportedDeviceTypes"]
    def first(prefix):
        return next((item["identifier"] for item in types if item["name"].startswith(prefix)), None)
    phone, tablet = first("iPhone"), first("iPad")
    if phone and tablet:
        print(phone, tablet, runtime["identifier"])
        break
else:
    sys.exit(f"请通过 Xcode 安装同时支持 iPhone、iPad 的 iOS {target} 或更新的模拟器运行时。")
PY
)

udid=
output="$report"
collected=0
test_status=0
collect_results() {
    local status=0
    collected=1
    xcrun xcresulttool get test-results summary --path "$output/Reader.xcresult" > "$output/summary.json" || status=1
    xcrun xcresulttool export attachments --path "$output/Reader.xcresult" --output-path "$output/screenshots" || status=1
    return "$status"
}

remove_device() {
    [[ -n "$udid" ]] || return 0
    xcrun simctl shutdown "$udid" >/dev/null 2>&1 || true
    if ! xcrun simctl delete "$udid"; then
        echo "专用模拟器 $udid 未能删除，请检查占用。" >&2
        return 1
    fi
    udid=
}

cleanup() {
    local status=$?
    trap - EXIT
    trap '' HUP INT TERM
    set +e
    remove_device || status=1
    xcrun simctl list -j > "$report/devices-after.json"
    if [[ "$collected" == 0 && -d "$output/Reader.xcresult" ]]; then
        collect_results || echo "测试报告未完整生成，请检查 $output/xcodebuild.log" >&2
    fi
    exit "$status"
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

run_ui_tests() {
    local device=$1
    output=$2
    shift 2
    collected=0
    mkdir -p "$output"
    udid=$(xcrun simctl create "BiliScript-$$" "$device" "$runtime")
    echo "本次专用模拟器 $udid，设备 $device，运行时 $runtime"
    xcrun simctl bootstatus "$udid" -b
    xcodebuild -project iosApp/BiliScript.xcodeproj -scheme BiliScript \
        -configuration Debug -destination "platform=iOS Simulator,id=$udid" \
        -derivedDataPath "$PWD/build/DerivedData" \
        -parallel-testing-enabled NO -collect-test-diagnostics never \
        -resultBundlePath "$output/Reader.xcresult" \
        "$@" 2>&1 | tee "$output/xcodebuild.log" || test_status=$?
    collect_results
}

run_ui_tests "$phone" "$report" test
if sh gradlew "-PiosVerificationDevice=$udid" iosSimulatorArm64Test --rerun 2>&1 | tee "$report/kotlin-tests.log"; then
    cp build/test-results/iosSimulatorArm64Test/TEST-*.xml "$report/"
else
    test_status=$?
fi
remove_device
run_ui_tests "$tablet" "$report/ipad" test-without-building \
    -only-testing:BiliScriptUITests/ReaderTests/testWideReaderRetainsContextAcrossRotationAndBackground
if [[ "$test_status" != 0 ]]; then
    echo "Apple 测试未全部通过，请检查 $report 中的日志和测试报告。" >&2
    exit "$test_status"
fi
python3 - "$report" <<'PY'
from pathlib import Path
from xml.etree import ElementTree
import json, plistlib, sys

report = Path(sys.argv[1])
for folder, count, minimum in ((report, 41, 43), (report / "ipad", 1, 3)):
    summary = json.loads((folder / "summary.json").read_text())
    if summary.get("passedTests") != count or summary.get("totalTestCount") != count:
        sys.exit(f"{count} 项验收测试未全部通过，请检查 {folder / 'summary.json'}")
    images = [p for p in (folder / "screenshots").rglob("*")
              if p.suffix.lower() in (".png", ".jpeg", ".jpg", ".heic") and p.stat().st_size]
    if len(images) < minimum:
        sys.exit(f"缺少验收截图，请检查 {folder / 'Reader.xcresult'}")
    print(f"{folder.name} 通过 {count} 项，已保存 {len(images)} 张截图。")
cases = [test for xml in report.glob("TEST-*.xml") for test in ElementTree.parse(xml).iter("testcase")]
if len(cases) < 30 or any(test.find(tag) is not None for test in cases for tag in ("skipped", "error", "failure")):
    sys.exit(f"原生 Kotlin 验收未全部通过，请检查 {report / 'kotlin-tests.log'}")
print(f"Kotlin/Native 通过 {len(cases)} 项。")
app = Path("build/DerivedData/Build/Products/Debug-iphonesimulator/BiliScript.app")
resources = Path("build/compose-resources")
fonts = sorted(resources.rglob("*.ttf"))
if not {"katex_main_regular.ttf", "katex_math_italic.ttf"} <= {font.name for font in fonts}:
    sys.exit("缺少 KaTeX 字体，请检查 prepareAppleFonts 的输出。")
assets = [Path("sample") / name for name in (
    "biliscript-core.js",
    "compose_latex_license.txt", "provider_icons_license.txt", "third-party-notices.txt", "logo.png",
    "reading-font.json", "MiSans-LICENSE.pdf", "sample-15.webp", "sample-20.webp",
    "about.json", "settings-search-index.json",
    "meta.json", "bundles.json", "bodies.json", "search-expectations.json",
)]
expected = [(path, path) for path in assets] + [(font, font.relative_to("build")) for font in fonts]
for product in (app, app / "PlugIns/BiliScriptShare.appex"):
    metadata = plistlib.loads((product / "Info.plist").read_bytes())
    if product == app:
        if not all(metadata.get(key) for key in ("NSMicrophoneUsageDescription", "NSCameraUsageDescription", "BiliAccountGroup")):
            sys.exit("主应用缺少录音、相机权限说明或账号访问组。")
        if metadata["BiliAccountGroup"] == metadata.get("ModelGroup"):
            sys.exit("主应用账号访问组不能与模型访问组共用。")
    elif any(key in metadata for key in ("NSMicrophoneUsageDescription", "NSCameraUsageDescription", "BiliAccountGroup")):
        sys.exit("分享扩展不应声明主应用的录音、相机和账号能力。")
    if not {1, 2} <= set(metadata.get("UIDeviceFamily", [])):
        sys.exit(f"{product.name} 未同时支持 iPhone 和 iPad，请检查构建目标。")
    if any((product / "sample").glob("rich-media.*")):
        sys.exit(f"{product.name} 含有图表沙箱资源，请清理构建产物。")
    for source, relative in expected:
        installed = product / relative
        if not source.is_file() or not source.stat().st_size or not installed.is_file():
            sys.exit(f"{product.name} 缺少 {relative}，请检查准备脚本和 Xcode 复制资源阶段。")
        if source.read_bytes() != installed.read_bytes():
            sys.exit(f"{product.name} 的 {relative} 与本次生成的资源不一致。")
    print(f"{product.name} 已校验 {len(fonts)} 个字体文件、worker 及许可声明。")
PY
echo "验收完成，测试结果和截图在 $report"
