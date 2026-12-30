@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class)

package com.biliscript.harmony

import androidx.compose.ui.graphics.toComposeImageBitmap
import com.biliscript.mobile.chat.*
import com.biliscript.mobile.core.decodeChatTextAttachment
import com.biliscript.mobile.settings.TextAttachmentLimits
import kotlin.io.encoding.Base64
import kotlin.uuid.Uuid
import kotlinx.cinterop.*
import kotlinx.coroutines.*
import kotlinx.serialization.json.*
import org.jetbrains.skia.Image
import org.jetbrains.skia.Rect
import org.jetbrains.skia.Surface
import org.jetbrains.skia.impl.use
import platform.posix.*

internal class AttachmentError(message: String) : Exception(message)

internal val harmonyImageDecoder: ChatImageDecoder = { url, maxEdge ->
    runCatching {
        val image = Image.makeFromEncoded(Base64.decode(url.substringAfter(',')))
        val edge = maxOf(image.width, image.height)
        if (edge <= maxEdge) return@runCatching image.toComposeImageBitmap()
        image.use {
            val width = (image.width * maxEdge / edge).coerceAtLeast(1)
            val height = (image.height * maxEdge / edge).coerceAtLeast(1)
            Surface.makeRasterN32Premul(width, height).use { surface ->
                surface.canvas.drawImageRect(image, Rect.makeWH(width.toFloat(), height.toFloat()))
                surface.makeImageSnapshot().toComposeImageBitmap()
            }
        }
    }.getOrNull()
}

internal suspend fun harmonyAttachmentLimits(worker: String): TextAttachmentLimits =
    withIsolatedJsvm(worker, "BiliScript-AttachmentLimits") { js ->
        val raw = js.evaluateWorkerJson(
            buildJsonObject {}, "return (await biliscriptCore.settings.getSettingsOptions()).textAttachments;"
        )
        Json.decodeFromString<TextAttachmentLimits>(raw)
    }

internal suspend fun readHarmonyAttachment(
    worker: String, draft: ChatComposerDraft, photo: Boolean, name: String, bytes: ByteArray
): ChatComposerDraft {
    val id = Uuid.random().toString()
    if (photo) {
        if (draft.images.size >= CHAT_IMAGE_MAX_COUNT || bytes.size > CHAT_IMAGE_MAX_BYTES ||
            draft.images.sumOf { it.sizeBytes } + bytes.size > CHAT_IMAGE_MAX_TOTAL_BYTES
        ) throw AttachmentError("最多添加 $CHAT_IMAGE_MAX_COUNT 张图片，每张不超过 ${formatAttachmentByteSize(CHAT_IMAGE_MAX_BYTES.toLong())}。")
        val image = ChatImageAttachment(
            id, name, "image/jpeg", "data:image/jpeg;base64,${Base64.encode(bytes)}", bytes.size.toLong()
        )
        return draft.copy(images = draft.images + image)
    }
    val file = withIsolatedJsvm(worker, "BiliScript-ReadText") { js ->
        js.function("__winterUnbase64") { Base64.decode(it.single() as String) }
        val raw = js.evaluateWorkerJson(
            buildJsonObject {
                put("name", name)
                put("data", Base64.encode(bytes))
                put("count", draft.attachments.size)
            },
            """return biliscriptCore.readTextAttachment(input.name, "", input.data, input.count);"""
        )
        val result = Json.parseToJsonElement(raw).jsonObject
        result["error"]?.let { throw AttachmentError(it.jsonPrimitive.content) }
        checkNotNull(decodeChatTextAttachment(result)).copy(id = id)
    }
    return draft.copy(attachments = draft.attachments + file)
}

private fun readPickedBytes(meta: JsonObject, limit: Int): ByteArray {
    val id = Uuid.parse(meta.getValue("id").jsonPrimitive.content)
    val dir = checkNotNull(HarmonyHostBridge.paths.value).cacheDir
    val path = "$dir/chat-$id"
    val input = fopen(path, "rb")
    unlink(path)
    checkNotNull(input)
    return try {
        val length = meta.getValue("size").jsonPrimitive.int
        require(length in 1..limit)
        val bytes = ByteArray(length)
        val count = bytes.usePinned { fread(it.addressOf(0), 1u, length.toULong(), input) }
        check(count == length.toULong() && fgetc(input) == EOF)
        bytes
    } finally {
        fclose(input)
    }
}

internal suspend fun pickHarmonyAttachment(
    worker: String, draft: ChatComposerDraft, photo: Boolean, maxBytes: Int
): ChatComposerDraft? {
    // 等系统选择器返回并清理临时文件，再让已离开的页面丢弃结果。
    val selection = withContext(NonCancellable) {
        val result = HarmonyHostBridge.invokeHost(buildJsonObject {
            put("action", if (photo) "pickImage" else "pickText")
            put("maxEdge", CHAT_IMAGE_MAX_EDGE)
            put("maxBytes", maxBytes)
        })
        if (result.cancelled) return@withContext null
        if (!result.ok) throw AttachmentError(result.error ?: "无法读取所选附件，请重新选择。")
        val meta = Json.parseToJsonElement(checkNotNull(result.content)).jsonObject
        withContext(Dispatchers.Default) {
            val bytes = readPickedBytes(meta, maxBytes)
            meta.getValue("name").jsonPrimitive.content to bytes
        }
    } ?: return null
    currentCoroutineContext().ensureActive()
    return withContext(Dispatchers.Default) {
        readHarmonyAttachment(worker, draft, photo, selection.first, selection.second)
    }
}
