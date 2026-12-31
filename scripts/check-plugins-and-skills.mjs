import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { inflateRawSync } from "node:zlib";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MAX_ZIP_ENTRY_BYTES = 64 * 1024 * 1024;
const MAX_ZIP_TOTAL_BYTES = 128 * 1024 * 1024;
const UTF8_DECODER = new TextDecoder("utf-8", { fatal: true });

const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC32_TABLE[i] = c >>> 0;
}

export function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i++) {
    crc = CRC32_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function decodeUtf8Strict(buffer, label) {
  try {
    return UTF8_DECODER.decode(buffer);
  } catch {
    throw new Error(`${label} 不是合法 UTF-8 文本`);
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function deepEqual(a, b) {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    return a.every((item, idx) => deepEqual(item, b[idx]));
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const keysA = Object.keys(a);
    const keysB = Object.keys(b);
    if (keysA.length !== keysB.length) return false;
    return keysA.every((key) => Object.prototype.hasOwnProperty.call(b, key) && deepEqual(a[key], b[key]));
  }
  return false;
}

function resolveRef(rootSchema, ref) {
  if (typeof ref !== "string" || !ref.startsWith("#/")) {
    throw new Error(`不支持的 $ref 引用: ${String(ref)}`);
  }
  const parts = ref.slice(2).split("/").map((part) => part.replace(/~1/g, "/").replace(/~0/g, "~"));
  let current = rootSchema;
  for (const part of parts) {
    if (!isPlainObject(current) || !Object.prototype.hasOwnProperty.call(current, part)) {
      throw new Error(`无法解析 $ref: ${ref}`);
    }
    current = current[part];
  }
  return current;
}

function matchesType(value, expectedType) {
  switch (expectedType) {
    case "object":
      return isPlainObject(value);
    case "array":
      return Array.isArray(value);
    case "string":
      return typeof value === "string";
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    case "boolean":
      return typeof value === "boolean";
    case "null":
      return value === null;
    default:
      throw new Error(`不支持的 schema type: ${expectedType}`);
  }
}

function formatPropertyPath(basePath, key) {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(key) ? `${basePath}.${key}` : `${basePath}[${JSON.stringify(key)}]`;
}

export function validateSchema(value, schema, rootSchema = schema, jsonPath = "$", activeRefs = new Set()) {
  const errors = [];
  if (!isPlainObject(schema)) {
    return [{ path: jsonPath, message: "schema 节点必须为对象" }];
  }

  if (typeof schema.$ref === "string") {
    const refKey = `${jsonPath}::${schema.$ref}`;
    if (activeRefs.has(refKey)) {
      return [{ path: jsonPath, message: `检测到循环 $ref: ${schema.$ref}` }];
    }
    const nextRefs = new Set(activeRefs);
    nextRefs.add(refKey);
    const resolved = resolveRef(rootSchema, schema.$ref);
    errors.push(...validateSchema(value, resolved, rootSchema, jsonPath, nextRefs));
  }

  if (schema.const !== undefined && !deepEqual(value, schema.const)) {
    errors.push({ path: jsonPath, message: `值必须等于 ${JSON.stringify(schema.const)}` });
  }

  if (Array.isArray(schema.enum) && !schema.enum.some((candidate) => deepEqual(value, candidate))) {
    errors.push({ path: jsonPath, message: `值必须是以下枚举之一: ${schema.enum.map((v) => JSON.stringify(v)).join(", ")}` });
  }

  if (schema.type !== undefined) {
    const allowedTypes = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!allowedTypes.some((typeName) => matchesType(value, typeName))) {
      errors.push({ path: jsonPath, message: `类型不匹配，期望 ${allowedTypes.join("|")}` });
      return errors;
    }
  }

  if (typeof value === "string") {
    const charLength = [...value].length;
    if (typeof schema.minLength === "number" && charLength < schema.minLength) {
      errors.push({ path: jsonPath, message: `长度不能小于 ${schema.minLength}` });
    }
    if (typeof schema.maxLength === "number" && charLength > schema.maxLength) {
      errors.push({ path: jsonPath, message: `长度不能大于 ${schema.maxLength}` });
    }
    if (typeof schema.pattern === "string") {
      const regex = new RegExp(schema.pattern);
      if (!regex.test(value)) {
        errors.push({ path: jsonPath, message: `格式不匹配 pattern: ${schema.pattern}` });
      }
    }
  }

  if (Array.isArray(value)) {
    if (typeof schema.minItems === "number" && value.length < schema.minItems) {
      errors.push({ path: jsonPath, message: `数组元素数量不能少于 ${schema.minItems}` });
    }
    if (isPlainObject(schema.items)) {
      value.forEach((item, index) => {
        errors.push(...validateSchema(item, schema.items, rootSchema, `${jsonPath}[${index}]`, activeRefs));
      });
    }
  }

  if (isPlainObject(value)) {
    const properties = isPlainObject(schema.properties) ? schema.properties : {};
    if (Array.isArray(schema.required)) {
      for (const reqKey of schema.required) {
        if (!Object.prototype.hasOwnProperty.call(value, reqKey)) {
          errors.push({ path: formatPropertyPath(jsonPath, reqKey), message: "缺少必填字段" });
        }
      }
    }
    for (const [key, propValue] of Object.entries(value)) {
      const propPath = formatPropertyPath(jsonPath, key);
      if (Object.prototype.hasOwnProperty.call(properties, key)) {
        errors.push(...validateSchema(propValue, properties[key], rootSchema, propPath, activeRefs));
      } else if (schema.additionalProperties === false) {
        errors.push({ path: propPath, message: "不允许未声明字段" });
      } else if (isPlainObject(schema.additionalProperties)) {
        errors.push(...validateSchema(propValue, schema.additionalProperties, rootSchema, propPath, activeRefs));
      }
    }
  }

  return errors;
}

function unquoteDouble(raw, lineNo) {
  let out = "";
  for (let i = 1; i < raw.length - 1; i++) {
    const ch = raw[i];
    if (ch !== "\\") {
      out += ch;
      continue;
    }
    i++;
    if (i >= raw.length - 1) {
      throw new Error(`YAML 第 ${lineNo} 行存在未闭合转义`);
    }
    const esc = raw[i];
    if (esc === "n") out += "\n";
    else if (esc === "r") out += "\r";
    else if (esc === "t") out += "\t";
    else if (esc === "\\") out += "\\";
    else if (esc === "\"") out += "\"";
    else if (esc === "/") out += "/";
    else if (esc === "u") {
      const hex = raw.slice(i + 1, i + 5);
      if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
        throw new Error(`YAML 第 ${lineNo} 行存在非法 Unicode 转义`);
      }
      out += String.fromCharCode(parseInt(hex, 16));
      i += 4;
    } else {
      throw new Error(`YAML 第 ${lineNo} 行存在不支持的转义 \\${esc}`);
    }
  }
  return out;
}

