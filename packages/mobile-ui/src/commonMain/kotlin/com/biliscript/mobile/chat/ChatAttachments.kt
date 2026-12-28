package com.biliscript.mobile.chat

import androidx.compose.runtime.Immutable
import androidx.compose.ui.graphics.ImageBitmap
import kotlin.math.roundToLong

internal const val CHAT_IMAGE_MAX_COUNT = 4
internal const val CHAT_IMAGE_MAX_EDGE = 1568
internal const val CHAT_IMAGE_MAX_BYTES = 1024 * 1024
internal const val CHAT_IMAGE_MAX_TOTAL_BYTES = CHAT_IMAGE_MAX_COUNT * CHAT_IMAGE_MAX_BYTES

@Immutable
internal data class ChatImageAttachment(
    val id: String,
    val name: String,
    val mime: String,
    val dataUrl: String,
    val sizeBytes: Long
) {
    fun rawBase64(): String {
        val commaIndex = dataUrl.indexOf(',')
        return if (dataUrl.startsWith("data:", ignoreCase = true) && commaIndex >= 0) {
            dataUrl.substring(commaIndex + 1).trim()
        } else {
            dataUrl.trim()
        }
    }
}

@Immutable
internal data class ChatTextAttachment(
    val id: String,
    val name: String,
    val mime: String,
    val sizeBytes: Long,
    val text: String
)

internal typealias ChatImageDecoder = suspend (dataUrl: String, maxEdgePx: Int) -> ImageBitmap?

internal class ChatAttachmentActions(
    val images: List<ChatImageAttachment>,
    val attachments: List<ChatTextAttachment>,
    val onImagesChange: (List<ChatImageAttachment>) -> Unit,
    val onAttachmentsChange: (List<ChatTextAttachment>) -> Unit,
    val onPickImages: (() -> Unit)?,
    val onPickFiles: (() -> Unit)?,
    val maxFiles: Int
) {
    val hasPayload get() = images.isNotEmpty() || attachments.isNotEmpty()
    val canPick get() = onPickImages != null || onPickFiles != null
}

internal fun formatAttachmentByteSize(bytes: Long): String {
    val safe = bytes.coerceAtLeast(0L)
    if (safe < 1024L) return "$safe B"
    val kb = safe / 1024.0
    if (kb >= 100.0) return "${kb.roundToLong()} KB"
    val tenths = (kb * 10).roundToLong()
    return if (tenths % 10L == 0L) "${tenths / 10} KB" else "${tenths / 10}.${tenths % 10} KB"
}
