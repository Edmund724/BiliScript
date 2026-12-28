package com.biliscript.mobile.chat

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.theme.BiliScriptRadius
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliScriptTouchMin
import com.biliscript.mobile.theme.BiliTouchIconButton
import com.biliscript.mobile.theme.IconControl
import com.biliscript.mobile.theme.ReaderIcons
import com.biliscript.mobile.theme.biliHorizontalScroll

@Composable
internal fun ChatComposerAttachments(actions: ChatAttachmentActions, preview: ChatAttachmentPreview) {
    val colors = BiliScriptTheme.colors
    if (actions.images.isNotEmpty()) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .biliHorizontalScroll()
                .padding(horizontal = BiliScriptSpacing.detail)
                .testTag("chat_composer_images"),
            horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
        ) {
            actions.images.forEach { img ->
                Row(
                    modifier = Modifier
                        .clip(RoundedCornerShape(BiliScriptRadius.md))
                        .background(colors.surface2)
                        .padding(start = BiliScriptSpacing.detail, top = BiliScriptSpacing.detail, bottom = BiliScriptSpacing.detail)
                        .testTag("chat_composer_image_${img.id}"),
                    verticalAlignment = Alignment.Top
                ) {
                    ChatImageThumbnail(
                        image = img,
                        decoder = preview.decoder,
                        onClick = { preview.image = img }
                    )
                    BiliTouchIconButton(
                        onClick = {
                            actions.onImagesChange(actions.images.filterNot { it.id == img.id })
                        },
                        contentDescription = "移除图片 ${img.name}",
                        tint = colors.textSecondary,
                        modifier = Modifier.testTag("chat_composer_image_remove_${img.id}")
                    ) {
                        Icon(
                            imageVector = ReaderIcons.close,
                            contentDescription = null,
                            modifier = Modifier.size(18.dp)
                        )
                    }
                }
            }
        }
    }

    if (actions.attachments.isNotEmpty()) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .biliHorizontalScroll()
                .padding(horizontal = BiliScriptSpacing.detail)
                .testTag("chat_composer_files"),
            horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
        ) {
            actions.attachments.forEach { file ->
                Row(
                    modifier = Modifier
                        .heightIn(min = BiliScriptTouchMin)
                        .clip(RoundedCornerShape(BiliScriptRadius.md))
                        .background(colors.surface2)
                        .testTag("chat_composer_file_${file.id}"),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    ChatTextAttachmentPill(
                        attachment = file,
                        onClick = { preview.file = file }
                    )
                    BiliTouchIconButton(
                        onClick = {
                            actions.onAttachmentsChange(actions.attachments.filterNot { it.id == file.id })
                        },
                        contentDescription = "移除文件 ${file.name}",
                        tint = colors.textSecondary,
                        modifier = Modifier.testTag("chat_composer_file_remove_${file.id}")
                    ) {
                        Icon(
                            imageVector = ReaderIcons.close,
                            contentDescription = null,
                            modifier = Modifier.size(16.dp)
                        )
                    }
                }
            }
        }
    }
}

internal class ChatCompactionActions(
    val compacting: Boolean,
    val available: suspend () -> Boolean,
    val onCompact: () -> Unit
)

@Composable
internal fun ChatCompactionStatus() {
    Text(
        text = "正在压缩对话…",
        style = MaterialTheme.typography.bodySmall,
        color = BiliScriptTheme.colors.textSecondary,
        modifier = Modifier.testTag("chat_compacting")
    )
}

@Composable
internal fun ChatToolsMenu(
    actions: ChatAttachmentActions?,
    busy: Boolean,
    compaction: ChatCompactionActions?,
    enabled: Boolean = !busy,
    extraItems: (@Composable () -> Unit)? = null
) {
    val colors = BiliScriptTheme.colors
    var expanded by remember { mutableStateOf(false) }
    Box {
        IconControl(
            label = "对话工具",
            interactive = enabled,
            modifier = Modifier
                .sizeIn(minWidth = BiliScriptTouchMin, minHeight = BiliScriptTouchMin)
                .clip(CircleShape)
                .semantics {
                    contentDescription = "对话工具"
                    role = Role.Button
                    if (!enabled) stateDescription = "处理中"
                }
                .clickable(enabled = enabled, role = Role.Button) {
                    expanded = true
                }
                .testTag("chat_tools_button")
        ) {
            Box(
                contentAlignment = Alignment.Center,
                modifier = Modifier
                    .size(34.dp)
                    .clip(CircleShape)
                    .background(if (expanded) colors.hoverFill else Color.Transparent)
            ) {
                Icon(
                    imageVector = ReaderIcons.add,
                    contentDescription = null,
                    tint = when {
                        actions?.hasPayload == true -> colors.accent
                        expanded -> colors.textPrimary
                        else -> colors.textSecondary
                    },
                    modifier = Modifier.size(19.dp)
                )
            }
        }

        ChatFloatingMenu(
            expanded = expanded,
            onDismissRequest = { expanded = false },
            cornerRadius = if (colors.isEditorial) 16.dp else 20.dp,
            preferEndAligned = false,
            modifier = Modifier.widthIn(min = 196.dp)
        ) {
            actions?.onPickImages?.let { pick ->
                PickAttachmentItem(
                    title = "添加图片", icon = ReaderIcons.image, tag = "chat_attach_image_button",
                    count = actions.images.size, maxCount = CHAT_IMAGE_MAX_COUNT, busy = busy
                ) {
                    expanded = false
                    pick()
                }
            }
            actions?.onPickFiles?.let { pick ->
                PickAttachmentItem(
                    title = "添加文件", icon = ReaderIcons.attachFile, tag = "chat_attach_file_button",
                    count = actions.attachments.size, maxCount = actions.maxFiles, busy = busy
                ) {
                    expanded = false
                    pick()
                }
            }
            extraItems?.invoke()
            if (compaction != null) {
                if (actions?.canPick == true || extraItems != null) HorizontalDivider(color = colors.border)
                val idle = expanded && !busy && !compaction.compacting
                var available by remember(idle) { mutableStateOf(false) }
                LaunchedEffect(idle) {
                    if (idle) available = compaction.available()
                }
                DropdownMenuItem(
                    leadingIcon = {
                        Icon(ReaderIcons.closeFullscreen, contentDescription = null, modifier = Modifier.size(18.dp))
                    },
                    text = { Text("压缩对话", style = MaterialTheme.typography.bodyMedium) },
                    enabled = idle && available,
                    onClick = {
                        expanded = false
                        compaction.onCompact()
                    },
                    modifier = Modifier.testTag("chat_compact_button")
                )
            }
        }
    }
}

@Composable
private fun PickAttachmentItem(
    title: String,
    icon: ImageVector,
    tag: String,
    count: Int,
    maxCount: Int,
    busy: Boolean,
    onClick: () -> Unit
) {
    val colors = BiliScriptTheme.colors
    DropdownMenuItem(
        leadingIcon = {
            Icon(
                imageVector = icon,
                contentDescription = null,
                tint = if (count > 0) colors.accent else colors.textSecondary,
                modifier = Modifier.size(18.dp)
            )
        },
        text = {
            Text(
                text = if (count > 0 && maxCount > 0) "$title ($count/$maxCount)" else title,
                style = MaterialTheme.typography.bodyMedium,
                color = colors.textPrimary
            )
        },
        enabled = count < maxCount && !busy,
        onClick = onClick,
        modifier = Modifier.testTag(tag)
    )
}