function splitFlowItems(inner, lineNo) {
  const items = [];
  let start = 0;
  let quote = null;
  let escaped = false;
  let depth = 0;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (quote !== null) {
      if (quote === "\"" && escaped) {
        escaped = false;
      } else if (quote === "\"" && ch === "\\") {
        escaped = true;
      } else if (quote === "'" && ch === "'" && inner[i + 1] === "'") {
        i++;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === "\"" || ch === "'") {
      quote = ch;
    } else if (ch === "[" || ch === "{") {
      depth++;
    } else if (ch === "]" || ch === "}") {
      depth--;
      if (depth < 0) throw new Error(`YAML 第 ${lineNo} 行存在多余闭合括号`);
    } else if (ch === "," && depth === 0) {
      items.push(inner.slice(start, i).trim());
      start = i + 1;
    }
  }
  if (quote !== null) throw new Error(`YAML 第 ${lineNo} 行引号未闭合`);
  if (depth !== 0) throw new Error(`YAML 第 ${lineNo} 行括号未闭合`);
  const tail = inner.slice(start).trim();
  if (tail.length > 0) items.push(tail);
  return items;
}

function stripInlineComment(raw, lineNo) {
  let quote = null;
  let escaped = false;
  let depth = 0;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (quote !== null) {
      if (quote === "\"" && escaped) {
        escaped = false;
      } else if (quote === "\"" && ch === "\\") {
        escaped = true;
      } else if (quote === "'" && ch === "'" && raw[i + 1] === "'") {
        i++;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === "\"" || ch === "'") {
      quote = ch;
    } else if (ch === "[" || ch === "{") {
      depth++;
    } else if (ch === "]" || ch === "}") {
      depth--;
    } else if (ch === "#" && depth === 0 && (i === 0 || raw[i - 1] === " " || raw[i - 1] === "\t")) {
      return raw.slice(0, i).trimEnd();
    }
  }
  if (quote !== null) throw new Error(`YAML 第 ${lineNo} 行引号未闭合`);
  if (depth !== 0) throw new Error(`YAML 第 ${lineNo} 行括号未闭合`);
  return raw;
}

function parseYamlScalar(raw, lineNo) {
  const cleaned = stripInlineComment(raw.trim(), lineNo).trim();
  if (cleaned.length === 0) return "";
  if (cleaned.startsWith("\"")) {
    if (!cleaned.endsWith("\"") || cleaned.length < 2) {
      throw new Error(`YAML 第 ${lineNo} 行双引号字符串未闭合`);
    }
    return unquoteDouble(cleaned, lineNo);
  }
  if (cleaned.startsWith("'")) {
    if (!cleaned.endsWith("'") || cleaned.length < 2) {
      throw new Error(`YAML 第 ${lineNo} 行单引号字符串未闭合`);
    }
    return cleaned.slice(1, -1).replace(/''/g, "'");
  }
  if (cleaned.startsWith("[")) {
    if (!cleaned.endsWith("]")) {
      throw new Error(`YAML 第 ${lineNo} 行数组未闭合`);
    }
    const inner = cleaned.slice(1, -1).trim();
    if (inner.length === 0) return [];
    return splitFlowItems(inner, lineNo).map((item) => parseYamlScalar(item, lineNo));
  }
  if (cleaned.startsWith("{")) {
    if (!cleaned.endsWith("}")) {
      throw new Error(`YAML 第 ${lineNo} 行对象未闭合`);
    }
    const inner = cleaned.slice(1, -1).trim();
    const obj = {};
    if (inner.length === 0) return obj;
    for (const entry of splitFlowItems(inner, lineNo)) {
      const colonIdx = findMappingColon(entry, lineNo);
      if (colonIdx === -1) {
        throw new Error(`YAML 第 ${lineNo} 行流式对象缺少冒号`);
      }
      const key = parseMappingKey(entry.slice(0, colonIdx), lineNo);
      if (Object.prototype.hasOwnProperty.call(obj, key)) {
        throw new Error(`YAML 第 ${lineNo} 行存在重复键: ${key}`);
      }
      obj[key] = parseYamlScalar(entry.slice(colonIdx + 1), lineNo);
    }
    return obj;
  }
  if (cleaned === "true") return true;
  if (cleaned === "false") return false;
  if (cleaned === "null" || cleaned === "~") return null;
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(cleaned)) {
    return Number(cleaned);
  }
  return cleaned;
}

