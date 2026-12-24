import json
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parent.parent
OUTPUT = ROOT / "plugins/biliscript.zip"
SKILL = "skills/biliscript/SKILL.md"
ICON = "assets/biliscript-logo.svg"
DESCRIPTION = "用户提供 BV 号、av 号或 B 站普通投稿链接，要求提取公开字幕、总结视频、回答内容问题或定位时间点时使用。"
MANIFEST = {
    "$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
    "name": "biliscript",
    "version": "0.1.1",
    "description": "按 BV 号、av 号或视频链接读取 B 站公开字幕，提供带时间戳的摘要和问答。",
    "author": {"name": "Edmund724"},
    "repository": "https://github.com/Edmund724/BiliScript",
    "license": "LicenseRef-MITNC-1.0",
    "extensions": {
        "com.openai": {
            "interface": {
                "displayName": "BiliScript",
                "shortDescription": "免登录读取 B 站公开字幕",
                "longDescription": "用 BV 号、av 号或视频链接提取公开字幕，按时间点总结和问答。支持指定分 P 和字幕语言。读取结果取决于当前环境能否访问 B 站接口和字幕文件。访问受限时可上传字幕文件继续。",
                "developerName": "Edmund724",
                "category": "Education & Research",
                "logo": f"./{ICON}",
                "composerIcon": f"./{ICON}",
                "defaultPrompt": [
                    "请总结这个 B 站视频，并为每条要点标出时间。",
                    "请提取这个视频的中文字幕，保留逐句时间戳。",
                ],
            }
        }
    },
}


def public_skill():
    source = (ROOT / SKILL).read_text(encoding="utf-8")
    _, heading, rest = source.partition("\n## 直接读取 B 站公开字幕\n")
    body, end, _ = rest.partition("\n## 扩展工作流\n")
    if not heading or not end or not body.strip() or "\n## " in body:
        raise SystemExit(f"请检查 {SKILL}，无法单独提取公开字幕读取步骤")
    return f"""---
name: {MANIFEST["name"]}
description: {DESCRIPTION}
---

# BiliScript

仅处理 B 站普通投稿的公开字幕。缺少视频编号或链接时请用户提供。无需登录或安装软件。
{heading}
{body.strip()}
"""


def main():
    files = {
        "plugin.json": json.dumps(MANIFEST, ensure_ascii=False, indent=2) + "\n",
        SKILL: public_skill(),
        ICON: (ROOT / ICON).read_text(encoding="utf-8"),
        "LICENSE": (ROOT / "LICENSE").read_text(encoding="utf-8"),
    }
    OUTPUT.parent.mkdir(exist_ok=True)
    with ZipFile(OUTPUT, "w") as archive:
        for path, contents in files.items():
            entry = ZipInfo(path)
            entry.create_system = 3
            entry.external_attr = 0o100644 << 16
            archive.writestr(entry, contents, compress_type=ZIP_DEFLATED)
    print(OUTPUT)


if __name__ == "__main__":
    main()
