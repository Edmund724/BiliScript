function allocateWav(dataSize: number, sampleRate: number) {
  const numChannels = 1;
  const bitsPerSample = 16;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;

  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  writeAscii(view, 0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(view, 8, "WAVE");

  writeAscii(view, 12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);

  writeAscii(view, 36, "data");
  view.setUint32(40, dataSize, true);
  return buffer;
}

export function encodePcm16WavBytes(monoPcm16Le: Uint8Array, sampleRate: number): Uint8Array<ArrayBuffer> {
  const buffer = allocateWav(monoPcm16Le.byteLength, sampleRate);
  new Uint8Array(buffer, 44).set(monoPcm16Le);
  return new Uint8Array(buffer);
}

export function encodeWavBytes(monoFloat32: Float32Array, sampleRate = 16000): Uint8Array<ArrayBuffer> {
  const sampleCount = monoFloat32.length;
  const buffer = allocateWav(sampleCount * Int16Array.BYTES_PER_ELEMENT, sampleRate);
  const pcmView = new DataView(buffer, 44);
  for (let i = 0; i < sampleCount; i++) {
    const q = Math.round((monoFloat32[i] ?? 0) * 32768);
    pcmView.setInt16(i * 2, q > 32767 ? 32767 : q < -32768 ? -32768 : q, true);
  }

  return new Uint8Array(buffer);
}

function writeAscii(view: DataView, offset: number, str: string): void {
  for (let i = 0; i < str.length; i++) {
    view.setUint8(offset + i, str.charCodeAt(i));
  }
}
