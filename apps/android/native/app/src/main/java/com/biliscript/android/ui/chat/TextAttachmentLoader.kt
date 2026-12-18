package com.biliscript.android.ui.chat

import android.content.Context
import android.net.Uri
import android.provider.OpenableColumns
import com.biliscript.android.model.ChatTextAttachment
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import java.util.Locale
import java.util.UUID

internal object TextAttachmentLoader {
    const val TEXT_ATTACHMENT_MAX_COUNT = 4
    const val TEXT_ATTACHMENT_MAX_BYTES = 200 * 1024

    val ALLOWED_TEXT_EXTENSIONS: Set<String> = setOf(
        "txt", "md", "markdown", "mdx", "srt", "vtt",
        "json", "jsonc", "jsonl", "yaml", "yml", "toml",
        "csv", "tsv", "xml", "html", "htm", "css",
        "js", "mjs", "cjs", "jsx", "ts", "mts", "cts", "tsx",
        "py", "go", "rs", "java", "kt", "kts", "sh", "sql",
        "diff", "patch", "svg", "log"
    )

    private val EXT_TO_MIME: Map<String, String> = mapOf(
        "md" to "text/markdown",
        "markdown" to "text/markdown",
        "mdx" to "text/markdown",
        "json" to "application/json",
        "jsonc" to "application/json",
        "jsonl" to "application/x-ndjson",
        "yaml" to "text/yaml",
        "yml" to "text/yaml",
        "toml" to "application/toml",
        "csv" to "text/csv",
        "tsv" to "text/tab-separated-values",
        "xml" to "application/xml",
        "html" to "text/html",
        "htm" to "text/html",
        "css" to "text/css",
        "js" to "text/javascript",
        "mjs" to "text/javascript",
        "cjs" to "text/javascript",
        "jsx" to "text/jsx",
        "ts" to "text/typescript",
        "mts" to "text/typescript",
        "cts" to "text/typescript",
        "tsx" to "text/tsx",
        "py" to "text/x-python",
        "go" to "text/x-go",
        "rs" to "text/x-rust",
        "java" to "text/x-java-source",
        "kt" to "text/x-kotlin",
        "kts" to "text/x-kotlin",
        "sh" to "text/x-shellscript",
        "sql" to "application/sql",
        "diff" to "text/x-diff",
        "patch" to "text/x-diff",
        "vtt" to "text/vtt",
        "srt" to "text/plain",
        "svg" to "image/svg+xml",
        "txt" to "text/plain",
        "log" to "text/plain"
    )

    data class BatchLoadResult(
        val added: List<ChatTextAttachment>,
        val errorMessage: String? = null
    )

    fun extractExtension(fileName: String): String {
        val base = fileName.trim().substringAfterLast('/').substringAfterLast('\\')
        val dot = base.lastIndexOf('.')
        if (dot <= 0 || dot == base.lastIndex) return ""
        return base.substring(dot + 1).lowercase(Locale.ROOT)
    }

    fun isAllowedTextExtension(fileName: String): Boolean {
        val ext = extractExtension(fileName)
        return ext.isNotEmpty() && ext in ALLOWED_TEXT_EXTENSIONS
    }

    fun normalizeTextAttachmentMime(fileName: String, rawMime: String? = null): String {
        val cleanMime = rawMime.orEmpty().substringBefore(';').trim().lowercase(Locale.ROOT)
        if (cleanMime.isNotEmpty() &&
            cleanMime != "application/octet-stream" &&
            (cleanMime.startsWith("text/") ||
                cleanMime.startsWith("application/") ||
                cleanMime == "image/svg+xml")
        ) {
            return cleanMime
        }
        val ext = extractExtension(fileName)
        return EXT_TO_MIME[ext] ?: "text/plain"
    }

    fun sanitizeName(rawName: String): String {
        val clean = rawName.replace(Regex("[\\r\\n\\u0000]+"), " ").trim()
        if (clean.isEmpty()) return "untitled.txt"
        return if (clean.length > 180) "${clean.take(177)}..." else clean
    }

    fun validateAndBuildTextAttachment(
        fileName: String,
        rawBytes: ByteArray,
        rawMime: String? = null,
        existingCount: Int = 0
    ): Result<ChatTextAttachment> {
        if (existingCount >= TEXT_ATTACHMENT_MAX_COUNT) {
            return Result.failure(IllegalArgumentException("最多可添加 $TEXT_ATTACHMENT_MAX_COUNT 个文本附件。"))
        }
        val safeName = sanitizeName(fileName)
        if (!isAllowedTextExtension(safeName)) {
            val ext = extractExtension(safeName).ifBlank { "未知类型" }
            return Result.failure(IllegalArgumentException("不支持的文件类型（.$ext），仅支持文本、字幕、Markdown 与代码文件。"))
        }
        if (rawBytes.isEmpty()) {
            return Result.failure(IllegalArgumentException("文件「$safeName」内容为空。"))
        }
        if (rawBytes.size > TEXT_ATTACHMENT_MAX_BYTES) {
            return Result.failure(IllegalArgumentException("文件「$safeName」超过 200 KB 上限。"))
        }
        val sampleLimit = minOf(rawBytes.size, 8192)
        for (index in 0 until sampleLimit) {
            if (rawBytes[index].toInt() == 0) {
                return Result.failure(IllegalArgumentException("文件「$safeName」包含二进制内容，无法作为文本附件读取。"))
            }
        }
        val decoded = rawBytes.toString(Charsets.UTF_8)
            .removePrefix("\uFEFF")
            .replace("\r\n", "\n")
            .replace("\r", "\n")
        return Result.success(
            ChatTextAttachment(
                id = "txt-${UUID.randomUUID()}",
                name = safeName,
                mime = normalizeTextAttachmentMime(safeName, rawMime),
                sizeBytes = rawBytes.size.toLong(),
                text = decoded
            )
        )
    }

