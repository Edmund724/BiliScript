import { WorkerBlob } from "./winter-binary";

declare function __winterUrl(input: string, base: string): string | null;

type InitialFields = Record<string, string> | Iterable<readonly string[]>;

function* initialPairs(input: InitialFields): Generator<[string, string]> {
  const pairs = Symbol.iterator in Object(input) ? input as Iterable<readonly string[]> : Object.entries(input);
  for (const pair of pairs) {
    if (pair.length !== 2) throw new TypeError("需要名称和值");
    yield [String(pair[0]), String(pair[1])];
  }
}

class Fields<T> {
  protected pairs: [string, T][] = [];
  protected normalize(name: string) { return String(name); }
  protected changed() {}

  get size() { return this.pairs.length; }
  [Symbol.iterator]() { return this.entries(); }
  entries() { return this.pairs.values(); }
  *keys() { for (const [name] of this.pairs) yield name; }
  *values() { for (const [, value] of this.pairs) yield value; }
  forEach(callback: (value: T, key: string, parent: this) => void) {
    for (const [name, value] of this.pairs) callback(value, name, this);
  }
  get(name: string): T | null {
    const key = this.normalize(name);
    return this.pairs.find(pair => pair[0] === key)?.[1] ?? null;
  }
  getAll(name: string) {
    const key = this.normalize(name);
    return this.pairs.filter(pair => pair[0] === key).map(pair => pair[1]);
  }
  has(name: string, value?: T) {
    const key = this.normalize(name);
    return this.pairs.some(pair => pair[0] === key && (value === undefined || pair[1] === value));
  }
  delete(name: string, value?: T) {
    const key = this.normalize(name);
    this.pairs = this.pairs.filter(pair => pair[0] !== key || (value !== undefined && pair[1] !== value));
    this.changed();
  }
  append(name: string, value: T) {
    this.pairs.push([this.normalize(name), value]);
    this.changed();
  }
  set(name: string, value: T) {
    const key = this.normalize(name);
    const index = this.pairs.findIndex(pair => pair[0] === key);
    this.pairs = this.pairs.filter((pair, i) => pair[0] !== key || i === index);
    this.pairs[index < 0 ? this.pairs.length : index] = [key, value];
    this.changed();
  }
}

