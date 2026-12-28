package com.biliscript.android.ui.chat

import android.content.Context
import android.net.Uri
import android.provider.OpenableColumns
import android.util.Base64
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import com.biliscript.android.ReaderHost
import com.biliscript.android.model.ChatTextAttachment
import com.biliscript.android.model.readChatTextAttachment
import com.biliscript.android.model.TextAttachmentLimits
import com.biliscript.android.store.ReaderStore
import java.util.Locale
import java.util.UUID
import kotlin.math.roundToLong
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

@Composable
internal fun rememberTextAttachmentLoader(store: ReaderStore, limits: TextAttachmentLimits?) =
    remember(store, limits) { limits?.let { TextAttachmentLoader(store.host, it) } }

internal class TextAttachmentLoader(
    private val host: ReaderHost,
    private val limits: TextAttachmentLimits
) {
    val maxCount get() = limits.maxCount

    data class BatchLoadResult(
        val added: List<ChatTextAttachment>,
        val errorMessage: String? = null
    )

    suspend fun validateAndBuildTextAttachment(
        fileName: String,
        rawBytes: ByteArray,
        rawMime: String? = null,
        existingCount: Int = 0
    ): ChatTextAttachment {
        val args = JSONArray().put(fileName).put(rawMime.orEmpty())
            .put(Base64.encodeToString(rawBytes, Base64.NO_WRAP)).put(existingCount)
        val result = JSONObject(host.dispatch("readTextAttachment", args))
        if (result.has("error")) error(result.getString("error"))
        return checkNotNull(readChatTextAttachment(result.put("id", "txt-${UUID.randomUUID()}"))) {
            "附件数据不完整，请重新选择文件。"
        }
    }

    private suspend fun loadFromUri(context: Context, uri: Uri, existingCount: Int): ChatTextAttachment {
        val resolver = context.contentResolver
        val displayName = runCatching {
            resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
                if (cursor.moveToFirst()) cursor.getString(0) else null
            }
        }.getOrNull()
        val name = displayName?.takeIf { it.isNotBlank() } ?: uri.lastPathSegment?.substringAfterLast('/').orEmpty()
        val mime = runCatching { resolver.getType(uri) }.getOrNull()
        // 文档提供方可能无法报告长度，多读一个字节供核心识别超限。
        val bytes = resolver.openInputStream(uri)?.use { stream ->
            val buffer = ByteArray(limits.maxBytes + 1)
            var size = 0
            while (size < buffer.size) {
                val count = stream.read(buffer, size, buffer.size - size)
                if (count <= 0) break
                size += count
            }
            buffer.copyOf(size)
        } ?: error("无法打开选中的文本文件，请重新选择。")
        return validateAndBuildTextAttachment(name, bytes, mime, existingCount)
    }

    suspend fun loadFromUris(
        context: Context,
        uris: List<Uri>,
        existing: List<ChatTextAttachment>
    ): BatchLoadResult = withContext(Dispatchers.IO) {
        val added = mutableListOf<ChatTextAttachment>()
        var firstError: String? = null
        for (uri in uris) {
            val count = existing.size + added.size
            if (count >= maxCount) {
                if (firstError == null) firstError = "一条消息最多 $maxCount 个文本附件，已忽略超出部分。"
                break
            }
            try {
                added.add(loadFromUri(context, uri, count))
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                if (firstError == null) firstError = error.message ?: "无法读取文本附件，请重新选择文件。"
            }
        }
        BatchLoadResult(added, firstError)
    }

    companion object {
        fun formatByteSize(bytes: Long): String {
            val safe = bytes.coerceAtLeast(0L)
            if (safe < 1024L) return "$safe B"
            val kb = safe.toDouble() / 1024.0
            return if (kb >= 100.0) {
                "${kb.roundToLong()} KB"
            } else {
                val formatted = String.format(Locale.US, "%.1f", kb).removeSuffix(".0")
                "$formatted KB"
            }
        }
    }
}
