function isMediaStreamLike(value: unknown): value is MediaStream {
  return (
    typeof value === "object" &&
    value !== null &&
    "getAudioTracks" in value &&
    typeof value.getAudioTracks === "function"
  );
}

export function capturePlayerStream(video: HTMLVideoElement): MediaStream | null {
  try {
    if (!("captureStream" in video) || typeof video.captureStream !== "function") {
      return null;
    }
    const stream: unknown = Reflect.apply(video.captureStream, video, []);
    return isMediaStreamLike(stream) ? stream : null;
  } catch {
    return null;
  }
}