    suspend fun loadFromUri(
        context: Context,
        uri: Uri,
        existingCount: Int = 0
    ): Result<ChatTextAttachment> = withContext(Dispatchers.IO) {
        if (existingCount >= TEXT_ATTACHMENT_MAX_COUNT) {
            return@withContext Result.failure(IllegalArgumentException("最多可添加 $TEXT_ATTACHMENT_MAX_COUNT 个文本附件。"))
        }
        val resolver = context.contentResolver
        var displayName: String? = null
        var reportedSize = -1L
        runCatching {
            resolver.query(
                uri,
                arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE),
                null,
                null,
                null
            )?.use { cursor ->
                if (cursor.moveToFirst()) {
                    val nameIdx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                    val sizeIdx = cursor.getColumnIndex(OpenableColumns.SIZE)
                    if (nameIdx >= 0) displayName = cursor.getString(nameIdx)
                    if (sizeIdx >= 0 && !cursor.isNull(sizeIdx)) reportedSize = cursor.getLong(sizeIdx)
                }
            }
        }

        val resolvedName = displayName?.takeIf { it.isNotBlank() }
            ?: uri.lastPathSegment?.substringAfterLast('/')
            ?: "untitled.txt"
        if (!isAllowedTextExtension(resolvedName)) {
            val ext = extractExtension(resolvedName).ifBlank { "未知类型" }
            return@withContext Result.failure(
                IllegalArgumentException("不支持的文件类型（.$ext），仅支持文本、字幕、Markdown 与代码文件。")
            )
        }
        if (reportedSize > TEXT_ATTACHMENT_MAX_BYTES) {
            return@withContext Result.failure(
                IllegalArgumentException("文件「${sanitizeName(resolvedName)}」超过 200 KB 上限。")
            )
        }

        val rawBytes = runCatching {
            resolver.openInputStream(uri)?.use { stream ->
                val buffer = ByteArray(8192)
                val out = ByteArrayOutputStream()
                var total = 0
                while (true) {
                    val read = stream.read(buffer)
                    if (read <= 0) break
                    total += read
                    if (total > TEXT_ATTACHMENT_MAX_BYTES) {
                        return@withContext Result.failure(
                            IllegalArgumentException("文件「${sanitizeName(resolvedName)}」超过 200 KB 上限。")
                        )
                    }
                    out.write(buffer, 0, read)
                }
                out.toByteArray()
            }
        }.getOrElse { err ->
            return@withContext Result.failure(
                IllegalStateException("无法读取文件：${err.message ?: "读取失败"}", err)
            )
        } ?: return@withContext Result.failure(IllegalStateException("无法打开选中的文本文件。"))

        val mime = runCatching { resolver.getType(uri) }.getOrNull()
        validateAndBuildTextAttachment(
            fileName = resolvedName,
            rawBytes = rawBytes,
            rawMime = mime,
            existingCount = existingCount
        )
    }

    suspend fun loadFromUris(
        context: Context,
        uris: List<Uri>,
        existing: List<ChatTextAttachment>
    ): BatchLoadResult {
        if (uris.isEmpty()) return BatchLoadResult(emptyList())
        val added = mutableListOf<ChatTextAttachment>()
        var currentCount = existing.size
        var firstError: String? = null

        for (uri in uris) {
            if (currentCount >= TEXT_ATTACHMENT_MAX_COUNT) {
                if (firstError == null) {
                    firstError = "最多可添加 $TEXT_ATTACHMENT_MAX_COUNT 个文本附件，已忽略超出部分。"
                }
                break
            }
            loadFromUri(context, uri, existingCount = currentCount)
                .onSuccess { item ->
                    added.add(item)
                    currentCount += 1
                }
                .onFailure { err ->
                    if (firstError == null) firstError = err.message
                }
        }
        return BatchLoadResult(added = added, errorMessage = firstError)
    }

    fun formatByteSize(bytes: Long): String {
        val safe = bytes.coerceAtLeast(0L)
        if (safe < 1024L) return "$safe B"
        val kb = safe.toDouble() / 1024.0
        return if (kb >= 100.0) {
            "${kb.toInt()} KB"
        } else {
            val formatted = String.format(Locale.US, "%.1f", kb).removeSuffix(".0")
            "$formatted KB"
        }
    }
}
