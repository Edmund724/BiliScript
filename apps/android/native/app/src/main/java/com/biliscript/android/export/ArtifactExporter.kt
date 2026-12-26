package com.biliscript.android.export

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Environment
import android.provider.MediaStore
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.contract.ActivityResultContract
import androidx.core.content.FileProvider
import com.biliscript.android.ui.navigation.findActivity
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import java.io.File
import java.io.OutputStream

internal object ArtifactExporter {
    object CreateDocumentWithMimeContract : ActivityResultContract<Pair<String, String>, Uri?>() {
        override fun createIntent(context: Context, input: Pair<String, String>): Intent {
            val (fileName, mimeType) = input
            return Intent(Intent.ACTION_CREATE_DOCUMENT)
                .addCategory(Intent.CATEGORY_OPENABLE)
                .setType(mimeType)
                .putExtra(Intent.EXTRA_TITLE, fileName)
        }

        override fun parseResult(resultCode: Int, intent: Intent?): Uri? =
            if (resultCode == Activity.RESULT_OK) intent?.data else null
    }

    const val EXPORTS_DIR_NAME: String = "exports"
    const val DEFAULT_EXPORT_TTL_MS: Long = 24L * 60L * 60L * 1000L
    private const val MEDIA_SUBDIR_NAME: String = "BiliScript"
    private const val MAX_FILE_NAME_LENGTH: Int = 120
    private const val MAX_FILE_NAME_UTF8_BYTES: Int = 240
    private val INVALID_FILE_NAME_CHARS = Regex("""[\\/:*?"<>|\u0000-\u001F]""")
    private val PATH_SEPARATOR_RUN = Regex("""[\\/]+""")
    private val CONSECUTIVE_DOTS = Regex("""\.{2,}""")
    private val WHITESPACE_RUN = Regex("""\s+""")
    private val SUBTITLE_COMPOUND_EXT = Regex(
        """(?:\.[A-Za-z][A-Za-z0-9_+-]{0,23})?\.(?:srt|vtt|txt)$""",
        RegexOption.IGNORE_CASE
    )
    private val GENERAL_FILE_EXT = Regex("""\.[A-Za-z0-9]{1,10}$""")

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
        val target = tempExportTarget(context, fileName, nowMillis)
        target.writeBytes(bytes)
        return target
    }

    private fun tempExportTarget(context: Context, fileName: String, nowMillis: Long): File {
        val exportsDir = File(context.cacheDir, EXPORTS_DIR_NAME)
        if (!exportsDir.exists() && !exportsDir.mkdirs()) {
            error("无法创建临时导出目录。")
        }
        cleanExpiredExports(exportsDir = exportsDir, nowMillis = nowMillis)
        val safeName = sanitizeExportFileName(fileName, fallback = "biliscript-export")
        return File(exportsDir, safeName)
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

    fun launchIntentSafely(context: Context, intent: Intent) {
        val activity = context.findActivity()
        try {
            if (activity != null) {
                activity.startActivity(intent)
            } else {
                val prepared = Intent(intent).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                context.startActivity(prepared)
            }
        } catch (error: ActivityNotFoundException) {
            throw IllegalStateException("未找到可处理该操作的应用。", error)
        }
    }

    fun launchSafCreateDocument(
        launcher: ActivityResultLauncher<Pair<String, String>>,
        fileName: String,
        mimeType: String
    ): Result<Unit> = runCatching {
        launcher.launch(fileName to mimeType)
    }.recoverCatching { error ->
        if (error is CancellationException) throw error
        throw IllegalStateException(
            error.message?.takeIf { it.isNotBlank() } ?: "当前环境无法打开系统文件选择器，请稍后重试。",
            error
        )
    }

    suspend fun shareTempFile(
        context: Context,
        fileName: String,
        mimeType: String,
        chooserTitle: String,
        bytesProvider: suspend () -> ByteArray,
        nowMillis: Long = System.currentTimeMillis(),
        onDispatchIntent: ((File, Intent) -> Unit)? = null
    ): Result<File> = shareStream(context, fileName, mimeType, chooserTitle, nowMillis, onDispatchIntent) {
        it.write(bytesProvider())
    }

    suspend fun shareStream(
        context: Context,
        fileName: String,
        mimeType: String,
        chooserTitle: String,
        nowMillis: Long = System.currentTimeMillis(),
        onDispatchIntent: ((File, Intent) -> Unit)? = null,
        write: suspend (OutputStream) -> Unit
    ): Result<File> = runCatching {
        val file = withContext(Dispatchers.IO) {
            val target = tempExportTarget(context, fileName, nowMillis)
            val partial = File.createTempFile("export-", ".part", target.parentFile)
            try {
                partial.outputStream().use { write(it) }
                currentCoroutineContext().ensureActive()
                check(partial.renameTo(target)) { "无法保存分享文件，请检查可用存储空间。" }
                target
            } finally {
                partial.delete()
            }
        }
        val intent = createShareIntent(
            context = context,
            file = file,
            mimeType = mimeType,
            chooserTitle = chooserTitle
        )
        if (onDispatchIntent != null) {
            onDispatchIntent(file, intent)
        } else {
            launchIntentSafely(context, intent)
        }
        file
    }.onFailure { if (it is CancellationException) throw it }

    suspend fun saveToDownloads(
        context: Context,
        fileName: String,
        mimeType: String,
        write: suspend (OutputStream) -> Unit
    ): Result<Uri> = runCatching {
        withContext(Dispatchers.IO) {
            saveToMediaStore(
                context = context,
                collection = MediaStore.Downloads.EXTERNAL_CONTENT_URI,
                relativePath = "${Environment.DIRECTORY_DOWNLOADS}/$MEDIA_SUBDIR_NAME",
                fileName = fileName,
                mimeType = mimeType,
                write = write,
                fallbackName = "biliscript-export",
                failurePrefix = "无法保存到下载目录"
            ).getOrThrow()
        }
    }.onFailure { if (it is CancellationException) throw it }

    suspend fun saveToPictures(
        context: Context,
        fileName: String,
        mimeType: String = "image/png",
        bytesProvider: suspend () -> ByteArray
    ): Result<Uri> = runCatching {
        withContext(Dispatchers.IO) {
            val bytes = bytesProvider()
            saveToMediaStore(
                context = context,
                collection = MediaStore.Images.Media.EXTERNAL_CONTENT_URI,
                relativePath = "${Environment.DIRECTORY_PICTURES}/$MEDIA_SUBDIR_NAME",
                fileName = fileName,
                mimeType = mimeType,
                write = { it.write(bytes) },
                fallbackName = "biliscript-quote.png",
                failurePrefix = "无法保存到系统相册"
            ).getOrThrow()
        }
    }.onFailure { if (it is CancellationException) throw it }

    suspend fun writeToSafUri(
        context: Context,
        uri: Uri,
        bytesProvider: suspend () -> ByteArray
    ): Result<Unit> = runCatching {
        withContext(Dispatchers.IO) {
            val bytes = bytesProvider()
            openDocument(context, uri).use { it.write(bytes) }
        }
    }.onFailure { if (it is CancellationException) throw it }

    suspend fun writeSafStream(
        context: Context,
        uri: Uri,
        write: suspend (OutputStream) -> Unit
    ): Result<Unit> = runCatching {
        withContext(Dispatchers.IO) {
            // 文档提供方没有 MediaStore 的待发布状态，生成中断时不能截断用户选择的文件。
            val partial = File.createTempFile("subtitle-", ".part", context.cacheDir)
            try {
                partial.outputStream().use { write(it) }
                currentCoroutineContext().ensureActive()
                partial.inputStream().use { input ->
                    openDocument(context, uri).use { output -> input.copyTo(output) }
                }
                Unit
            } finally {
                partial.delete()
            }
        }
    }.onFailure { if (it is CancellationException) throw it }

    private fun openDocument(context: Context, uri: Uri): OutputStream =
        context.contentResolver.openOutputStream(uri, "wt")
            ?: context.contentResolver.openOutputStream(uri)
            ?: error("无法写入所选导出位置，请检查存储权限。")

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
        val utf8Bytes = collapsed.toByteArray(Charsets.UTF_8).size
        if (collapsed.length <= MAX_FILE_NAME_LENGTH && utf8Bytes <= MAX_FILE_NAME_UTF8_BYTES) {
            return collapsed.trim().trimEnd('.')
        }
        val suffix = SUBTITLE_COMPOUND_EXT.find(collapsed)?.value
            ?: GENERAL_FILE_EXT.find(collapsed)?.value
            ?: ""
        val suffixBytes = suffix.toByteArray(Charsets.UTF_8).size
        if (suffix.isNotEmpty() &&
            suffix.length < MAX_FILE_NAME_LENGTH - 1 &&
            suffixBytes < MAX_FILE_NAME_UTF8_BYTES - 4
        ) {
            val rawStem = collapsed.substring(0, collapsed.length - suffix.length)
            val maxStemChars = MAX_FILE_NAME_LENGTH - suffix.length
            val maxStemBytes = MAX_FILE_NAME_UTF8_BYTES - suffixBytes
            val trimmedStem = trimToLimits(rawStem, maxStemChars, maxStemBytes).trim().trimEnd('.')
            if (trimmedStem.isNotEmpty()) {
                return trimmedStem + suffix
            }
        }
        return trimToLimits(collapsed, MAX_FILE_NAME_LENGTH, MAX_FILE_NAME_UTF8_BYTES).trim().trimEnd('.')
    }

    private fun trimToLimits(text: String, maxChars: Int, maxBytes: Int): String {
        if (maxChars <= 0 || maxBytes <= 0 || text.isEmpty()) return ""
        val out = StringBuilder(minOf(text.length, maxChars))
        var byteCount = 0
        var index = 0
        while (index < text.length) {
            val codePoint = text.codePointAt(index)
            val charLen = Character.charCount(codePoint)
            if (out.length + charLen > maxChars) break
            val cpBytes = when {
                codePoint <= 0x7F -> 1
                codePoint <= 0x7FF -> 2
                codePoint <= 0xFFFF -> 3
                else -> 4
            }
            if (byteCount + cpBytes > maxBytes) break
            out.appendCodePoint(codePoint)
            byteCount += cpBytes
            index += charLen
        }
        return out.toString()
    }

    private suspend fun saveToMediaStore(
        context: Context,
        collection: Uri,
        relativePath: String,
        fileName: String,
        mimeType: String,
        write: suspend (OutputStream) -> Unit,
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
                write(output)
                output.flush()
            }
            currentCoroutineContext().ensureActive()
            val publishValues = ContentValues().apply {
                put(MediaStore.MediaColumns.IS_PENDING, 0)
            }
            resolver.update(uri, publishValues, null, null)
            uri
        } catch (error: Throwable) {
            runCatching { resolver.delete(uri, null, null) }.onFailure(error::addSuppressed)
            throw error
        }
    }
}
