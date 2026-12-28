package com.biliscript.mobile.chat

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import com.biliscript.mobile.richmedia.fullscreenMediaProperties
import com.biliscript.mobile.theme.BiliPrimaryButton
import com.biliscript.mobile.theme.BiliScriptRadius
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliScriptTouchMin
import com.biliscript.mobile.theme.BiliSecondaryButton
import com.biliscript.mobile.theme.BiliTouchIconButton
import com.biliscript.mobile.theme.LocalCopyText
import com.biliscript.mobile.theme.ReaderIcons
import com.biliscript.mobile.theme.biliHorizontalScroll
import com.biliscript.mobile.theme.biliVerticalScroll
import com.biliscript.mobile.theme.codeTextStyle
import com.biliscript.mobile.theme.tabularNumberStyle
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

@Stable
internal class ChatAttachmentPreview(val decoder: ChatImageDecoder?) {
    var image by mutableStateOf<ChatImageAttachment?>(null)
    var file by mutableStateOf<ChatTextAttachment?>(null)

    @Composable
    fun Dialogs() {
        image?.let { ChatImagePreviewDialog(it, decoder) { image = null } }
        file?.let { ChatTextAttachmentPreviewDialog(it) { file = null } }
    }
}

@Composable
internal fun ChatUserAttachments(
    messageId: String,
    images: List<ChatImageAttachment>,
    attachments: List<ChatTextAttachment>,
    bubbleMaxWidth: Dp,
    preview: ChatAttachmentPreview
) {
    if (images.isNotEmpty()) {
        Row(
            modifier = Modifier
                .widthIn(max = bubbleMaxWidth)
                .biliHorizontalScroll()
                .testTag("chat_msg_images_$messageId"),
            horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
        ) {
            images.forEach { image ->
                ChatImageThumbnail(
                    image = image,
                    decoder = preview.decoder,
                    onClick = { preview.image = image },
                    modifier = Modifier.testTag("chat_msg_image_${image.id}")
                )
            }
        }
    }

    if (attachments.isNotEmpty()) {
        Row(
            modifier = Modifier
                .widthIn(max = bubbleMaxWidth)
                .biliHorizontalScroll()
                .testTag("chat_msg_files_$messageId"),
            horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
        ) {
            attachments.forEach { file ->
                ChatTextAttachmentPill(
                    attachment = file,
                    onClick = { preview.file = file },
                    modifier = Modifier.testTag("chat_msg_file_${file.id}")
                )
            }
        }
    }
}

@Composable
internal fun ChatImageThumbnail(
    image: ChatImageAttachment,
    decoder: ChatImageDecoder?,
    onClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    val colors = BiliScriptTheme.colors
    val imageBitmap by produceState<ImageBitmap?>(initialValue = null, key1 = image.dataUrl, key2 = decoder) {
        value = null
        value = withContext(Dispatchers.Default) {
            decoder?.invoke(image.dataUrl, 256)
        }
    }
    Box(
        modifier = modifier
            .size(68.dp)
            .clip(RoundedCornerShape(BiliScriptRadius.sm))
            .background(colors.surface2)
            .clickable(role = Role.Button, onClickLabel = "预览图片 ${image.name}", onClick = onClick),
        contentAlignment = Alignment.Center
    ) {
        val decoded = imageBitmap
        if (decoded != null) {
            Image(
                bitmap = decoded,
                contentDescription = image.name,
                contentScale = ContentScale.Crop,
                modifier = Modifier.fillMaxSize()
            )
        } else {
            Text(
                text = "图片",
                style = MaterialTheme.typography.labelSmall,
                color = colors.textFaint
            )
        }
    }
}

@Composable
internal fun ChatTextAttachmentPill(
    attachment: ChatTextAttachment,
    onClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    val colors = BiliScriptTheme.colors
    Row(
        modifier = modifier
            .heightIn(min = BiliScriptTouchMin)
            .clip(RoundedCornerShape(BiliScriptRadius.sm))
            .background(colors.surface2)
            .clickable(role = Role.Button, onClickLabel = "预览文件 ${attachment.name}", onClick = onClick)
            .padding(BiliScriptSpacing.related),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
    ) {
        Icon(
            imageVector = ReaderIcons.description,
            contentDescription = null,
            tint = colors.textSecondary,
            modifier = Modifier.size(16.dp)
        )
        Text(
            text = attachment.name,
            style = MaterialTheme.typography.labelMedium,
            color = colors.textPrimary,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis
        )
        Text(
            text = formatAttachmentByteSize(attachment.sizeBytes),
            style = tabularNumberStyle(MaterialTheme.typography.labelSmall),
            color = colors.textFaint,
            maxLines = 1
        )
    }
}