function findMappingColon(content, lineNo) {
  let quote = null;
  let escaped = false;
  for (let i = 0; i < content.length; i++) {
    const ch = content[i];
    if (quote !== null) {
      if (quote === "\"" && escaped) {
        escaped = false;
      } else if (quote === "\"" && ch === "\\") {
        escaped = true;
      } else if (quote === "'" && ch === "'" && content[i + 1] === "'") {
        i++;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === "\"" || ch === "'") {
      quote = ch;
    } else if (ch === ":") {
      const next = content[i + 1];
      if (next === undefined || next === " " || next === "\t") {
        return i;
      }
    }
  }
  if (quote !== null) {
    throw new Error(`YAML 第 ${lineNo} 行引号未闭合`);
  }
  return -1;
}

function parseMappingKey(rawKey, lineNo) {
  const trimmed = rawKey.trim();
  if (trimmed.length === 0) {
    throw new Error(`YAML 第 ${lineNo} 行存在空键名`);
  }
  if (trimmed.startsWith("\"") || trimmed.startsWith("'")) {
    return String(parseYamlScalar(trimmed, lineNo));
  }
  return trimmed;
}

function parseBlockScalar(lines, startIndex, parentIndent, indicator) {
  const style = indicator[0];
  const chomp = indicator.length > 1 ? indicator[1] : "";
  const collected = [];
  let blockIndent = null;
  let idx = startIndex;

  while (idx < lines.length) {
    const line = lines[idx];
    if (line.trimmed.length === 0) {
      collected.push({ empty: true, text: "" });
      idx++;
      continue;
    }
    if (line.indent <= parentIndent) break;
    if (blockIndent === null) {
      blockIndent = line.indent;
    } else if (line.indent < blockIndent) {
      throw new Error(`YAML 第 ${line.lineNo} 行块标量缩进不一致`);
    }
    collected.push({ empty: false, text: line.raw.slice(blockIndent) });
    idx++;
  }

  let end = collected.length;
  while (end > 0 && collected[end - 1].empty) end--;
  const core = collected.slice(0, end);
  let value = "";
  if (style === "|") {
    value = core.map((entry) => entry.text).join("\n");
  } else {
    const parts = [];
    for (let i = 0; i < core.length; i++) {
      if (core[i].empty) {
        parts.push("\n");
      } else {
        if (i > 0 && !core[i - 1].empty) parts.push(" ");
        parts.push(core[i].text);
      }
    }
    value = parts.join("");
  }
  if (chomp === "-") {
    return { value, nextIndex: idx };
  }
  if (chomp === "+") {
    const trailing = collected.length - end;
    return { value: value + "\n".repeat(trailing + (core.length > 0 ? 1 : 0)), nextIndex: idx };
  }
  return { value: value.length > 0 ? `${value}\n` : "", nextIndex: idx };
}

function parseYamlLines(text) {
  const rawLines = text.split("\n");
  const lines = [];
  for (let i = 0; i < rawLines.length; i++) {
    const raw = rawLines[i];
    const lineNo = i + 1;
    const match = raw.match(/^([ \t]*)/);
    const leading = match ? match[1] : "";
    if (leading.includes("\t")) {
      throw new Error(`YAML 第 ${lineNo} 行禁止使用制表符缩进`);
    }
    const trimmed = raw.trim();
    lines.push({
      raw,
      lineNo,
      indent: leading.length,
      trimmed,
      isIgnorable: trimmed.length === 0 || trimmed.startsWith("#")
    });
  }

  function skipIgnorable(idx) {
    while (idx < lines.length && lines[idx].isIgnorable) idx++;
    return idx;
  }

  function parseBlock(startIdx, expectedIndent) {
    const idx = skipIgnorable(startIdx);
    if (idx >= lines.length || lines[idx].indent < expectedIndent) {
      return { value: null, nextIndex: idx };
    }
    const first = lines[idx];
    if (first.indent !== expectedIndent) {
      throw new Error(`YAML 第 ${first.lineNo} 行缩进异常，期望 ${expectedIndent} 个空格`);
    }
    if (first.trimmed === "-" || first.trimmed.startsWith("- ")) {
      return parseSequence(idx, expectedIndent);
    }
    return parseMapping(idx, expectedIndent);
  }

  function parseSequence(startIdx, seqIndent) {
    const items = [];
    let idx = startIdx;
    while (idx < lines.length) {
      idx = skipIgnorable(idx);
      if (idx >= lines.length) break;
      const line = lines[idx];
      if (line.indent < seqIndent) break;
      if (line.indent > seqIndent) {
        throw new Error(`YAML 第 ${line.lineNo} 行列表缩进不一致`);
      }
      if (!(line.trimmed === "-" || line.trimmed.startsWith("- "))) {
        throw new Error(`YAML 第 ${line.lineNo} 行期望列表项 "- "`);
      }
      const rest = line.trimmed.slice(1).trim();
      idx++;
      if (rest.length === 0) {
        const nextIdx = skipIgnorable(idx);
        if (nextIdx >= lines.length || lines[nextIdx].indent <= seqIndent) {
          items.push(null);
          idx = nextIdx;
        } else {
          const child = parseBlock(nextIdx, lines[nextIdx].indent);
          items.push(child.value);
          idx = child.nextIndex;
        }
        continue;
      }
      if (/^[|>][+-]?$/.test(rest)) {
        const block = parseBlockScalar(lines, idx, seqIndent, rest);
        items.push(block.value);
        idx = block.nextIndex;
        continue;
      }
      const colonIdx = findMappingColon(rest, line.lineNo);
      if (colonIdx !== -1 && !rest.startsWith("\"") && !rest.startsWith("'") && !rest.startsWith("{") && !rest.startsWith("[")) {
        const key = parseMappingKey(rest.slice(0, colonIdx), line.lineNo);
        const valRaw = rest.slice(colonIdx + 1).trim();
        const obj = {};
        if (valRaw.length === 0) {
          const nextIdx = skipIgnorable(idx);
          if (nextIdx < lines.length && lines[nextIdx].indent > seqIndent) {
            const child = parseBlock(nextIdx, lines[nextIdx].indent);
            obj[key] = child.value;
            idx = child.nextIndex;
          } else {
            obj[key] = null;
          }
        } else if (/^[|>][+-]?$/.test(valRaw)) {
          const block = parseBlockScalar(lines, idx, seqIndent + 2, valRaw);
          obj[key] = block.value;
          idx = block.nextIndex;
        } else {
          obj[key] = parseYamlScalar(valRaw, line.lineNo);
        }
        const nextIdx = skipIgnorable(idx);
        if (nextIdx < lines.length && lines[nextIdx].indent > seqIndent) {
          const extra = parseMapping(nextIdx, lines[nextIdx].indent);
          for (const [extraKey, extraVal] of Object.entries(extra.value)) {
            if (Object.prototype.hasOwnProperty.call(obj, extraKey)) {
              throw new Error(`YAML 第 ${lines[nextIdx].lineNo} 行存在重复键: ${extraKey}`);
            }
            obj[extraKey] = extraVal;
          }
          idx = extra.nextIndex;
        }
        items.push(obj);
      } else {
        items.push(parseYamlScalar(rest, line.lineNo));
      }
    }
    return { value: items, nextIndex: idx };
  }

  function parseMapping(startIdx, mapIndent) {
    const obj = {};
    let idx = startIdx;
    while (idx < lines.length) {
      idx = skipIgnorable(idx);
      if (idx >= lines.length) break;
      const line = lines[idx];
      if (line.indent < mapIndent) break;
      if (line.indent > mapIndent) {
        throw new Error(`YAML 第 ${line.lineNo} 行缩进不一致`);
      }
      const colonIdx = findMappingColon(line.trimmed, line.lineNo);
      if (colonIdx === -1) {
        throw new Error(`YAML 第 ${line.lineNo} 行缺少冒号分隔符`);
      }
      const key = parseMappingKey(line.trimmed.slice(0, colonIdx), line.lineNo);
      if (Object.prototype.hasOwnProperty.call(obj, key)) {
        throw new Error(`YAML 第 ${line.lineNo} 行存在重复键: ${key}`);
      }
      const valRaw = line.trimmed.slice(colonIdx + 1).trim();
      idx++;
      if (valRaw.length === 0) {
        const nextIdx = skipIgnorable(idx);
        if (nextIdx < lines.length && lines[nextIdx].indent > mapIndent) {
          const child = parseBlock(nextIdx, lines[nextIdx].indent);
          obj[key] = child.value;
          idx = child.nextIndex;
        } else {
          obj[key] = null;
        }
        continue;
      }
      if (/^[|>][+-]?$/.test(valRaw)) {
        const block = parseBlockScalar(lines, idx, mapIndent, valRaw);
        obj[key] = block.value;
        idx = block.nextIndex;
        continue;
      }
      obj[key] = parseYamlScalar(valRaw, line.lineNo);
      const nextIdx = skipIgnorable(idx);
      if (nextIdx < lines.length && lines[nextIdx].indent > mapIndent) {
        throw new Error(`YAML 第 ${lines[nextIdx].lineNo} 行存在意外缩进`);
      }
    }
    return { value: obj, nextIndex: idx };
  }

  const firstIdx = skipIgnorable(0);
  if (firstIdx >= lines.length) {
    return {};
  }
  const result = parseBlock(firstIdx, lines[firstIdx].indent);
  const trailingIdx = skipIgnorable(result.nextIndex);
  if (trailingIdx < lines.length) {
    throw new Error(`YAML 第 ${lines[trailingIdx].lineNo} 行存在无法解析的内容`);
  }
  return result.value;
}

export function parseFrontmatter(markdown) {
  const normalized = markdown.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (!/^---[ \t]*\n/.test(normalized)) {
    throw new Error("缺少顶部 YAML frontmatter（必须以 --- 开头）");
  }
  const firstNewline = normalized.indexOf("\n");
  const rest = normalized.slice(firstNewline + 1);
  const lines = rest.split("\n");
  let closeLineIndex = -1;
  for (let i = 0; i < lines.length; i++) {
    if (/^---[ \t]*$/.test(lines[i])) {
      closeLineIndex = i;
      break;
    }
  }
  if (closeLineIndex === -1) {
    throw new Error("YAML frontmatter 未闭合（缺少结束 ---）");
  }
  const yamlText = lines.slice(0, closeLineIndex).join("\n");
  const body = lines.slice(closeLineIndex + 1).join("\n");
  const data = parseYamlLines(yamlText);
  if (!isPlainObject(data)) {
    throw new Error("YAML frontmatter 顶层必须为键值映射");
  }
  return { data, body };
}

function normalizeArchivePath(rawName) {
  if (rawName.includes("\0")) {
    throw new Error(`归档路径含空字符: ${JSON.stringify(rawName)}`);
  }
  if (rawName.includes("\\")) {
    throw new Error(`归档路径含非法反斜杠: ${rawName}`);
  }
  if (rawName.startsWith("/") || /^[A-Za-z]:/.test(rawName)) {
    throw new Error(`归档路径禁止为绝对路径: ${rawName}`);
  }
  const isDir = rawName.endsWith("/");
  const segments = [];
  for (const part of rawName.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      throw new Error(`归档路径含非法穿越段 ..: ${rawName}`);
    }
    segments.push(part);
  }
  return { normalized: segments.join("/"), isDir };
}

