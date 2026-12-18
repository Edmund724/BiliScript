"""Score browser observations against annotated text and estimated video timestamps."""

import json
import sys
from pathlib import Path
from math import ceil
from statistics import median
from time import perf_counter

from replay import (
    BASE,
    DATA,
    TRACKS,
    LOW,
    assemble,
    evaluate,
    extract,
    han,
    merge,
    read,
    reference,
)


VALIDATION = tuple("PQRSTUV")


def transcript(record, *, review=True):
    ticks = record["ticks"]
    area = record["area"]
    k = record["key"]
    folder = DATA / "validation" if k in VALIDATION else BASE
    count = read(folder / f"{k}.json")["frames"]
    if area.get("status", "hit") != "hit":
        if ticks:
            raise ValueError("未命中却存在扫描数据")
        return area["status"], []
    hz = 8 if record["mode"] in ("adaptive", "checked") else 4
    times = [tick["t"] for tick in ticks]
    if len(times) != count * hz // 4 or any(
        abs(t - i * 1e6 / hz) > 50000 for i, t in enumerate(times)
    ):
        raise ValueError(f"{k} 采集不完整")
    if record["mode"] == "full":
        det = [[a["box"] for a in row["lines"]] for row in ticks]
        return extract(
            dict(times=times, det=det, tiny=[row["lines"] for row in ticks]),
            "tiny",
            1,
            0,
            0.5,
            review=review,
        )
    observations = (
        (
            i,
            [(a["box"], a) for a in tick["lines"] if len(han(a["text"])) >= 2]
            if "lines" in tick
            else None,
        )
        for i, tick in enumerate(ticks)
    )
    return "hit", assemble(
        times, observations, area["h"], area["x"], 1, count / 4, review=review
    )


def aggregate(items):
    stats = {
        key: sum(row[key] for row in items.values())
        for key in ("total", "correct", "missing", "extra", "edits", "chars")
    }
    errors = sorted(x for row in items.values() for x in row["offsets"])
    if errors:
        stats.update(
            mae_ms=round(sum(errors) / len(errors), 2),
            p95_ms=errors[ceil(0.95 * len(errors)) - 1],
        )
    stats["errors"] = {k: row["errors"] for k, row in items.items() if row["errors"]}
    return stats


def summarize(directory, mode, trial, tracks, *, review=True):
    first_key, _ = tracks[0][0]
    validation = first_key in VALIDATION
    refs = reference(DATA / "validation" if validation else BASE)
    actual = {}
    counts = {}
    stages = []
    scores = {}
    gates = {}
    for clips in tracks:
        for key, _ in clips:
            r = read(directory / f"{trial}-{key}-{mode}.json")
            if r["mode"] != mode or r["key"] != key or r["trial"] != trial:
                raise ValueError("输入记录与文件名不符")
            start = perf_counter()
            gates[key], actual[key] = transcript(r, review=review)
            stages.append((perf_counter() - start) * 1000)
            for name, val in r["stats"].items():
                counts[name] = counts.get(name, 0) + val
            if key in ("a360", "b360"):
                refs[key] = refs[key[0].upper()]
            if key in ("R", "T"):
                refs[key] = refs["P"]
        scores[clips[0][0]] = evaluate(merge(refs, clips), merge(actual, clips))
    return dict(
        **aggregate(scores),
        **{key: round(val, 2) for key, val in counts.items()},
        gates=gates,
        assemblyMs=round(sum(stages), 2),
        segments=actual,
    )


def score(directory):
    files = [p.stem.split("-") for p in directory.glob("*-*-*.json")]
    if not files:
        raise ValueError("指定目录下无采样记录")
    trials = sorted({int(r) for r, _, _ in files})
    modes = sorted({mode for _, _, mode in files})
    keys = {key for _, key, _ in files}
    groups = {
        "main": TRACKS,
        "low": LOW,
        "fresh": [[("P", 0)], [("Q", 0)]],
        "holdout": [[("U", 0)], [("V", 0)]],
        "shift": [[("R", 0)]],
        "move": [[("T", 0)]],
    }
    covered = {"D", "S"}
    for tracks in groups.values():
        required = {k for clips in tracks for k, _ in clips}
        if required <= keys:
            covered.update(required)
    for key in sorted(keys - covered):
        groups[key] = [[(key, 0)]]
    results = {}
    for mode in modes:
        result = {}
        for label, tracks in groups.items():
            required = {k for clips in tracks for k, _ in clips}
            if required <= keys:
                result[label] = [summarize(directory, mode, r, tracks) for r in trials]
                if label == "main":
                    result["medianMs"] = median(v["elapsedMs"] for v in result[label])
                    result["originalVote"] = [
                        {
                            k: v
                            for k, v in summarize(
                                directory, mode, r, tracks, review=False
                            ).items()
                            if k in ("correct", "edits", "missing", "extra", "mae_ms")
                        }
                        for r in trials
                    ]
        for key, label in (("D", "game"), ("S", "slides")):
            if key not in keys:
                continue
            result[label] = []
            for r in trials:
                raw = read(directory / f"{r}-{key}-{mode}.json")
                status, rows = transcript(raw)
                result[label].append(
                    dict(status=status, lines=len(rows), **raw["stats"])
                )
        results[mode] = result
    return results


if __name__ == "__main__":
    print(json.dumps(score(Path(sys.argv[1])), ensure_ascii=False, indent=2))
