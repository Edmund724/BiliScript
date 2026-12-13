import { VAD_SAMPLE_RATE } from "@biliscript/core/asr/vad-segmenter";
import type { AudioDecodePort } from "@biliscript/core/ports/audio-decode";

declare function __audioOpen(urlsJson: string): Promise<void>;
declare function __audioRead(): Promise<void>;
declare function __audioTake(): Uint8Array;
declare function __audioClose(): void;

export const androidAudioDecode: AudioDecodePort = {
  targetSampleRate: VAD_SAMPLE_RATE,

  async *openAudioSource(source, isAborted) {
    if (source.kind !== "url") throw new Error("Android 解码需要视频音轨地址，请重新打开视频。");
    const { signal, urls } = source;
    signal?.throwIfAborted();
    const close = () => __audioClose();
    signal?.addEventListener("abort", close, { once: true });
    try {
      await __audioOpen(JSON.stringify(urls));
      while (!isAborted()) {
        await __audioRead();
        signal?.throwIfAborted();
        const segment = __audioTake();
        if (!segment.byteLength) return;
        yield { segment };
      }
    } finally {
      signal?.removeEventListener("abort", close);
      if (!signal?.aborted) __audioClose();
    }
  },

  createAudioDecoder({ targetSampleRate = VAD_SAMPLE_RATE, targetChannels = 1, signal } = {}) {
    if (targetSampleRate !== VAD_SAMPLE_RATE || targetChannels !== 1) {
      throw new Error("Android 转写只支持 16 kHz 单声道音频。");
    }
    return {
      async decode(bytes) {
        signal?.throwIfAborted();
        if (bytes.byteLength % 2) throw new Error("音轨采样数据不完整，请重新转写。");
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        const samples = new Float32Array(bytes.byteLength / 2);
        for (let i = 0; i < samples.length; i++) {
          samples[i] = view.getInt16(i * 2, true) / 32768;
        }
        return samples;
      },
      close() {}
    };
  }
};
