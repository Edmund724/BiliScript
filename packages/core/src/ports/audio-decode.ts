export type AudioSourceDescriptor =
  | {
      readonly kind: "url";
      readonly urls: readonly string[];
      readonly headers?: Readonly<Record<string, string>>;
      readonly mimeType?: string;
      readonly signal?: AbortSignal;
    }
  | {
      readonly kind: "chunks";
      readonly stream: AsyncIterable<Uint8Array>;
      readonly mimeType?: string;
    };

export interface AudioSourceChunk {
  readonly segment: Uint8Array;
  readonly index?: number;
  readonly durationMs?: number;
  readonly peak?: number;
}

export interface AudioDecodeOptions {
  readonly targetSampleRate?: number;
  readonly targetChannels?: number;
  readonly signal?: AbortSignal;
}

export interface AudioDecoderSession {
  decode(bytes: Uint8Array): Promise<Float32Array>;
  close(): void | Promise<void>;
}

export interface AudioDecodePort {
  readonly targetSampleRate: number;
  openAudioSource(
    source: AudioSourceDescriptor,
    isAborted: () => boolean
  ): AsyncIterableIterator<AudioSourceChunk>;
  createAudioDecoder(options?: AudioDecodeOptions): AudioDecoderSession | Promise<AudioDecoderSession>;
}
