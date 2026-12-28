package com.biliscript.mobile.chat

import androidx.compose.runtime.Immutable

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