function validateRelativeResourcePath(rawRef, label) {
  if (typeof rawRef !== "string" || rawRef.length === 0) {
    throw new Error(`${label} 必须为非空字符串`);
  }
  if (rawRef.includes("\0")) {
    throw new Error(`${label} 含空字符`);
  }
  if (rawRef.includes("\\")) {
    throw new Error(`${label} 含非法反斜杠: ${rawRef}`);
  }
  if (rawRef.startsWith("/") || /^[A-Za-z]:/.test(rawRef)) {
    throw new Error(`${label} 禁止为绝对路径: ${rawRef}`);
  }
  const segments = [];
  for (const part of rawRef.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      throw new Error(`${label} 含非法路径穿越: ${rawRef}`);
    }
    segments.push(part);
  }
  if (segments.length === 0) {
    throw new Error(`${label} 规范化后为空路径: ${rawRef}`);
  }
  return segments.join("/");
}

export function readZipEntries(buffer) {
  if (!Buffer.isBuffer(buffer)) {
    throw new Error("zip 输入必须为 Buffer");
  }
  if (buffer.length < 22) {
    throw new Error("zip 文件过短，缺少 EOCD 记录");
  }
  const minOffset = Math.max(0, buffer.length - 65557);
  let eocdOffset = -1;
  for (let i = buffer.length - 22; i >= minOffset; i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      const commentLen = buffer.readUInt16LE(i + 20);
      if (i + 22 + commentLen === buffer.length) {
        eocdOffset = i;
        break;
      }
    }
  }
  if (eocdOffset === -1) {
    throw new Error("未找到合法的 zip EOCD 签名");
  }

  const diskNo = buffer.readUInt16LE(eocdOffset + 4);
  const cdDisk = buffer.readUInt16LE(eocdOffset + 6);
  const entriesOnDisk = buffer.readUInt16LE(eocdOffset + 8);
  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const cdSize = buffer.readUInt32LE(eocdOffset + 12);
  const cdOffset = buffer.readUInt32LE(eocdOffset + 16);

  if (diskNo !== 0 || cdDisk !== 0 || entriesOnDisk !== totalEntries) {
    throw new Error("不支持分卷 zip 文件");
  }
  if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new Error("不支持 ZIP64 格式");
  }
  if (cdOffset > eocdOffset || cdOffset + cdSize > eocdOffset) {
    throw new Error("zip Central Directory 偏移越界");
  }

  const files = new Map();
  const seenNormalized = new Set();
  let totalUncompressedBytes = 0;
  let offset = cdOffset;

  for (let i = 0; i < totalEntries; i++) {
    if (offset + 46 > cdOffset + cdSize) {
      throw new Error(`zip Central Directory 第 ${i} 项头部越界`);
    }
    if (buffer.readUInt32LE(offset) !== 0x02014b50) {
      throw new Error(`zip Central Directory 第 ${i} 项签名非法`);
    }
    const flags = buffer.readUInt16LE(offset + 8);
    const method = buffer.readUInt16LE(offset + 10);
    const expectedCrc = buffer.readUInt32LE(offset + 16);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const uncompressedSize = buffer.readUInt32LE(offset + 24);
    const nameLen = buffer.readUInt16LE(offset + 28);
    const extraLen = buffer.readUInt16LE(offset + 30);
    const commentLen = buffer.readUInt16LE(offset + 32);
    const localHeaderOffset = buffer.readUInt32LE(offset + 42);

    const recordEnd = offset + 46 + nameLen + extraLen + commentLen;
    if (recordEnd > cdOffset + cdSize) {
      throw new Error(`zip Central Directory 第 ${i} 项变长字段越界`);
    }
    if ((flags & 0x01) !== 0) {
      throw new Error(`zip 第 ${i} 项已加密，暂不支持`);
    }
    const rawName = decodeUtf8Strict(buffer.subarray(offset + 46, offset + 46 + nameLen), `zip 第 ${i} 项文件名`);
    const { normalized, isDir } = normalizeArchivePath(rawName);
    offset = recordEnd;

    if (isDir && normalized.length === 0) continue;
    if (!isDir) {
      if (normalized.length === 0) {
        throw new Error(`zip 第 ${i} 项文件名为空`);
      }
      if (seenNormalized.has(normalized)) {
        throw new Error(`zip 含重复规范化路径: ${normalized}`);
      }
      seenNormalized.add(normalized);
    }

    if (localHeaderOffset + 30 > cdOffset) {
      throw new Error(`zip Local File Header 偏移越界: ${rawName}`);
    }
    if (buffer.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      throw new Error(`zip Local File Header 签名非法: ${rawName}`);
    }
    const lfhFlags = buffer.readUInt16LE(localHeaderOffset + 6);
    const lfhMethod = buffer.readUInt16LE(localHeaderOffset + 8);
    const lfhCrc = buffer.readUInt32LE(localHeaderOffset + 14);
    const lfhCompressedSize = buffer.readUInt32LE(localHeaderOffset + 18);
    const lfhUncompressedSize = buffer.readUInt32LE(localHeaderOffset + 22);
    const lfhNameLen = buffer.readUInt16LE(localHeaderOffset + 26);
    const lfhExtraLen = buffer.readUInt16LE(localHeaderOffset + 28);

    if (lfhMethod !== method) {
      throw new Error(`zip 压缩方法不一致: ${rawName}`);
    }
    if ((lfhFlags & 0x08) === 0 && (lfhCrc !== expectedCrc || lfhCompressedSize !== compressedSize || lfhUncompressedSize !== uncompressedSize)) {
      throw new Error(`zip Local File Header 与 Central Directory 元数据不一致: ${rawName}`);
    }

    const dataStart = localHeaderOffset + 30 + lfhNameLen + lfhExtraLen;
    if (dataStart > cdOffset || dataStart + compressedSize > cdOffset) {
      throw new Error(`zip 数据区越界: ${rawName}`);
    }
    if (uncompressedSize > MAX_ZIP_ENTRY_BYTES) {
      throw new Error(`zip 条目解压大小超出上限: ${rawName}`);
    }
    totalUncompressedBytes += uncompressedSize;
    if (totalUncompressedBytes > MAX_ZIP_TOTAL_BYTES) {
      throw new Error(`zip 累计解压大小超出上限 (${MAX_ZIP_TOTAL_BYTES} B): ${rawName}`);
    }

    if (isDir) continue;
    const compressed = buffer.subarray(dataStart, dataStart + compressedSize);
    let content;
    if (method === 0) {
      if (compressedSize !== uncompressedSize) {
        throw new Error(`zip stored 条目大小不一致: ${rawName}`);
      }
      content = Buffer.from(compressed);
    } else if (method === 8) {
      try {
        content = inflateRawSync(compressed, { maxOutputLength: Math.max(uncompressedSize, 1) });
      } catch (err) {
        throw new Error(`zip deflate 解压失败 (${rawName}): ${err instanceof Error ? err.message : String(err)}`);
      }
    } else {
      throw new Error(`zip 不支持的压缩方法 ${method}: ${rawName}`);
    }

    if (content.length !== uncompressedSize) {
      throw new Error(`zip 解压大小校验失败 (${rawName}): 期望 ${uncompressedSize}，实际 ${content.length}`);
    }
    const actualCrc = crc32(content);
    if (actualCrc !== expectedCrc) {
      throw new Error(`zip CRC32 校验失败 (${rawName}): 期望 ${expectedCrc.toString(16)}，实际 ${actualCrc.toString(16)}`);
    }
    files.set(normalized, content);
  }

  if (offset !== cdOffset + cdSize) {
    throw new Error("zip Central Directory 总长度与声明不符");
  }
  return files;
}

