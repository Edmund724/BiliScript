"""Replay sampled video OCR records. No network, inference or external packages."""

import json
import re
import sys
import unicodedata
from collections import Counter
from pathlib import Path
from statistics import mean, median

DATA = Path(__file__).resolve().parents[1] / "out" / "ocr"
BASE = DATA / "baseline"
FPS = 4
TRACKS = [
    [("A", 0)],
    [("B", 0), ("E", 32), ("G", 62)],
    [("C", 0), ("F", 32), ("H", 62)],
]
LOW = [[("a360", 0)], [("b360", 0)]]


def read(path):
    return json.loads(path.read_text(encoding="utf-8"))


def norm(text):
    return "".join(
        c for c in unicodedata.normalize("NFKC", text).lower() if c.isalnum()
    )


def han(text):
    return "".join(re.findall(r"[\u3400-\u9fff]", text))


def distance(a, b):
    row = list(range(len(b) + 1))
    for i, x in enumerate(a):
        nxt = [i + 1]
        for j, y in enumerate(b):
            nxt.append(min(nxt[-1] + 1, row[j + 1] + 1, row[j] + (x != y)))
        row = nxt
    return row[-1]


def locate(frames, phase):
    n = len(frames)
    probe = [int(n * (j + phase) / 12) for j in range(12)]
    samples = [
        (i, box["cy"], han(line["text"]))
        for i in probe
        for box, line in frames[i]
        if len(han(line["text"])) >= 3
    ]
    if not samples:
        return "miss", None, probe

    def rank(y):
        near = [(i, s) for i, v, s in samples if abs(v - y) <= 38]
        points = {i for i, _ in near}
        return len({s for _, s in near}), len(points), max(points) - min(points)

    best = max((v for _, v, _ in samples), key=rank)
    texts, points, span = rank(best)
    status = "hit" if texts >= 3 and points >= 3 and span >= n / 4 else "uncertain"
    return status, best, probe


def extract(record, model, step, start, phase, *, review=False):
    times = record["times"]
    frames = [
        list(zip(boxes, lines, strict=True))
        for boxes, lines in zip(record["det"], record[model], strict=True)
    ]
    if (
        not times
        or len(times) != len(frames)
        or any(abs(t - i * 1e6 / FPS) > 50000 for i, t in enumerate(times))
    ):
        raise ValueError("帧数或时间戳不符合每秒 4 帧的回放输入")
    status, cy, probe = locate(frames, phase)
    if status != "hit":
        return status, []

    def select(i):
        return [
            (b, a)
            for b, a in frames[i]
            if len(han(a["text"])) >= 2 and abs(b["cy"] - cy) <= 48
        ]

    sample = [b for i in probe for b, _ in select(i)]
    height = median(b["h"] for b in sample)
    center = median(b["x"] + b["w"] / 2 for b in sample)
    observations = ((i, select(i)) for i in range(start, len(times), step))
    return status, assemble(
        times, observations, height, center, step, len(times) / FPS, review=review
    )


def assemble(times, observations, height, center, step, duration, *, review=False):
    groups = []
    ends = []
    for i, lines in observations:
        # A skipped frame extends the visible interval without adding an OCR vote.
        if lines is None:
            if ends and ends[-1] == i - step:
                ends[-1] = i
            continue
        if not lines:
            continue
        text = "\n".join(a["text"] for _, a in lines)
        key = han(text)
        stable = all(
            abs(b["h"] - height) <= 0.3 * height
            and abs(b["x"] + b["w"] / 2 - center) < 0.7 * height
            for b, _ in lines
        )
        confidence = mean(a["score"] for _, a in lines)
        if groups:
            _, prev, _, _, previous_stable = groups[-1][-1]
            edits = distance(prev, key)
            same = edits <= 0.25 * max(len(key), len(prev))
            if not (stable and previous_stable):
                same = same or key.startswith(prev) or prev.startswith(key)
                if review and i == ends[-1] + step and min(len(prev), len(key)) >= 6:
                    same = same or edits <= 2
            if not same or i - ends[-1] > 2 * step:
                groups.append([])
                ends.append(i)
        else:
            groups.append([])
            ends.append(i)
        groups[-1].append((i, key, text, confidence, stable))
        ends[-1] = i

    def boundary(i):
        if i < step:
            return 0
        if i >= len(times):
            return duration
        return (times[i - step] + times[i]) / 2e6

    result = []
    for group, end in zip(groups, ends, strict=True):
        choices = [g for g in group if g[4]] or group
        votes = Counter(norm(g[2]) for g in choices)
        support = Counter(g[1] for g in group)
        pick = max(choices, key=lambda g: (votes[norm(g[2])], support[g[1]], g[3]))
        if review:
            # Repeated overlap with a background label can dominate the raw vote.
            same_han = [g for g in choices if g[1] == pick[1]]
            best = max(same_han, key=lambda g: g[3])
            if best[3] > pick[3] + 0.03 and norm(pick[2]).startswith(norm(best[2])):
                pick = best
        result.append((boundary(group[0][0]), boundary(end + step), pick[2]))
    return result