function formEncode(text: string) {
  return encodeURIComponent(text).replace(/%20/g, "+").replace(/[!'()~]/g, c => "%" + c.charCodeAt(0).toString(16).toUpperCase());
}

function formDecode(text: string) {
  const value = text.replace(/\+/g, " ");
  try {
    return decodeURIComponent(value);
  } catch {
    return value.replace(/(?:%[\da-f]{2})+/gi, encoded =>
      new TextDecoder("utf-8", { ignoreBOM: true }).decode(
        Uint8Array.from(encoded.slice(1).split("%"), hex => parseInt(hex, 16))
      ));
  }
}

class WorkerParams extends Fields<string> implements URLSearchParams {
  #update: (value: string) => void;

  constructor(input: InitialFields | string = "", update = (_query: string) => {}) {
    super();
    this.#update = update;
    if (typeof input === "string") this.load(input);
    else this.pairs = [...initialPairs(input)];
  }

  load(query: string) {
    this.pairs = [];
    for (const item of query.replace(/^\?/, "").split("&")) {
      if (!item) continue;
      const i = item.indexOf("=");
      this.pairs.push(i < 0 ? [formDecode(item), ""] : [formDecode(item.slice(0, i)), formDecode(item.slice(i + 1))]);
    }
  }
  protected override changed() { this.#update(this.toString()); }
  sort() {
    this.pairs.sort(([a], [b]) => a === b ? 0 : a < b ? -1 : 1);
    this.changed();
  }
  override toString() {
    return this.pairs.map(([k, v]) => formEncode(k) + "=" + formEncode(v)).join("&");
  }
}

type Parts = Pick<URL, "protocol" | "hostname" | "port" | "username" | "password" | "pathname" | "search" | "hash">;

function parse(input: string | URL, base?: string | URL): Parts {
  const raw = String(input);
  const parent = base === undefined ? "" : String(base);
  const scheme = /^[a-z][\w+.-]*:/i.test(raw) ? raw : parent;
  const websocket = /^wss?:/i.test(scheme);
  const normalize = (text: string) => text.replace(/^ws(s?):/i, "http$1:");
  const json = __winterUrl(normalize(raw), normalize(parent));
  if (!json) throw new TypeError("网址无效");
  const parts: Parts = JSON.parse(json);
  if (websocket) parts.protocol = parts.protocol.replace("http", "ws");
  return parts;
}

class WorkerURL implements URL {
  #parts: Parts;
  readonly searchParams: WorkerParams;

  constructor(input: string | URL, base?: string | URL) {
    this.#parts = parse(input, base);
    this.searchParams = new WorkerParams(this.search, query => { this.#parts.search = query ? "?" + query : ""; });
  }
  static canParse(input: string | URL, base?: string | URL) {
    try { parse(input, base); return true; }
    catch { return false; }
  }
  get protocol() { return this.#parts.protocol; }
  set protocol(value) { this.#parts.protocol = value.replace(/:?$/, ":"); }
  get username() { return this.#parts.username; }
  set username(value) { this.#parts.username = encodeURIComponent(value); }
  get password() { return this.#parts.password; }
  set password(value) { this.#parts.password = encodeURIComponent(value); }
  get port() { return this.#parts.port; }
  set port(value) { this.host = this.hostname + (value ? ":" + value : ""); }
  get hostname() { return this.#parts.hostname; }
  set hostname(value) { this.#parts.hostname = parse(this.protocol + "//" + value).hostname; }
  get host() { return this.hostname + (this.port ? ":" + this.port : ""); }
  set host(value) {
    const { hostname, port } = parse(this.protocol + "//" + value);
    Object.assign(this.#parts, { hostname, port });
  }
  get origin() { return this.protocol + "//" + this.host; }
  get pathname() { return this.#parts.pathname; }
  set pathname(value) {
    this.#parts.pathname = parse(this.origin + "/" + value.replace(/^\//, "").replace(/\?/g, "%3F").replace(/#/g, "%23")).pathname;
  }
  get search() { return this.#parts.search; }
  set search(value) {
    this.#parts.search = value ? parse(this.origin + "/?" + value.replace(/^\?/, "").replace(/#/g, "%23")).search : "";
    this.searchParams.load(this.search);
  }
  get hash() { return this.#parts.hash; }
  set hash(value) { this.#parts.hash = value ? "#" + value.replace(/^#/, "") : ""; }
  get href() {
    const user = this.username + (this.password ? ":" + this.password : "");
    return this.protocol + "//" + (user ? user + "@" : "") + this.host + this.pathname + this.search + this.hash;
  }
  set href(value: string) {
    this.#parts = parse(value);
    this.searchParams.load(this.search);
  }
  toJSON() { return this.href; }
  toString() { return this.href; }
}

class WorkerHeaders extends Fields<string> {
  constructor(input: InitialFields = {}) {
    super();
    for (const [name, value] of initialPairs(input)) this.append(name, value);
  }
  protected override normalize(name: string) {
    if (!/^[!#$%&'*+.^_\x60|~\w-]+$/.test(name)) throw new TypeError("请求头名称无效");
    return String(name).toLowerCase();
  }
  override set(name: string, value: string) {
    if (/[\0\r\n]/.test(value)) throw new TypeError("请求头值无效");
    super.set(name, String(value).trim());
  }
  override append(name: string, value: string) {
    const current = this.get(name);
    this.set(name, current === null ? value : current + ", " + String(value).trim());
  }
}

class WorkerFormData extends Fields<string | Blob> {
  #part(value: string | Blob, filename?: string) {
    if (!(value instanceof WorkerBlob)) return String(value);
    return Object.assign(value.slice(0, value.size, value.type), { name: filename ?? "blob" });
  }
  override set(name: string, value: string | Blob, filename?: string) {
    super.set(name, this.#part(value, filename));
  }
  override append(name: string, value: string | Blob, filename?: string) {
    super.append(name, this.#part(value, filename));
  }
}

export const fields = {
  URL: WorkerURL,
  URLSearchParams: WorkerParams,
  Headers: WorkerHeaders,
  FormData: WorkerFormData
};
