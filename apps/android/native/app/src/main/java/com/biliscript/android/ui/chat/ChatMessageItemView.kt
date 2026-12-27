package com.biliscript.android.ui.chat

import androidx.compose.ui.unit.Dp
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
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
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.biliscript.android.R
import com.biliscript.android.model.ChatImageAttachment
import com.biliscript.android.model.ChatMessageRecord
import com.biliscript.android.model.ChatTextAttachment
import com.biliscript.mobile.theme.biliHorizontalScroll
import com.biliscript.mobile.theme.biliVerticalScroll
import com.biliscript.mobile.theme.BiliPrimaryButton
import com.biliscript.mobile.theme.BiliScriptRadius
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliScriptTouchMin
import com.biliscript.mobile.theme.BiliSecondaryButton
import com.biliscript.mobile.theme.BiliTouchIconButton
import com.biliscript.mobile.theme.codeTextStyle
import com.biliscript.mobile.theme.tabularNumberStyle
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

@Composable
internal fun ChatUserAttachments(
    message: ChatMessageRecord,
    bubbleMaxWidth: Dp,
    onPreviewImage: (ChatImageAttachment) -> Unit,
    onPreviewTextAttachment: (ChatTextAttachment) -> Unit
) {
    if (message.images.isNotEmpty()) {
        Row(
            modifier = Modifier
                .widthIn(max = bubbleMaxWidth)
                .biliHorizontalScroll()
                .testTag("chat_msg_images_${message.id}"),
            horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
        ) {
            message.images.forEach { image ->
                ChatImageThumbnail(
                    image = image,
                    onClick = { onPreviewImage(image) },
                    modifier = Modifier.testTag("chat_msg_image_${image.id}")
                )
            }
        }
    }

    if (message.attachments.isNotEmpty()) {
        Row(
            modifier = Modifier
                .widthIn(max = bubbleMaxWidth)
                .biliHorizontalScroll()
                .testTag("chat_msg_files_${message.id}"),
            horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
        ) {
            message.attachments.forEach { file ->
                ChatTextAttachmentPill(
                    attachment = file,
                    onClick = { onPreviewTextAttachment(file) },
                    modifier = Modifier.testTag("chat_msg_file_${file.id}")
                )
            }
        }
    }
}

@Composable
internal fun ChatImageThumbnail(
    image: ChatImageAttachment,
    onClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    val colors = BiliScriptTheme.colors
    val imageBitmap by produceState<ImageBitmap?>(initialValue = null, key1 = image.dataUrl) {
        value = withContext(Dispatchers.Default) {
            ImageWebpCompressor.decodeDataUrlToBitmap(image.dataUrl, maxEdgePx = 256)?.asImageBitmap()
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
            painter = painterResource(R.drawable.ms_description),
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
            text = TextAttachmentLoader.formatByteSize(attachment.sizeBytes),
            style = tabularNumberStyle(MaterialTheme.typography.labelSmall),
            color = colors.textFaint,
            maxLines = 1
        )
    }
}

@Composable
internal fun ChatImagePreviewDialog(
    image: ChatImageAttachment,
    onDismiss: () -> Unit
) {
    val colors = BiliScriptTheme.colors
    var decodedOnce by remember(image.dataUrl) { mutableStateOf(false) }
    val imageBitmap by produceState<ImageBitmap?>(initialValue = null, key1 = image.dataUrl) {
        decodedOnce = false
        value = withContext(Dispatchers.Default) {
            ImageWebpCompressor.decodeDataUrlToBitmap(
                image.dataUrl,
                maxEdgePx = ImageWebpCompressor.IMAGE_MAX_EDGE
            )?.asImageBitmap()
        }
        decodedOnce = true
    }

    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(
            usePlatformDefaultWidth = false,
            decorFitsSystemWindows = false
        )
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
                            text = "${image.mime} · ${TextAttachmentLoader.formatByteSize(image.sizeBytes)}",
                            style = tabularNumberStyle(MaterialTheme.typography.bodySmall),
                            color = colors.textFaint
                        )
                    }
                    BiliTouchIconButton(
                        onClick = onDismiss,
                        contentDescription = "关闭图片预览",
                        modifier = Modifier.testTag("chat_image_preview_close")
                    ) {
                        Icon(painter = painterResource(R.drawable.ms_close), contentDescription = null)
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
internal fun ChatTextAttachmentPreviewDialog(
    attachment: ChatTextAttachment,
    onDismiss: () -> Unit
) {
    val colors = BiliScriptTheme.colors
    val context = LocalContext.current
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
                    text = "${attachment.mime} · ${TextAttachmentLoader.formatByteSize(attachment.sizeBytes)}",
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
                    onClick = {
                        copyPlainToClipboard(context, attachment.name, attachment.text)
                        copied = true
                    }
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

internal fun copyPlainToClipboard(context: Context, label: String, text: String) {
    val manager = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager ?: return
    manager.setPrimaryClip(ClipData.newPlainText(label, text))
}
