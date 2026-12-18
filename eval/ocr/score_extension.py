import json
import sys
from pathlib import Path
from statistics import mean, median

from replay import DATA, merge, norm, read, reference


def score_frames(report):
    groups = {}
    for row in report["results"]:
        runs = groups.setdefault(row["mode"], {})
        totals = runs.setdefault(row["round"], [0, 0, 0])
        totals[0] += row["ms"]
        totals[1] += row["receivedBytes"]
        totals[2] += row["missing"]
    return {
        mode: {
            "trials": len(runs),
            "medianMs": median(elapsed),
            "medianBytes": median(size),
            "missingSamples": sum(missing),
        }
        for mode, runs in groups.items()
        for elapsed, size, missing in [zip(*runs.values())]
    }


def score_subtitles(evidence):
    if evidence["video"] != "BV1mAam6tEL8":
        raise ValueError("该视频没有配套的人工标注")
    labels = reference() | reference(DATA / "validation")
    truth = merge(labels, [("B", 0), ("E", 32), ("G", 62), ("P", 92), ("U", 122)])
    actual = [line for line in evidence["lines"] if line["from"] < 30 or 32 <= line["from"] < 152]
    remaining = set(range(len(actual)))
    offsets = []
    missing = []
    for start, _, text in truth:
        matches = [
            i for i in remaining
            if abs(actual[i]["from"] - start) <= 0.25 and norm(actual[i]["text"]) == norm(text)
        ]
        if not matches:
            missing.append((start, text))
            continue
        i = min(matches, key=lambda n: abs(actual[n]["from"] - start))
        offsets.append(abs(actual[i]["from"] - start))
        remaining.remove(i)
    return {
        "elapsedMs": evidence["elapsed"], "mediaBytes": evidence["mediaBytes"],
        "lines": len(evidence["lines"]), "regions": evidence["regions"],
        "referenceLines": len(truth), "matched": len(offsets),
        "meanStartErrorMs": round(mean(offsets) * 1000, 2) if offsets else None,
        "missingOrDifferent": missing, "extraOrDifferent": [actual[i] for i in sorted(remaining)],
    }


if __name__ == "__main__":
    for filename in sys.argv[1:]:
        data = read(Path(filename))
        result = score_frames(data) if "results" in data else score_subtitles(data)
        print(json.dumps(result, ensure_ascii=False, indent=2))