def merge(windows, clips):
    merged = []
    for name, offset in clips:
        for a, b, s in windows[name]:
            if (
                merged
                and merged[-1][1] == offset + a
                and a == 0
                and norm(merged[-1][2]) == norm(s)
            ):
                merged[-1] = (merged[-1][0], offset + b, s)
            else:
                merged.append((offset + a, offset + b, s))
    return merged


def reference(folder=BASE):
    text = {}
    for line in (folder / "truth.tsv").read_text(encoding="utf-8").splitlines():
        k, _, _, s = line.split("\t")
        text.setdefault(k, []).append(s.replace("|", "\n"))
    return {
        k: [(a, b, s) for (a, b), s in zip(spans, text[k], strict=True)]
        for k, spans in read(folder / "boundaries.json").items()
    }


def evaluate(expected, actual):
    def overlap(a, b, x, y):
        return max(0, min(b, y) - max(a, x)) / (max(b, y) - min(a, x))

    def text(rows):
        return norm("".join(s for _, _, s in rows))

    matches = {}
    for a, b, s in actual:
        scores = [overlap(a, b, x, y) for x, y, _ in expected]
        best = max(scores)
        j = scores.index(best)
        if best >= 0.3 and (j not in matches or best > matches[j][0]):
            matches[j] = (best, a, b, s)
    errors, offsets = [], []
    for j, (x, y, z) in enumerate(expected):
        if j not in matches:
            errors.append((x, z, None))
            continue
        _, a, b, s = matches[j]
        if norm(z) != norm(s):
            errors.append((x, z, s))
        if x > 0:
            offsets.append(round(abs(a - x) * 1000))
        if y < expected[-1][1] or abs(y - b) > 0.0001:
            offsets.append(round(abs(b - y) * 1000))
    return dict(
        total=len(expected),
        correct=len(expected) - len(errors),
        missing=len(expected) - len(matches),
        extra=len(actual) - len(matches),
        edits=distance(text(expected), text(actual)),
        chars=len(text(expected)),
        errors=errors,
        offsets=offsets,
    )


def measure(records, model, tracks, step=1, start=0, phase=0.5):
    refs = reference()
    gates, output, details = {}, {}, {}
    for clips in tracks:
        for k, _ in clips:
            gates[k], output[k] = extract(records[k], model, step, start, phase)
            if k in ("a360", "b360"):
                refs[k] = refs[k[0].upper()]
        details[clips[0][0]] = evaluate(merge(refs, clips), merge(output, clips))
    stats = {
        key: sum(row[key] for row in details.values())
        for key in ("total", "correct", "missing", "extra", "edits", "chars")
    }
    offsets = [t for row in details.values() for t in row["offsets"]]
    stats["mae_ms"] = round(mean(offsets), 2) if offsets else None
    stats["errors"] = {k: r["errors"] for k, r in details.items() if r["errors"]}
    stats["gates"] = gates
    return stats


def compare(directory, variant, model):
    original = directory == BASE
    full = original or variant != "wider"
    clips = list("ABCEFGH") + (["D", "a360", "b360"] if full else [])
    prefix = "edge" if original else variant
    records = {k: read(directory / f"{prefix}-{k}.json") for k in clips}
    for k, record in records.items():
        if len(record["times"]) != read(BASE / f"{k}.json")["frames"]:
            raise ValueError(f"{prefix}-{k} 采样不完整，请检查解码输出")
    result = measure(records, model, TRACKS)
    result["seconds"] = round(
        sum(
            r["decodeMs"] + r["elapsed"]["det"] + r["elapsed"][model]
            for k, r in records.items()
            if k in "ABCEFGH"
        )
        / 1000,
        3,
    )
    if full:
        result["360p"] = measure(records, model, LOW)
        result["negative"] = [
            extract(records["D"], model, 1, 0, p)[0] for p in (0, 0.25, 0.5, 0.75)
        ]
    if variant == "tiny":
        result["intervals"] = {
            f"{FPS // step}fps": [
                measure(records, model, TRACKS, step, i) for i in range(step)
            ]
            for step in (1, 2, 4)
        }
        result["probe"] = {
            str(p): measure(records, model, TRACKS, phase=p)
            for p in (0, 0.25, 0.5, 0.75)
        }
    return result


if __name__ == "__main__":
    run = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else BASE
    variants = (
        {"tiny": "tiny", "small": "small", "cn": "cn"}
        if run == BASE
        else {"tiny": "tiny", "packed": "small", "wider": "tiny"}
    )
    try:
        result = {name: compare(run, name, model) for name, model in variants.items()}
    except FileNotFoundError as error:
        sys.exit(f"缺少评测文件 {error.filename}，请按 eval/ocr/README.md 恢复本地数据")
    print(json.dumps(result, ensure_ascii=False, indent=2))
