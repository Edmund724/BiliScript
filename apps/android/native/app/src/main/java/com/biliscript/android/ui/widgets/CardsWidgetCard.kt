package com.biliscript.android.ui.widgets

import android.content.Intent
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Autorenew
import androidx.compose.material.icons.outlined.ChevronLeft
import androidx.compose.material.icons.outlined.ChevronRight
import androidx.compose.material.icons.outlined.SaveAlt
import androidx.compose.material.icons.outlined.Share
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.biliscript.android.ReaderApplication
import com.biliscript.android.export.ArtifactExporter
import com.biliscript.android.ui.richmedia.parseInlineMathToAnnotatedString
import com.biliscript.android.ui.theme.BiliScriptRadius
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliScriptTouchMin
import com.biliscript.android.ui.theme.BiliSecondaryButton
import com.biliscript.android.ui.theme.BiliTouchIconButton
import com.biliscript.android.ui.theme.biliSurfaceBorder
import com.biliscript.android.ui.theme.biliSurfaceShadow
import com.biliscript.android.ui.theme.cardRadius
import com.biliscript.android.ui.theme.tabularNumberStyle
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import java.io.File

internal const val TAG_WIDGET_CARDS_CARD = "widget_cards_card"
internal const val TAG_WIDGET_CARDS_FACE = "widget_cards_face"
internal const val TAG_WIDGET_CARDS_FRONT = "widget_cards_front"
internal const val TAG_WIDGET_CARDS_BACK = "widget_cards_back"
internal const val TAG_WIDGET_CARDS_FLIP = "widget_cards_flip"
internal const val TAG_WIDGET_CARDS_PREV = "widget_cards_prev"
internal const val TAG_WIDGET_CARDS_NEXT = "widget_cards_next"
internal const val TAG_WIDGET_CARDS_COUNTER = "widget_cards_counter"
internal const val TAG_WIDGET_CARDS_SHARE_TSV = "widget_cards_share_tsv"
internal const val TAG_WIDGET_CARDS_SAVE_TSV = "widget_cards_save_tsv"

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun CardsWidgetCard(
    data: NativeCardsData,
    videoTitle: String = "",
    modifier: Modifier = Modifier,
    onJumpToTime: (Double) -> Unit = {},
    onShareTsvFile: ((File, Intent) -> Unit)? = null
) {
    val colors = BiliScriptTheme.colors
    val context = LocalContext.current
    val haptic = LocalHapticFeedback.current
    val density = LocalDensity.current.density
    val scope = rememberCoroutineScope()

    var currentIndex by rememberSaveable(data) { mutableIntStateOf(0) }
    val safeIndex = currentIndex.coerceIn(0, (data.cards.size - 1).coerceAtLeast(0))
    val card = data.cards.getOrNull(safeIndex) ?: return

    var flipped by rememberSaveable(data, safeIndex) { mutableStateOf(false) }
    var exportNotice by remember(data) { mutableStateOf<String?>(null) }
    var exportError by remember(data) { mutableStateOf(false) }
    var exportingAction by remember(data) { mutableStateOf<String?>(null) }

    val reader = (context.applicationContext as ReaderApplication).reader
    var pendingSave by remember(data) { mutableStateOf<AnkiExport?>(null) }

    fun export(action: String, write: suspend (AnkiExport) -> Unit) {
        if (exportingAction != null) return
        exportingAction = action
        exportNotice = null
        scope.launch {
            try {
                val file = pendingSave ?: reader.buildAnkiExport(data, videoTitle)
                pendingSave = null
                write(file)
                exportError = false
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                pendingSave = null
                exportError = true
                exportNotice = "无法导出 Anki 文件，请重试。"
            } finally {
                exportingAction = null
            }
        }
    }

    val safLauncher = rememberLauncherForActivityResult(
        contract = ArtifactExporter.CreateDocumentWithMimeContract
    ) { uri ->
        if (uri == null) {
            pendingSave = null
            return@rememberLauncherForActivityResult
        }
        export("save") { file ->
            ArtifactExporter.writeToSafUri(context, uri) {
                file.content.toByteArray(Charsets.UTF_8)
            }.getOrThrow()
            exportNotice = "已保存 ${file.filename}"
        }
    }

    val rotation by animateFloatAsState(
        targetValue = if (flipped) 180f else 0f,
        animationSpec = tween(durationMillis = 360),
        label = "flashcard_3d_flip"
    )

    val headingTitle = data.title?.takeIf { it.isNotBlank() }
        ?: data.deck?.takeIf { it.isNotBlank() }
        ?: NativeWidgetKind.CARDS.label
    val deckSubtitle = data.deck?.takeIf { it.isNotBlank() && it != headingTitle }

    val cardRadius = colors.cardRadius
    Surface(
        modifier = modifier
            .fillMaxWidth()
            .biliSurfaceShadow(cornerRadius = cardRadius)
            .testTag(TAG_WIDGET_CARDS_CARD),
        shape = RoundedCornerShape(cardRadius),
        color = colors.card,
        contentColor = colors.textPrimary,
        border = biliSurfaceBorder(colors = colors),
        tonalElevation = 0.dp,
        shadowElevation = 0.dp
    ) {
        Column(modifier = Modifier.fillMaxWidth()) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(
                        start = BiliScriptSpacing.item,
                        end = BiliScriptSpacing.related,
                        top = BiliScriptSpacing.related,
                        bottom = BiliScriptSpacing.related
                    ),
                horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = headingTitle,
                        style = MaterialTheme.typography.titleSmall,
                        color = colors.textPrimary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                    if (deckSubtitle != null) {
                        Text(
                            text = deckSubtitle,
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.textFaint,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                    }
                }
                Text(
                    text = "${safeIndex + 1} / ${data.cards.size}",
                    style = tabularNumberStyle(MaterialTheme.typography.labelMedium),
                    color = colors.textSecondary,
                    maxLines = 1,
                    modifier = Modifier.testTag(TAG_WIDGET_CARDS_COUNTER)
                )
            }

            HorizontalDivider(thickness = 1.dp, color = colors.border)

            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(BiliScriptSpacing.item),
                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
            ) {
                val frontAnnotated = remember(card.front, colors.textPrimary, colors.accent) {
                    parseInlineMathToAnnotatedString(card.front, colors.textPrimary, colors.accent)
                }
                val backAnnotated = remember(card.back, colors.textPrimary, colors.accent) {
                    parseInlineMathToAnnotatedString(card.back, colors.textPrimary, colors.accent)
                }
                val toggleFlip = {
                    haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                    flipped = !flipped
                }

                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 152.dp)
                        .graphicsLayer {
                            rotationY = rotation
                            cameraDistance = 12f * density
                        }
                        .clip(RoundedCornerShape(BiliScriptRadius.sm))
                        .background(colors.surface2)
                        .testTag(TAG_WIDGET_CARDS_FACE)
                ) {
                    if (rotation <= 90f) {
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .heightIn(min = 152.dp)
                                .clickable(
                                    role = Role.Button,
                                    onClickLabel = "翻看背面",
                                    onClick = toggleFlip
                                )
                                .padding(BiliScriptSpacing.group)
                                .testTag(TAG_WIDGET_CARDS_FRONT),
                            verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
                        ) {
                            Text(
                                text = "正面 · 点击翻转",
                                style = MaterialTheme.typography.labelSmall,
                                color = colors.textFaint
                            )
                            Text(
                                text = frontAnnotated,
                                style = BiliScriptTheme.typography.emphasizedBody,
                                color = colors.textPrimary
                            )
                        }
                    } else {
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .heightIn(min = 152.dp)
                                .graphicsLayer { rotationY = 180f }
                                .clickable(
                                    role = Role.Button,
                                    onClickLabel = "翻回正面",
                                    onClick = toggleFlip
                                )
                                .padding(BiliScriptSpacing.group)
                                .testTag(TAG_WIDGET_CARDS_BACK),
                            verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
                        ) {
                            Text(
                                text = "背面 · 点击翻回",
                                style = MaterialTheme.typography.labelSmall,
                                color = colors.accent
                            )
                            Text(
                                text = backAnnotated,
                                style = MaterialTheme.typography.bodyMedium,
                                color = colors.textPrimary
                            )
                        }
                    }
                }

                if (card.tags.isNotEmpty() || card.timestamp != null) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        FlowRow(
                            modifier = Modifier.weight(1f),
                            horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail),
                            verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
                        ) {
                            card.tags.forEach { tag ->
                                Box(
                                    modifier = Modifier
                                        .clip(RoundedCornerShape(BiliScriptRadius.xs))
                                        .background(colors.surface2)
                                        .padding(horizontal = BiliScriptSpacing.related, vertical = BiliScriptSpacing.detail)
                                ) {
                                    Text(
                                        text = "#$tag",
                                        style = MaterialTheme.typography.labelSmall,
                                        color = colors.textSecondary,
                                        maxLines = 1
                                    )
                                }
                            }
                        }
                        val ts = card.timestamp
                        if (ts != null) {
                            WidgetTimestampPill(
                                seconds = ts,
                                onJumpToTime = onJumpToTime
                            )
                        }
                    }
                }

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    BiliTouchIconButton(
                        onClick = {
                            if (safeIndex > 0) {
                                haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                                currentIndex = safeIndex - 1
                            }
                        },
                        contentDescription = "上一张闪卡",
                        enabled = safeIndex > 0,
                        modifier = Modifier.testTag(TAG_WIDGET_CARDS_PREV)
                    ) {
                        Icon(
                            imageVector = Icons.Outlined.ChevronLeft,
                            contentDescription = null
                        )
                    }

                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail),
                        modifier = Modifier
                            .heightIn(min = BiliScriptTouchMin)
                            .clip(RoundedCornerShape(BiliScriptRadius.sm))
                            .clickable(role = Role.Button, onClick = toggleFlip)
                            .padding(horizontal = BiliScriptSpacing.item)
                            .testTag(TAG_WIDGET_CARDS_FLIP)
                    ) {
                        Icon(
                            imageVector = Icons.Outlined.Autorenew,
                            contentDescription = null,
                            tint = colors.accent,
                            modifier = Modifier.size(18.dp)
                        )
                        Text(
                            text = if (flipped) "翻回正面" else "翻看背面",
                            style = MaterialTheme.typography.labelLarge,
                            color = colors.accent
                        )
                    }

                    BiliTouchIconButton(
                        onClick = {
                            if (safeIndex < data.cards.lastIndex) {
                                haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                                currentIndex = safeIndex + 1
                            }
                        },
                        contentDescription = "下一张闪卡",
                        enabled = safeIndex < data.cards.lastIndex,
                        modifier = Modifier.testTag(TAG_WIDGET_CARDS_NEXT)
                    ) {
                        Icon(
                            imageVector = Icons.Outlined.ChevronRight,
                            contentDescription = null
                        )
                    }
                }
            }

            HorizontalDivider(thickness = 1.dp, color = colors.border)

            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = BiliScriptSpacing.item, vertical = BiliScriptSpacing.related),
                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
            ) {
                FlowRow(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related),
                    verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
                ) {
                    BiliSecondaryButton(
                        text = "分享 Anki TSV",
                        busy = exportingAction == "share",
                        onClick = {
                            if (exportingAction != null) return@BiliSecondaryButton
                            haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                            export("share") { file ->
                                ArtifactExporter.shareTempFile(
                                    context = context,
                                    fileName = file.filename,
                                    mimeType = ANKI_TSV_MIME_TYPE,
                                    chooserTitle = "分享 Anki 闪卡",
                                    bytesProvider = { file.content.toByteArray(Charsets.UTF_8) },
                                    onDispatchIntent = onShareTsvFile
                                ).getOrThrow()
                                exportNotice = "已准备分享 ${file.filename}"
                            }
                        },
                        leadingIcon = {
                            Icon(
                                imageVector = Icons.Outlined.Share,
                                contentDescription = null,
                                modifier = Modifier.size(16.dp)
                            )
                        },
                        modifier = Modifier.testTag(TAG_WIDGET_CARDS_SHARE_TSV)
                    )

                    BiliSecondaryButton(
                        text = "另存为 .tsv",
                        busy = exportingAction == "save",
                        onClick = {
                            if (exportingAction != null) return@BiliSecondaryButton
                            haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                            export("save") { file ->
                                ArtifactExporter.launchSafCreateDocument(
                                    launcher = safLauncher,
                                    fileName = file.filename,
                                    mimeType = ANKI_TSV_MIME_TYPE
                                ).getOrThrow()
                                pendingSave = file
                            }
                        },
                        leadingIcon = {
                            Icon(
                                imageVector = Icons.Outlined.SaveAlt,
                                contentDescription = null,
                                modifier = Modifier.size(16.dp)
                            )
                        },
                        modifier = Modifier.testTag(TAG_WIDGET_CARDS_SAVE_TSV)
                    )
                }

                val notice = exportNotice
                if (notice != null) {
                    Text(
                        text = notice,
                        style = MaterialTheme.typography.bodySmall,
                        color = if (exportError) colors.danger else colors.textSecondary,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis
                    )
                }
            }
        }
    }
}