@Composable
private fun ChatImagePreviewDialog(
    image: ChatImageAttachment,
    decoder: ChatImageDecoder?,
    onDismiss: () -> Unit
) {
    val colors = BiliScriptTheme.colors
    var decodedOnce by remember(image.dataUrl) { mutableStateOf(false) }
    val imageBitmap by produceState<ImageBitmap?>(initialValue = null, key1 = image.dataUrl, key2 = decoder) {
        decodedOnce = false
        value = withContext(Dispatchers.Default) {
            decoder?.invoke(image.dataUrl, CHAT_IMAGE_MAX_EDGE)
        }
        decodedOnce = true
    }

    Dialog(
        onDismissRequest = onDismiss,
        properties = fullscreenMediaProperties()
    ) {
        Surface(
            modifier = Modifier
                .fillMaxSize()
                .testTag("chat_image_preview_dialog"),
            color = colors.canvas
        ) {
            Column(modifier = Modifier.fillMaxSize().safeDrawingPadding()) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(colors.card)
                        .padding(horizontal = BiliScriptSpacing.item, vertical = BiliScriptSpacing.detail),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = image.name,
                            style = MaterialTheme.typography.titleSmall,
                            color = colors.textPrimary,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                        Text(
                            text = "${image.mime} · ${formatAttachmentByteSize(image.sizeBytes)}",
                            style = tabularNumberStyle(MaterialTheme.typography.bodySmall),
                            color = colors.textFaint
                        )
                    }
                    BiliTouchIconButton(
                        onClick = onDismiss,
                        contentDescription = "关闭图片预览",
                        modifier = Modifier.testTag("chat_image_preview_close")
                    ) {
                        Icon(imageVector = ReaderIcons.close, contentDescription = null)
                    }
                }
                HorizontalDivider(color = colors.border, thickness = 1.dp)
                Box(
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxWidth()
                        .padding(BiliScriptSpacing.group),
                    contentAlignment = Alignment.Center
                ) {
                    val decoded = imageBitmap
                    if (decoded != null) {
                        Image(
                            bitmap = decoded,
                            contentDescription = image.name,
                            contentScale = ContentScale.Fit,
                            modifier = Modifier.fillMaxSize()
                        )
                    } else if (decodedOnce) {
                        Text(
                            text = "无法解码预览图片。",
                            style = MaterialTheme.typography.bodyMedium,
                            color = colors.textSecondary
                        )
                    } else {
                        Text(
                            text = "正在加载图片...",
                            style = MaterialTheme.typography.bodyMedium,
                            color = colors.textSecondary
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun ChatTextAttachmentPreviewDialog(
    attachment: ChatTextAttachment,
    onDismiss: () -> Unit
) {
    val colors = BiliScriptTheme.colors
    val copyText = LocalCopyText.current()
    var copied by remember(attachment.id) { mutableStateOf(false) }

    AlertDialog(
        onDismissRequest = onDismiss,
        modifier = Modifier.testTag("chat_text_preview_dialog"),
        shape = RoundedCornerShape(BiliScriptRadius.xl),
        containerColor = colors.elevated,
        titleContentColor = colors.textPrimary,
        textContentColor = colors.textSecondary,
        tonalElevation = 0.dp,
        title = {
            Column(verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)) {
                Text(
                    text = attachment.name,
                    style = BiliScriptTheme.typography.strongTitle,
                    color = colors.textPrimary,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis
                )
                Text(
                    text = "${attachment.mime} · ${formatAttachmentByteSize(attachment.sizeBytes)}",
                    style = tabularNumberStyle(MaterialTheme.typography.bodySmall),
                    color = colors.textFaint
                )
            }
        },
        text = {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 100.dp, max = 340.dp)
                    .clip(RoundedCornerShape(BiliScriptRadius.md))
                    .background(colors.surface2)
                    .biliVerticalScroll()
                    .padding(BiliScriptSpacing.item)
            ) {
                Text(
                    text = attachment.text,
                    style = codeTextStyle(MaterialTheme.typography.bodySmall),
                    color = colors.textPrimary
                )
            }
        },
        confirmButton = {
            Row(horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)) {
                BiliSecondaryButton(
                    text = if (copied) "已复制" else "复制文本",
                    onClick = { copied = copyText(attachment.name, attachment.text) }
                )
                BiliPrimaryButton(
                    text = "关闭",
                    onClick = onDismiss,
                    modifier = Modifier.testTag("chat_text_preview_close")
                )
            }
        }
    )
}
