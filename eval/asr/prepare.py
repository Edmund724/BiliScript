import hashlib
import io
import json
import re
import wave
from concurrent.futures import ThreadPoolExecutor
from http.client import IncompleteRead
from pathlib import Path
from urllib.request import urlopen


REVISION = "2724409d538167445e43ebf846990319f12a1cbf"
SOURCE = f"https://huggingface.co/datasets/shenyunhang/AISHELL-1/resolve/{REVISION}/data_aishell"
OUT = Path(__file__).resolve().parents[1] / "audio" / "aishell-1"
SPEAKERS = (*range(764, 771), *range(901, 909), *range(912, 917))


def fetch(path):
    cache = OUT / Path(path).name
    if cache.exists():
        return cache.read_bytes()
    for attempt in range(3):
        try:
            with urlopen(f"{SOURCE}/{path}", timeout=45) as response:
                data = response.read()
            cache.write_bytes(data)
            return data
        except (IncompleteRead, OSError) as error:
            if attempt == 2:
                raise RuntimeError(f"无法下载 {path}，请检查网络后重试") from error


def select():
    transcripts = fetch("transcript/aishell_transcript_v0.8.txt").decode("utf-8")
    speakers = {f"S{speaker:04d}": {} for speaker in SPEAKERS}
    for line in transcripts.splitlines():
        key, *words = line.split()
        speaker = key[6:11]
        if speaker not in speakers:
            continue
        if not re.fullmatch(r"BAC009S\d{4}W\d{4}", key) or not words or key in speakers[speaker]:
            raise ValueError(f"标注无效或重复：{key}")
        speakers[speaker][key] = "".join(words)
    if sum(map(len, speakers.values())) != 7176:
        raise ValueError("AISHELL-1 测试分区条数异常，请核对标注版本")
    for speaker, entries in speakers.items():
        for key in sorted(entries, key=lambda key: hashlib.sha256(key.encode()).digest())[:5]:
            yield speaker, key, entries[key]


def read_clip(item):
    speaker, key, text = item
    data = fetch(f"wav/test/{speaker}/{key}.wav")
    with wave.open(io.BytesIO(data)) as audio:
        if audio.getparams()[:3] != (1, 2, 16000):
            raise ValueError(f"{key} 必须是单声道 16 kHz PCM16")
        samples = audio.getnframes()
        pcm = audio.readframes(samples)
        if not samples or len(pcm) != samples * 2:
            raise ValueError(f"{key} 音频不完整")
    return dict(speaker=speaker, id=key, text=text, samples=samples), pcm


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    labels = []
    audio = bytearray()
    with ThreadPoolExecutor(max_workers=4) as pool:
        jobs = [pool.submit(read_clip, item) for item in select()]
    for job in jobs:
        label, pcm = job.result()
        labels.append(label)
        audio.extend(pcm)
    reference = json.dumps(labels, ensure_ascii=False, separators=(",", ":")).encode()
    digest = hashlib.sha256(reference + audio).hexdigest()
    (OUT / "reference.json").write_bytes(reference)
    (OUT / "speech.pcm").write_bytes(audio)
    print(f"{len(labels)} 条，{len(audio) / 32000:.2f} 秒，SHA-256 {digest}")


if __name__ == "__main__":
    main()
