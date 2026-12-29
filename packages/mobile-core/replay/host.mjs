let serial = 0;

function decode(bytes, _fatal, stream) {
  let end = bytes.length;
  if (stream && end) {
    let start = end - 1;
    while (start && (bytes[start] & 192) === 128) start--;
    const first = bytes[start];
    const length = first < 128 ? 1 : first < 224 ? 2 : first < 240 ? 3 : 4;
    if (start + length > end) end = start;
  }
  const escaped = Array.from(bytes.subarray(0, end), byte => "%" + byte.toString(16).padStart(2, "0"));
  return JSON.stringify([decodeURIComponent(escaped.join("")), bytes.length - end]);
}

function encode(text) {
  return Uint8Array.from(encodeURIComponent(text).replace(/%([a-f\d]{2})/gi,
    (_, hex) => String.fromCharCode(parseInt(hex, 16))), char => char.charCodeAt(0));
}

function url(input, base) {
  const absolute = input.startsWith("//") ? "https:" + input : input.startsWith("/") ? base.replace(/^(https?:\/\/[^/]+).*$/, "$1") + input : input;
  const parts = /^(https?:)\/\/([^/:?#]+)(?::(\d+))?([^?#]*)(\?[^#]*)?(#.*)?$/.exec(absolute);
  if (!parts) return null;
  const [, protocol, hostname, port = "", path, search = "", hash = ""] = parts;
  return JSON.stringify({ protocol, hostname, port, pathname: path || "/", search, hash, username: "", password: "" });
}

Object.assign(globalThis, {
  __winterEncode: encode,
  __winterDecode: decode,
  __winterUuid: () => "00000000-0000-4000-8000-" + String(++serial).padStart(12, "0")
});
globalThis.__winterUrl ??= url;

export function checkIdle() {
  __bsStorage.assertIdle();
}
