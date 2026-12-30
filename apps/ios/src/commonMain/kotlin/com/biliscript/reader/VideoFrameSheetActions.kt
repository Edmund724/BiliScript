package com.biliscript.reader

import androidx.compose.foundation.layout.size
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.chat.CHAT_IMAGE_MAX_COUNT
import com.biliscript.mobile.chat.CHAT_IMAGE_MAX_TOTAL_BYTES
import com.biliscript.mobile.reader.ContactSheetMode
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.ReaderIcons
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.isActive
import kotlin.coroutines.coroutineContext

internal typealias VideoFrameSheetFactory = (urls: List<String>) -> VideoFrameSheetService?

internal val LocalVideoFrameSheetFactory = staticCompositionLocalOf<VideoFrameSheetFactory?> { null }

@Composable
internal fun ChatState.videoFrameSheetMenu(
    durationSec: Double,
    canCaptureFrames: Boolean,
    extraMenu: (@Composable () -> Unit)?
): (@Composable () -> Unit)? {
    val factory = LocalVideoFrameSheetFactory.current
    if (!canCaptureFrames || factory == null || durationSec <= 0.0) return extraMenu
    return {
        extraMenu?.invoke()
        val colors = BiliScriptTheme.colors
        HorizontalDivider(color = colors.border)
        val idle = !generating && !selectingAttachments && input.images.size < CHAT_IMAGE_MAX_COUNT
        val modes = listOf(
            Triple(ContactSheetMode.SLIDES, "画面拼图 · 课件去重", "chat_sheet_slides_button"),
            Triple(ContactSheetMode.PEAKS, "画面拼图 · 弹幕高能", "chat_sheet_peaks_button"),
            Triple(ContactSheetMode.STORYBOARD, "画面拼图 · 均匀分镜", "chat_sheet_storyboard_button")
        )
        for ((mode, label, tag) in modes) {
            DropdownMenuItem(
                leadingIcon = {
                    Icon(ReaderIcons.image, contentDescription = null, modifier = Modifier.size(18.dp))
                },
                text = { Text(label, style = MaterialTheme.typography.bodyMedium) },
                enabled = idle,
                onClick = { captureContactSheet(mode, durationSec, factory) },
                modifier = Modifier.testTag(tag)
            )
        }
    }
}

internal fun ChatState.captureContactSheet(
    mode: ContactSheetMode,
    durationSec: Double,
    factory: VideoFrameSheetFactory
) {
    if (generating || selectingAttachments) return
    if (input.images.size >= CHAT_IMAGE_MAX_COUNT) {
        attachmentError = "最多添加 $CHAT_IMAGE_MAX_COUNT 张图片，请先移除一张再生成拼图。"
        return
    }
    val pending = busy
    selectingAttachments = true
    attachmentError = null
    launchAttachmentTask {
        try {
            val urls = reader.videoStreamUrls()
            coroutineContext.ensureActive()
            if (urls.isEmpty()) {
                attachmentError = "未能获取可用视频流，请确认视频可正常播放后重试。"
                return@launchAttachmentTask
            }
            val service = factory(urls)
            if (service == null) {
                attachmentError = "当前设备暂不支持画面拼图。"
                return@launchAttachmentTask
            }
            try {
                val digest = reader.danmaku(track) ?: turns.context.danmakuDigest
                val result = service.generate(
                    VideoFrameSheetInput(
                        mode = mode,
                        durationSec = durationSec,
                        danmakuItems = if (mode == ContactSheetMode.PEAKS) extractDanmakuPeakItems(digest) else emptyList()
                    )
                )
                coroutineContext.ensureActive()
                val image = result.toChatImageAttachment()
                val current = input.images
                if (current.size >= CHAT_IMAGE_MAX_COUNT ||
                    current.sumOf { it.sizeBytes } + image.sizeBytes > CHAT_IMAGE_MAX_TOTAL_BYTES
                ) {
                    attachmentError = "最多添加 $CHAT_IMAGE_MAX_COUNT 张图片，合计不能超过 4 MB。"
                    return@launchAttachmentTask
                }
                recordContactSheetMeta(image.id, result.meta)
                input = input.copy(images = current + image)
            } finally {
                service.close()
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: AttachmentRejected) {
            attachmentError = e.message ?: "拼图生成失败，请稍后重试。"
        } catch (_: Exception) {
            attachmentError = "生成画面拼图失败，请检查网络后重试。"
        } finally {
            selectingAttachments = false
            if (pending) {
                if (isActive) drainQueue(explicit = false) else queue.pause()
            }
        }
    }
}