function extractScriptReferences(body) {
  const refs = new Set();
  const re = /(?:(?<![A-Za-z0-9_>])\/|(?:\.\.[\\/])+)?scripts[\\/][A-Za-z0-9_./\\-]+/g;
  let match = re.exec(body);
  while (match !== null) {
    const start = match.index;
    const raw = match[0];
    const linePrefix = body.slice(Math.max(0, body.lastIndexOf("\n", start - 1) + 1), start);
    const isRemoteUrl = /https?:\/\/[^\s"'`<>()]*$/.test(linePrefix);
    const parentMatch = /([A-Za-z0-9_.-]+)[\\/]$/.exec(linePrefix);
    const parentSegment = parentMatch ? parentMatch[1] : null;
    const isSubPath =
      parentSegment !== null &&
      parentSegment !== "." &&
      parentSegment !== ".." &&
      !raw.startsWith("/") &&
      !raw.startsWith("..");
    if (!isRemoteUrl && !isSubPath) {
      const cleaned = raw.endsWith(".") && !raw.endsWith("..") ? raw.slice(0, -1) : raw;
      refs.add(cleaned);
    }
    match = re.exec(body);
  }
  return [...refs];
}

function isInsideRoot(rootDir, targetPath) {
  const rel = path.relative(rootDir, targetPath);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function validateSkillContent(skillName, skillLabel, rawBuffer, skillSchema, scriptExists) {
  const errors = [];
  let markdown;
  try {
    markdown = decodeUtf8Strict(rawBuffer, skillLabel);
  } catch (err) {
    errors.push({ target: skillLabel, path: "SKILL.md", message: err.message });
    return errors;
  }

  let parsed;
  try {
    parsed = parseFrontmatter(markdown);
  } catch (err) {
    errors.push({ target: skillLabel, path: "SKILL.md", message: err.message });
    return errors;
  }

  const schemaErrors = validateSchema(parsed.data, skillSchema, skillSchema, "$");
  for (const err of schemaErrors) {
    errors.push({ target: skillLabel, path: err.path, message: `frontmatter 校验失败: ${err.message}` });
  }

  if (typeof parsed.data.name === "string" && parsed.data.name !== skillName) {
    errors.push({
      target: skillLabel,
      path: "$.name",
      message: `frontmatter.name (${parsed.data.name}) 与目录名 (${skillName}) 不一致`
    });
  }

  const refs = extractScriptReferences(parsed.body);
  for (const ref of refs) {
    let normalized;
    try {
      normalized = validateRelativeResourcePath(ref, `脚本引用 ${ref}`);
    } catch (err) {
      errors.push({ target: skillLabel, path: ref, message: err.message });
      continue;
    }
    const check = scriptExists(normalized);
    if (!check.ok) {
      errors.push({ target: skillLabel, path: ref, message: check.message });
    }
  }
  return errors;
}

function validateSkillDir(skillDir, skillName, skillSchema) {
  const skillLabel = `skill:${skillName}`;
  const skillMdPath = path.join(skillDir, "SKILL.md");
  if (!fs.existsSync(skillMdPath) || !fs.statSync(skillMdPath).isFile()) {
    return [{ target: skillLabel, path: skillMdPath, message: "缺少 SKILL.md 文件" }];
  }
  const rawBuffer = fs.readFileSync(skillMdPath);
  const realRoot = fs.realpathSync(skillDir);
  return validateSkillContent(skillName, skillLabel, rawBuffer, skillSchema, (normalized) => {
    const resolved = path.resolve(skillDir, normalized);
    if (!isInsideRoot(path.resolve(skillDir), resolved)) {
      return { ok: false, message: `脚本引用越界出 skill 目录: ${normalized}` };
    }
    if (!fs.existsSync(resolved)) {
      return { ok: false, message: `引用的脚本不存在: ${normalized}` };
    }
    const realTarget = fs.realpathSync(resolved);
    if (!isInsideRoot(realRoot, realTarget)) {
      return { ok: false, message: `脚本真实路径越界出 skill 目录: ${normalized}` };
    }
    if (!fs.statSync(realTarget).isFile()) {
      return { ok: false, message: `引用的脚本不是文件: ${normalized}` };
    }
    return { ok: true };
  });
}

function collectDirectoryFiles(
  rootDir,
  currentDir = rootDir,
  files = new Map(),
  realRoot = fs.realpathSync(rootDir),
  activeAncestors = new Set([realRoot])
) {
  const entries = fs.readdirSync(currentDir, { withFileTypes: true });
  for (const entry of entries) {
    const absPath = path.join(currentDir, entry.name);
    const relPath = path.relative(rootDir, absPath).split(path.sep).join("/");
    if (entry.isSymbolicLink()) {
      const realTarget = fs.realpathSync(absPath);
      if (!isInsideRoot(realRoot, realTarget)) {
        throw new Error(`插件目录含越界符号链接: ${relPath}`);
      }
      if (fs.statSync(realTarget).isDirectory()) {
        if (activeAncestors.has(realTarget)) {
          throw new Error(`插件目录含循环符号链接: ${relPath}`);
        }
        const nextAncestors = new Set(activeAncestors);
        nextAncestors.add(realTarget);
        collectDirectoryFiles(rootDir, absPath, files, realRoot, nextAncestors);
      } else {
        files.set(relPath, fs.readFileSync(realTarget));
      }
      continue;
    }
    if (entry.isDirectory()) {
      const realDir = fs.realpathSync(absPath);
      const nextAncestors = new Set(activeAncestors);
      nextAncestors.add(realDir);
      collectDirectoryFiles(rootDir, absPath, files, realRoot, nextAncestors);
    } else if (entry.isFile()) {
      files.set(relPath, fs.readFileSync(absPath));
    }
  }
  return files;
}

function validatePluginEntries(pluginLabel, entries, pluginSchema, skillSchema) {
  const errors = [];
  const manifestBuf = entries.get("plugin.json");
  if (!manifestBuf) {
    errors.push({ target: pluginLabel, path: "plugin.json", message: "缺少 plugin.json" });
  } else {
    let manifest;
    try {
      const text = decodeUtf8Strict(manifestBuf, `${pluginLabel}/plugin.json`);
      manifest = JSON.parse(text);
    } catch (err) {
      errors.push({ target: pluginLabel, path: "plugin.json", message: `plugin.json 解析失败: ${err.message}` });
    }
    if (manifest !== undefined) {
      const schemaErrors = validateSchema(manifest, pluginSchema, pluginSchema, "$");
      for (const err of schemaErrors) {
        errors.push({ target: pluginLabel, path: `plugin.json:${err.path}`, message: err.message });
      }
      const openaiInterface =
        isPlainObject(manifest) &&
        isPlainObject(manifest.extensions) &&
        isPlainObject(manifest.extensions["com.openai"]) &&
        isPlainObject(manifest.extensions["com.openai"].interface)
          ? manifest.extensions["com.openai"].interface
          : null;
      if (openaiInterface) {
        for (const field of ["logo", "composerIcon"]) {
          if (typeof openaiInterface[field] === "string") {
            try {
              const normalizedAsset = validateRelativeResourcePath(openaiInterface[field], `interface.${field}`);
              if (!entries.has(normalizedAsset)) {
                errors.push({
                  target: pluginLabel,
                  path: `plugin.json:$.extensions["com.openai"].interface.${field}`,
                  message: `引用的资源文件不存在于包内: ${openaiInterface[field]}`
                });
              }
            } catch (err) {
              errors.push({
                target: pluginLabel,
                path: `plugin.json:$.extensions["com.openai"].interface.${field}`,
                message: err.message
              });
            }
          }
        }
      }
    }
  }

  if (!entries.has("LICENSE")) {
    errors.push({ target: pluginLabel, path: "LICENSE", message: "缺少 LICENSE 文件" });
  }

  for (const [entryPath, content] of entries.entries()) {
    const match = entryPath.match(/^skills\/([^/]+)\/SKILL\.md$/);
    if (!match) continue;
    const skillName = match[1];
    const nestedLabel = `${pluginLabel}:skills/${skillName}`;
    const skillPrefix = `skills/${skillName}/`;
    const skillErrors = validateSkillContent(skillName, nestedLabel, content, skillSchema, (normalized) => {
      const target = `${skillPrefix}${normalized}`;
      if (!entries.has(target)) {
        return { ok: false, message: `包内缺少引用脚本: ${target}` };
      }
      return { ok: true };
    });
    errors.push(...skillErrors);
  }
  return errors;
}

export function validateAll({ skillsDir, pluginsDir, schemasDir }) {
  const skillSchemaPath = path.join(schemasDir, "skill.schema.json");
  const pluginSchemaPath = path.join(schemasDir, "plugin.schema.json");
  const skillSchema = JSON.parse(fs.readFileSync(skillSchemaPath, "utf8"));
  const pluginSchema = JSON.parse(fs.readFileSync(pluginSchemaPath, "utf8"));

  const errors = [];
  let skillCount = 0;
  let pluginCount = 0;

  if (!fs.existsSync(skillsDir) || !fs.statSync(skillsDir).isDirectory()) {
    errors.push({ target: "skills-dir", path: skillsDir, message: "skills 目录不存在" });
  } else {
    const skillEntries = fs.readdirSync(skillsDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of skillEntries) {
      if (!entry.isDirectory()) continue;
      skillCount++;
      const skillDir = path.join(skillsDir, entry.name);
      errors.push(...validateSkillDir(skillDir, entry.name, skillSchema));
    }
  }

  if (!fs.existsSync(pluginsDir) || !fs.statSync(pluginsDir).isDirectory()) {
    errors.push({ target: "plugins-dir", path: pluginsDir, message: "plugins 目录不存在" });
  } else {
    const pluginEntries = fs.readdirSync(pluginsDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of pluginEntries) {
      const fullPath = path.join(pluginsDir, entry.name);
      if (entry.isFile() && entry.name.endsWith(".zip")) {
        pluginCount++;
        const pluginLabel = `plugin:${entry.name}`;
        try {
          const zipEntries = readZipEntries(fs.readFileSync(fullPath));
          errors.push(...validatePluginEntries(pluginLabel, zipEntries, pluginSchema, skillSchema));
        } catch (err) {
          errors.push({ target: pluginLabel, path: fullPath, message: err.message });
        }
      } else if (entry.isDirectory()) {
        pluginCount++;
        const pluginLabel = `plugin:${entry.name}`;
        try {
          const dirEntries = collectDirectoryFiles(fullPath);
          errors.push(...validatePluginEntries(pluginLabel, dirEntries, pluginSchema, skillSchema));
        } catch (err) {
          errors.push({ target: pluginLabel, path: fullPath, message: err.message });
        }
      }
    }
  }

  return { ok: errors.length === 0, skillCount, pluginCount, errors };
}

function parseCliArgs(argv) {
  const options = {
    skillsDir: path.join(REPO_ROOT, "skills"),
    pluginsDir: path.join(REPO_ROOT, "plugins"),
    schemasDir: path.join(REPO_ROOT, "schemas")
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--skills-dir" || arg === "--plugins-dir" || arg === "--schemas-dir") {
      const value = argv[i + 1];
      if (!value || value.startsWith("--")) {
        throw new Error(`参数 ${arg} 缺少目录路径`);
      }
      i++;
      if (arg === "--skills-dir") options.skillsDir = path.resolve(value);
      else if (arg === "--plugins-dir") options.pluginsDir = path.resolve(value);
      else options.schemasDir = path.resolve(value);
    } else {
      throw new Error(`未知参数: ${arg}`);
    }
  }
  return options;
}

function main() {
  let options;
  try {
    options = parseCliArgs(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`[ERROR] cli: ${err.message}\n`);
    process.exitCode = 1;
    return;
  }

  let result;
  try {
    result = validateAll(options);
  } catch (err) {
    process.stderr.write(`[ERROR] runner: ${err.message}\n`);
    process.exitCode = 1;
    return;
  }

  if (!result.ok) {
    for (const err of result.errors) {
      process.stderr.write(`[ERROR] ${err.target} (${err.path}): ${err.message}\n`);
    }
    process.stderr.write(`FAILED: ${result.errors.length} error(s) across ${result.skillCount} skill(s) and ${result.pluginCount} plugin(s).\n`);
    process.exitCode = 1;
    return;
  }

  process.stdout.write(`OK: validated ${result.skillCount} skill(s) and ${result.pluginCount} plugin(s).\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
