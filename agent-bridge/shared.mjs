export function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function createAbortError(signal) {
  const reason = signal?.reason;
  if (reason instanceof Error) {
    reason.aborted = true;
    return reason;
  }
  const error = new Error(typeof reason === "string" && reason ? reason : "请求已取消");
  error.name = "AbortError";
  error.aborted = true;
  return error;
}
