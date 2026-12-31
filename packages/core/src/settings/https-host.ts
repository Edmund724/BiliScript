export function extractHttpsHost(baseUrl: unknown): string {
  const raw = String(baseUrl || "").trim();
  if (!raw) return "";
  try {
    const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`;
    const url = new URL(withScheme);
    if (url.protocol !== "https:") return "";
    if (url.port && url.port !== "443") return "";
    return url.hostname.toLowerCase();
  } catch {
    return "";
  }
}
