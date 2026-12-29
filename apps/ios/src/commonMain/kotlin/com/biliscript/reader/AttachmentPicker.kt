package com.biliscript.reader

import androidx.compose.runtime.*
import com.biliscript.mobile.chat.*
import com.biliscript.mobile.settings.TextAttachmentLimits
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlin.coroutines.coroutineContext

internal class PickedFile(val name: String, val mime: String, val bytes: ByteArray)

internal interface AttachmentPicker {
    val decode: ChatImageDecoder
    suspend fun images(remaining: Int): List<Result<ChatImageAttachment>>
    suspend fun files(remaining: Int, maxBytes: Int): List<Result<PickedFile>>
    suspend fun <T> withTextReader(block: suspend Reader.() -> T): T
}

internal val LocalAttachmentPicker = staticCompositionLocalOf<AttachmentPicker?> { null }

// 生成独占会话的 QuickJS，流中读取附件改用不绑定网络和账号的临时实例。
private suspend fun <T> ConversationState.readAttachment(
    picker: AttachmentPicker, read: suspend Reader.() -> T
): T = if (generating) picker.withTextReader(read) else reader.read()

@Composable
internal fun ConversationState.attachmentActions(): ChatAttachmentActions? {
    val picker = LocalAttachmentPicker.current
    if (picker == null && input.attachments.isEmpty()) return null
    return key(this, picker) {
        val scope = rememberCoroutineScope()
        var limits by remember { mutableStateOf<TextAttachmentLimits?>(null) }
        LaunchedEffect(reader) {
            if (picker == null) return@LaunchedEffect
            try {
                limits = readAttachment(picker) { textAttachmentLimits() }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                attachmentError = "无法读取文本附件限制，请重新进入对话。"
            }
        }
        fun pick(load: suspend () -> Unit) {
            scope.launch {
                if (selectingAttachments || generating && !acceptsFollowUp) return@launch
                val pending = busy
                selectingAttachments = true
                attachmentError = null
                try {
                    load()
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    attachmentError = "无法读取所选附件，请检查文件后重试。"
                } finally {
                    selectingAttachments = false
                    // 选择器未关闭时回复可能已结束，离页取消则保留待用户确认的队列。
                    if (pending) {
                        if (isActive) drainQueue(explicit = false) else queue.pause()
                    }
                }
            }
        }
        ChatAttachmentActions(
            images = input.images,
            attachments = input.attachments,
            onImagesChange = { input = input.copy(images = it) },
            onAttachmentsChange = { input = input.copy(attachments = it) },
            onPickImages = picker?.let { source -> { pick { addImages(source) } } },
            onPickFiles = if (picker == null) null else limits?.let { bound -> { pick { addFiles(picker, bound) } } },
            maxFiles = limits?.maxCount ?: 0
        )
    }
}

private suspend fun ConversationState.addImages(picker: AttachmentPicker) {
    val staged = input.images
    val images = picker.images(CHAT_IMAGE_MAX_COUNT - staged.size)
    for (item in images) {
        coroutineContext.ensureActive()
        val image = item.getOrNull()
        if (image == null) {
            attachmentError = "无法添加图片，请选用清晰且可压缩到 1 MB 以内的图片。"
            continue
        }
        val current = input.images
        if (current.size >= CHAT_IMAGE_MAX_COUNT ||
            current.sumOf { it.sizeBytes } + image.sizeBytes > CHAT_IMAGE_MAX_TOTAL_BYTES) {
            attachmentError = "最多添加 $CHAT_IMAGE_MAX_COUNT 张图片，合计不能超过 4 MB。"
            break
        }
        input = input.copy(images = current + image)
    }
}

private suspend fun ConversationState.addFiles(picker: AttachmentPicker, limits: TextAttachmentLimits) {
    val remaining = limits.maxCount - input.attachments.size
    val files = picker.files(remaining, limits.maxBytes)
    if (files.isEmpty()) return
    readAttachment(picker) {
        for (item in files) {
            coroutineContext.ensureActive()
            val file = item.getOrNull()
            if (file == null) {
                attachmentError = (item.exceptionOrNull() as? AttachmentRejected)?.message ?: "无法打开所选文件，请重新选择。"
                continue
            }
            try {
                val value = readTextAttachment(file.name, file.mime, file.bytes, input.attachments.size)
                coroutineContext.ensureActive()
                input = input.copy(attachments = input.attachments + value)
            } catch (e: AttachmentRejected) {
                attachmentError = e.message
            }
        }
    }
}
