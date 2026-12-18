"""Run isolated Edge trials with the retained OCR laboratory's loopback server."""

import argparse
import json
import sys
from datetime import datetime
from pathlib import Path
from threading import Thread

from replay import DATA
from score_sampling import VALIDATION


def run(keys, rounds, modes):
    if not (DATA / "source" / "measure.py").is_file():
        sys.exit("缺少 OCR 实验环境，请按 eval/ocr/README.md 恢复本地采集脚本和样片")
    sys.path.insert(0, str(DATA / "source"))
    from measure import Serve, ThreadingHTTPServer, files, sync_playwright

    folder = DATA / "sampling" / datetime.now().strftime("%Y%m%d-%H%M%S")
    folder.mkdir(parents=True)
    print(folder, flush=True)
    for name in ("tiny.mjs", "sampling.mjs"):
        files[name] = Path(__file__).with_name(name)
    for key in keys:
        if key in VALIDATION:
            for suffix in (".json", ".h264pack"):
                files[key + suffix] = DATA / "validation" / (key + suffix)
    with ThreadingHTTPServer(("127.0.0.1", 0), Serve) as server, sync_playwright() as p:
        Thread(target=server.serve_forever, daemon=True).start()
        browser = p.chromium.launch(
            channel="msedge",
            headless=True,
            timeout=15000,
            args=["--mute-audio", "--disable-sync", "--disable-background-networking"],
        )
        try:
            page = browser.new_page()
            page.on("pageerror", lambda e: print(str(e)[:300], flush=True))
            page.goto(f"http://127.0.0.1:{server.server_port}/")
            page.evaluate("async()=>{globalThis.lab=await import('./sampling.mjs')}")
            for r in range(rounds):
                for i, key in enumerate(keys):
                    first = (i + r) % len(modes)
                    for mode in modes[first:] + modes[:first]:
                        data = page.evaluate(
                            "job=>lab.run(job)", dict(key=key, mode=mode)
                        )
                        data.update(version=browser.version, trial=r)
                        path = folder / f"{r}-{key}-{mode}.json"
                        path.write_text(
                            json.dumps(data, ensure_ascii=False), encoding="utf-8"
                        )
                        stats = data["stats"]
                        print(
                            r,
                            key,
                            mode,
                            round(stats["elapsedMs"]),
                            stats["detections"],
                            stats["recognitions"],
                            data["area"],
                            flush=True,
                        )
        finally:
            browser.close()
            server.shutdown()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--keys",
        nargs="+",
        choices=list("ABCDEFGH") + list(VALIDATION) + ["a360", "b360"],
        default=list("ABCDEFGH") + ["a360", "b360"],
    )
    parser.add_argument("--rounds", type=int, default=3)
    modes = ["full", "fixed", "adaptive", "checked"]
    parser.add_argument("--modes", nargs="+", choices=modes, default=modes)
    args = parser.parse_args()
    if (
        args.rounds < 1
        or len(set(args.keys)) != len(args.keys)
        or len(set(args.modes)) != len(args.modes)
    ):
        parser.error("轮数必须为正，样片和模式不能重复")
    run(args.keys, args.rounds, args.modes)
