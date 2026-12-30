package com.biliscript.mobile.core

import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

internal const val TEXT_ATTACHMENT_MAX_COUNT = 4
internal const val TEXT_ATTACHMENT_MAX_BYTES = 200 * 1024

private val officePdfExtRegex = Regex("""\.(?:pdf|docx?|xlsx?|pptx?|od[tsp]|rtf)$""")
private val binaryExtRegex = Regex(
    """\.(?:zip|rar|7z|tar|gz|tgz|bz2|xz|zst|lz4|exe|dll|so|dylib|bin|dat|dmg|iso|img|msi|apk|ipa|jar|war|class|py[co]|wasm|o|obj|a|lib|mp[34]|wav|flac|ogg|m4[av]|aac|opus|wma|mkv|avi|mov|webm|flv|wmv|ttf|otf|woff2?|eot|ico|icns|psd|ai|sketch|fig|sqlite3?|db|mdb|parquet|arrow|pb|onnx|pth?|ckpt|safetensors|gguf)$"""
)
private val officePdfMimeRegex = Regex(
    """^(?:application/(?:pdf|msword|vnd\.ms-(?:excel|powerpoint)|rtf)|text/rtf)$|^application/vnd\.(?:openxmlformats-officedocument|oasis\.opendocument)\."""
)
private val binaryMimeRegex = Regex(
    """^(?:audio|video|font)/|^application/(?:zip|x-zip-compressed|x-rar-compressed|vnd\.rar|x-7z-compressed|gzip|x-gzip|x-tar|x-bzip2|x-xz|wasm|java-archive|x-msdownload|x-executable|x-mach-binary|x-elf|vnd\.sqlite3|x-sqlite3)$"""
)
private val pdfMagic = byteArrayOf(0x25, 0x50, 0x44, 0x46, 0x2D)
private val binaryMagics: List<ByteArray> = listOf(
    "504b0304", "504b0506", "1f8b", "377abcaf271c", "7f454c46", "0061736d",
    "89504e470d0a1a0a", "ffd8ff", "47494638", "d0cf11e0a1b11ae1", "53514c69746520666f726d6174203300"
).map { hex ->
    ByteArray(hex.length / 2) { index -> hex.substring(index * 2, index * 2 + 2).toInt(16).toByte() }
}
private val extMimeMap: Map<String, String> = buildMap {
    val raw =
        "md,markdown,mdx=t/markdown;json,jsonc=a/json;jsonl=a/x-ndjson;yaml,yml=t/yaml;toml=t/toml;csv=t/csv;tsv=t/tab-separated-values;xml=a/xml;html,htm=t/html;css=t/css;js,mjs,cjs=t/javascript;jsx=t/jsx;ts,mts,cts=t/typescript;tsx=t/tsx;py=t/x-python;go=t/x-go;rs=t/x-rust;java=t/x-java-source;kt,kts=t/x-kotlin;sh=t/x-shellscript;sql=a/sql;diff,patch=t/x-diff;vtt=t/vtt;svg=image/svg+xml"
    for (pair in raw.split(';')) {
        val (exts, mimeRaw) = pair.split('=', limit = 2)
        val mime = when {
            mimeRaw.startsWith("t/") -> "text/${mimeRaw.substring(2)}"
            mimeRaw.startsWith("a/") -> "application/${mimeRaw.substring(2)}"
            else -> mimeRaw
        }
        for (ext in exts.split(',')) put(ext, mime)
    }
}
private val attachmentNameNoiseRegex = Regex("""[\r\n\u0000]+""")
private val attachmentCrlfRegex = Regex("""\r\n?""")

internal data class DecodedTextAttachment(
    val name: String,
    val mime: String,
    val content: String,
    val byteLength: Int
)

private fun sanitizeTextAttachmentName(rawName: String): String {
    val base = rawName.replace(attachmentNameNoiseRegex, " ").trim()
    if (base.isEmpty()) return "untitled.txt"
    return if (base.length > 180) "${base.substring(0, 177)}..." else base
}

private fun extractExt(fileName: String): String {
    val clean = fileName.trim().lowercase()
    val slash = maxOf(clean.lastIndexOf('/'), clean.lastIndexOf('\\'))
    val base = clean.substring(slash + 1)
    val dot = base.lastIndexOf('.')
    return if (dot > 0) base.substring(dot) else ""
}

private fun stripMime(rawMime: String): String =
    rawMime.substringBefore(';').trim().lowercase()

private fun normalizeTextAttachmentMime(fileName: String, rawMime: String): String {
    val cleanMime = stripMime(rawMime)
    if (cleanMime.isNotEmpty() &&
        cleanMime != "application/octet-stream" &&
        (cleanMime.startsWith("text/") || cleanMime.startsWith("application/") || cleanMime == "image/svg+xml")
    ) {
        return cleanMime
    }
    val ext = extractExt(fileName).removePrefix(".")
    return if (ext.isNotEmpty()) extMimeMap[ext] ?: "text/plain" else "text/plain"
}

