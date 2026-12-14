package com.biliscript.android.export

import android.content.ClipData
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Environment
import android.provider.MediaStore
import androidx.core.content.FileProvider
import java.io.File

internal object ArtifactExporter {
    const val EXPORTS_DIR_NAME: String = "exports"
    const val DEFAULT_EXPORT_TTL_MS: Long = 24L * 60L * 60L * 1000L
    private const val MEDIA_SUBDIR_NAME: String = "BiliScript"
    private const val MAX_FILE_NAME_LENGTH: Int = 120
    private val INVALID_FILE_NAME_CHARS = Regex("""[\\/:*?"<>|\u0000-\u001F]""")
    private val PATH_SEPARATOR_RUN = Regex("""[\\/]+""")
    private val CONSECUTIVE_DOTS = Regex("""\.{2,}""")
    private val WHITESPACE_RUN = Regex("""\s+""")

    fun cleanExpiredExports(
        context: Context,
        maxAgeMs: Long = DEFAULT_EXPORT_TTL_MS,
        nowMillis: Long = System.currentTimeMillis()
    ): Int = cleanExpiredExports(
        exportsDir = File(context.cacheDir, EXPORTS_DIR_NAME),
        maxAgeMs = maxAgeMs,
        nowMillis = nowMillis
    )

    fun cleanExpiredExports(
        exportsDir: File,
        maxAgeMs: Long = DEFAULT_EXPORT_TTL_MS,
        nowMillis: Long = System.currentTimeMillis()
    ): Int {
        if (!exportsDir.exists() || !exportsDir.isDirectory) return 0
        val children = exportsDir.listFiles() ?: return 0
        var deleted = 0
        for (file in children) {
            if (!file.isFile) continue
            val modified = file.lastModified()
            if (modified > 0L && nowMillis - modified > maxAgeMs) {
                if (file.delete()) deleted += 1
            }
        }
        return deleted
    }

    fun writeTempExportFile(
        context: Context,
        fileName: String,
        bytes: ByteArray,
        nowMillis: Long = System.currentTimeMillis()
    ): File {
        val exportsDir = File(context.cacheDir, EXPORTS_DIR_NAME)
        if (!exportsDir.exists() && !exportsDir.mkdirs()) {
            error("无法创建临时导出目录。")
        }
        cleanExpiredExports(exportsDir = exportsDir, nowMillis = nowMillis)
        val safeName = sanitizeExportFileName(fileName, fallback = "biliscript-export")
        val target = File(exportsDir, safeName)
        target.writeBytes(bytes)
        return target
    }

    fun writeTempExportFile(
        context: Context,
        fileName: String,
        text: String,
        nowMillis: Long = System.currentTimeMillis()
    ): File = writeTempExportFile(
        context = context,
        fileName = fileName,
        bytes = text.toByteArray(Charsets.UTF_8),
        nowMillis = nowMillis
    )

    fun createShareIntent(
        context: Context,
        file: File,
        mimeType: String,
        chooserTitle: String
    ): Intent {
        val authority = "${context.packageName}.fileprovider"
        val uri = FileProvider.getUriForFile(context, authority, file)
        val sendIntent = Intent(Intent.ACTION_SEND).apply {
            type = mimeType
            putExtra(Intent.EXTRA_STREAM, uri)
            putExtra(Intent.EXTRA_SUBJECT, file.name)
            clipData = ClipData.newRawUri(file.name, uri)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        return Intent.createChooser(sendIntent, chooserTitle).apply {
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
    }

    fun saveToDownloads(
        context: Context,
        fileName: String,
        mimeType: String,
        bytes: ByteArray
    ): Result<Uri> = saveToMediaStore(
        context = context,
        collection = MediaStore.Downloads.EXTERNAL_CONTENT_URI,
        relativePath = "${Environment.DIRECTORY_DOWNLOADS}/$MEDIA_SUBDIR_NAME",
        fileName = fileName,
        mimeType = mimeType,
        bytes = bytes,
        fallbackName = "biliscript-export",
        failurePrefix = "无法保存到下载目录"
    )

    fun saveToPictures(
        context: Context,
        fileName: String,
        mimeType: String = "image/png",
        bytes: ByteArray
    ): Result<Uri> = saveToMediaStore(
        context = context,
        collection = MediaStore.Images.Media.EXTERNAL_CONTENT_URI,
        relativePath = "${Environment.DIRECTORY_PICTURES}/$MEDIA_SUBDIR_NAME",
        fileName = fileName,
        mimeType = mimeType,
        bytes = bytes,
        fallbackName = "biliscript-quote.png",
        failurePrefix = "无法保存到系统相册"
    )

    fun writeToSafUri(
        context: Context,
        uri: Uri,
        bytes: ByteArray
    ): Result<Unit> = runCatching {
        val stream = context.contentResolver.openOutputStream(uri, "wt")
            ?: context.contentResolver.openOutputStream(uri)
            ?: error("无法写入所选导出位置，请检查存储权限。")
        stream.use { output ->
            output.write(bytes)
            output.flush()
        }
    }

    fun writeToSafUri(
        context: Context,
        uri: Uri,
        text: String
    ): Result<Unit> = writeToSafUri(context, uri, text.toByteArray(Charsets.UTF_8))

    fun sanitizeExportFileName(raw: String, fallback: String): String {
        val cleaned = normalizeFileNameSegment(raw)
        if (cleaned.isNotEmpty()) return cleaned
        val cleanedFallback = normalizeFileNameSegment(fallback)
        return cleanedFallback.ifEmpty { "biliscript-export" }
    }

    private fun normalizeFileNameSegment(value: String): String {
        val noSeparators = PATH_SEPARATOR_RUN.replace(value, "_")
        val replaced = INVALID_FILE_NAME_CHARS.replace(noSeparators, "_")
        val noTraversal = CONSECUTIVE_DOTS.replace(replaced, ".")
        val collapsed = WHITESPACE_RUN.replace(noTraversal, " ").trim().trim('.')
        if (collapsed.isEmpty() || collapsed == "." || collapsed == "..") return ""
        return collapsed.take(MAX_FILE_NAME_LENGTH).trim().trimEnd('.')
    }

    private fun saveToMediaStore(
        context: Context,
        collection: Uri,
        relativePath: String,
        fileName: String,
        mimeType: String,
        bytes: ByteArray,
        fallbackName: String,
        failurePrefix: String
    ): Result<Uri> = runCatching {
        val resolver = context.contentResolver
        val safeName = sanitizeExportFileName(fileName, fallback = fallbackName)
        val values = ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, safeName)
            put(MediaStore.MediaColumns.MIME_TYPE, mimeType)
            put(MediaStore.MediaColumns.RELATIVE_PATH, relativePath)
            put(MediaStore.MediaColumns.IS_PENDING, 1)
        }
        val uri = resolver.insert(collection, values)
            ?: error("${failurePrefix}，请检查系统存储空间。")
        try {
            val stream = resolver.openOutputStream(uri)
                ?: error("${failurePrefix}，无法打开目标写入流。")
            stream.use { output ->
                output.write(bytes)
                output.flush()
            }
            val publishValues = ContentValues().apply {
                put(MediaStore.MediaColumns.IS_PENDING, 0)
            }
            resolver.update(uri, publishValues, null, null)
            uri
        } catch (error: Throwable) {
            runCatching { resolver.delete(uri, null, null) }
            throw error
        }
    }
}