private fun startsWithMagic(bytes: ByteArray, magic: ByteArray): Boolean {
    if (bytes.size < magic.size) return false
    for (i in magic.indices) {
        if (bytes[i] != magic[i]) return false
    }
    return true
}

private fun detectUnsupportedBinary(fileName: String, rawMime: String, bytes: ByteArray): String? {
    val ext = extractExt(fileName)
    val mime = stripMime(rawMime)
    if (officePdfExtRegex.containsMatchIn(ext) || officePdfMimeRegex.containsMatchIn(mime)) {
        return "unsupported-office-pdf"
    }
    if (binaryExtRegex.containsMatchIn(ext) ||
        binaryMimeRegex.containsMatchIn(mime) ||
        (mime.startsWith("image/") && mime != "image/svg+xml")
    ) {
        return "binary"
    }
    if (bytes.isEmpty()) return null
    if (startsWithMagic(bytes, pdfMagic)) return "unsupported-office-pdf"
    if (binaryMagics.any { startsWithMagic(bytes, it) }) return "binary"
    if (bytes.size >= 2) {
        val b0 = bytes[0].toInt() and 0xFF
        val b1 = bytes[1].toInt() and 0xFF
        if ((b0 == 0xFF && b1 == 0xFE) || (b0 == 0xFE && b1 == 0xFF)) return "binary"
    }
    val limit = minOf(bytes.size, 8192)
    var bad = 0
    for (i in 0 until limit) {
        val b = bytes[i].toInt() and 0xFF
        if (b == 0) return "binary"
        if (b < 0x20 && b != 9 && b != 10 && b != 13 && b != 12 && b != 8 && b != 27) bad++
    }
    return if (limit > 0 && bad.toDouble() / limit > 0.01) "binary" else null
}

private fun rejectMessage(fileName: String, reason: String): String {
    val label = if (fileName.trim().isNotEmpty()) "「${sanitizeTextAttachmentName(fileName)}」" else "该文件"
    return when (reason) {
        "too-many" -> "一条消息最多 $TEXT_ATTACHMENT_MAX_COUNT 个文本附件"
        "too-large" -> "${label}超过 ${TEXT_ATTACHMENT_MAX_BYTES / 1024} KB 上限，无法添加"
        "empty" -> "${label}为空文件，无法添加"
        "unsupported-office-pdf" -> "暂不支持 PDF 或 Office 文档${label}，请转为纯文本或 Markdown 后添加"
        "binary" -> "不支持二进制文件${label}，仅支持 UTF-8 纯文本、代码、日志等文本文件"
        "invalid-utf8" -> "${label}不是有效的 UTF-8 纯文本文件，请转换编码后重试"
        else -> "读取文件${label}失败，请重试"
    }
}

internal fun decodeUtf8TextAttachment(
    fileName: String,
    rawMime: String,
    bytes: ByteArray,
    existingCount: Int = 0
): Result<DecodedTextAttachment> {
    if (existingCount >= TEXT_ATTACHMENT_MAX_COUNT) {
        return Result.failure(IllegalArgumentException(rejectMessage(fileName, "too-many")))
    }
    val name = sanitizeTextAttachmentName(fileName)
    if (bytes.isEmpty()) {
        return Result.failure(IllegalArgumentException(rejectMessage(name, "empty")))
    }
    if (bytes.size > TEXT_ATTACHMENT_MAX_BYTES) {
        return Result.failure(IllegalArgumentException(rejectMessage(name, "too-large")))
    }
    val binaryKind = detectUnsupportedBinary(name, rawMime, bytes)
    if (binaryKind != null) {
        return Result.failure(IllegalArgumentException(rejectMessage(name, binaryKind)))
    }
    val decoded = try {
        bytes.decodeToString(throwOnInvalidSequence = true)
    } catch (_: CharacterCodingException) {
        return Result.failure(IllegalArgumentException(rejectMessage(name, "invalid-utf8")))
    }
    val text = decoded.replace(attachmentCrlfRegex, "\n")
    if (text.isEmpty()) {
        return Result.failure(IllegalArgumentException(rejectMessage(name, "empty")))
    }
    return Result.success(
        DecodedTextAttachment(
            name = name,
            mime = normalizeTextAttachmentMime(name, rawMime),
            content = text,
            byteLength = bytes.size
        )
    )
}

internal fun readTextAttachmentJson(
    fileName: String,
    rawMime: String,
    bytes: ByteArray,
    existingCount: Int = 0
): String = decodeUtf8TextAttachment(fileName, rawMime, bytes, existingCount).fold(
    onSuccess = { part ->
        buildJsonObject {
            put("name", part.name)
            put("mime", part.mime)
            put("content", part.content)
            put("byteLength", part.byteLength)
        }.toString()
    },
    onFailure = { err ->
        buildJsonObject { put("error", err.message ?: "无法解析文本附件，请检查文件后重试。") }.toString()
    }
)
