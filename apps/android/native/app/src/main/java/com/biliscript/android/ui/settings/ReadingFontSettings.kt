package com.biliscript.android.ui.settings

import android.content.Context
import android.content.Intent
import android.graphics.BitmapFactory
import android.widget.Toast
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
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
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.core.content.FileProvider
import androidx.core.net.toUri
import com.biliscript.android.R
import com.biliscript.android.ReadingFontStore
import com.biliscript.android.export.ArtifactExporter
import com.biliscript.android.ui.theme.BiliConfirmDialog
import com.biliscript.android.ui.theme.BiliPrimaryButton
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliScriptTouchMin
import com.biliscript.android.ui.theme.BiliSecondaryButton
import com.biliscript.android.ui.theme.BiliSegmentOption
import com.biliscript.android.ui.theme.BiliSegmentedControl
import com.biliscript.android.ui.theme.readingFontStore
import com.biliscript.android.ui.theme.cardRadius
import java.util.Locale
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@Composable
internal fun ReadingFontSettings(store: ReadingFontStore = readingFontStore()) {
    val colors = BiliScriptTheme.colors
    var preview by rememberSaveable(store.installed) { mutableStateOf(false) }
    var confirmDelete by rememberSaveable { mutableStateOf(false) }
    SettingsGroupCard(
        title = "阅读字体",
        subtle = true,
        modifier = Modifier.settingsSearchAnchor("appearance.readingFont")
    ) {
        ReadingFontChoices(useMiSans = store.activeFamily != null, enabled = !store.busy) { useMiSans ->
            when {
                !useMiSans -> store.useSystem()
                store.installed -> store.useMiSans()
                else -> preview = true
            }
        }
        if (store.installed) {
            Row(
                modifier = Modifier.fillMaxWidth().padding(top = BiliScriptSpacing.detail),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween
            ) {
                FontLicense(store)
                Text(
                    "删除字体",
                    style = MaterialTheme.typography.labelLarge,
                    color = colors.danger,
                    modifier = Modifier
                        .clickable(enabled = !store.busy, role = Role.Button) { confirmDelete = true }
                        .padding(vertical = BiliScriptSpacing.item)
                )
            }
        }
        if (!preview) {
            store.progress?.let {
                Text("MiSans 下载中 $it%", color = colors.textSecondary, style = MaterialTheme.typography.bodySmall)
            }
            store.error?.let {
                Text(it, color = colors.danger, style = MaterialTheme.typography.bodySmall)
            }
        }
    }
    if (preview && !store.installed) FontPreview(store) { preview = false }
    if (confirmDelete) {
        BiliConfirmDialog(
            title = "删除 MiSans 字体？",
            message = "阅读字体将切换为系统默认。再次使用 MiSans 需要重新下载。",
            confirmLabel = "删除",
            onConfirm = {
                confirmDelete = false
                store.delete()
            },
            onDismiss = { confirmDelete = false },
            destructive = true
        )
    }
}

@Composable
private fun ReadingFontChoices(useMiSans: Boolean, enabled: Boolean, onSelect: (Boolean) -> Unit) {
    val colors = BiliScriptTheme.colors
    val haptic = LocalHapticFeedback.current
    val rtl = LocalLayoutDirection.current == LayoutDirection.Rtl
    val select by rememberUpdatedState(onSelect)
    var preview by remember(enabled, useMiSans) { mutableStateOf<Boolean?>(null) }
    val shape = RoundedCornerShape(14.dp)
    Row(
        modifier = Modifier.fillMaxWidth().testTag("settings_reading_font").selectableGroup()
            .pointerInput(enabled, useMiSans, rtl) {
                if (!enabled) return@pointerInput
                detectHorizontalDragGestures(
                    onDragCancel = { preview = null },
                    onDragEnd = {
                        preview?.takeIf { it != useMiSans }?.let(select)
                        preview = null
                    }
                ) { change, _ ->
                    val next = (change.position.x >= size.width / 2f) != rtl
                    if (next != (preview ?: useMiSans)) haptic.performHapticFeedback(HapticFeedbackType.SegmentTick)
                    preview = next
                }
            },
        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
    ) {
        listOf(false, true).forEach { miSans ->
            val selected = miSans == useMiSans
            val active = miSans == (preview ?: useMiSans)
            Surface(
                modifier = Modifier.weight(1f).clip(shape)
                    .selectable(selected, enabled = enabled, role = Role.RadioButton) {
                        if (!selected) onSelect(miSans)
                    },
                shape = shape,
                color = if (active) colors.accentSoft else colors.card,
                border = if (active) null else BorderStroke(1.dp, colors.border),
                contentColor = when {
                    !enabled -> colors.textFaint
                    active -> colors.tintedAccentText
                    else -> colors.textSecondary
                }
            ) {
                Row(
                    modifier = Modifier.heightIn(min = BiliScriptTouchMin).padding(horizontal = BiliScriptSpacing.detail),
                    horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail, Alignment.CenterHorizontally),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    if (active) Icon(painterResource(R.drawable.ms_check), null, Modifier.size(18.dp))
                    Text(
                        text = if (miSans) "MiSans" else "系统默认",
                        style = BiliScriptTheme.typography.segment(active, compact = false)
                    )
                }
            }
        }
    }
}

@Composable
private fun FontPreview(store: ReadingFontStore, onDismiss: () -> Unit) {
    val colors = BiliScriptTheme.colors
    val context = LocalContext.current
    var size by rememberSaveable { mutableIntStateOf(15) }
    val image = remember(size) {
        context.assets.open("reading-font/sample-$size.webp").use { BitmapFactory.decodeStream(it).asImageBitmap() }
    }
    val progress = store.progress
    val source = store.source
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = colors.elevated,
        shape = RoundedCornerShape(colors.cardRadius),
        title = { Text("MiSans", color = colors.textPrimary, style = MaterialTheme.typography.titleLarge) },
        text = {
            Column(
                Modifier.fillMaxWidth().verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)
            ) {
                BiliSegmentedControl(
                    options = listOf(BiliSegmentOption(15, "15 px"), BiliSegmentOption(20, "20 px")),
                    selected = size,
                    onSelect = { size = it },
                    compact = true
                )
                Image(
                    bitmap = image,
                    contentDescription = source.sample,
                    modifier = Modifier.fillMaxWidth().testTag("reading_font_preview_$size"),
                    contentScale = ContentScale.FillWidth,
                    colorFilter = ColorFilter.tint(colors.textPrimary)
                )
                Text(
                    String.format(Locale.ROOT, "小米官方 · 下载 %.1f MB", source.compressedBytes / 1_000_000.0),
                    color = colors.textSecondary,
                    style = MaterialTheme.typography.bodyMedium
                )
                FontLicense(store)
                store.error?.let { Text(it, color = colors.danger, style = MaterialTheme.typography.bodySmall) }
            }
        },
        confirmButton = {
            BiliPrimaryButton(
                text = when {
                    progress == 100 -> "校验中"
                    progress != null -> "下载中 $progress%"
                    store.error != null -> "重试下载"
                    else -> "下载并使用"
                },
                busy = store.busy,
                onClick = store::download
            )
        },
        dismissButton = { BiliSecondaryButton(if (store.busy) "收起" else "取消", onClick = onDismiss) }
    )
}

@Composable
private fun FontLicense(store: ReadingFontStore) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    Row(
        modifier = Modifier
            .heightIn(min = BiliScriptTouchMin)
            .clickable(role = Role.Button) { scope.launch { openLicense(context, store.source.licenseUrl) } },
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text(
            "MiSans 许可协议",
            color = BiliScriptTheme.colors.tintedAccentText,
            style = MaterialTheme.typography.labelLarge
        )
    }
}

private suspend fun openLicense(context: Context, officialUrl: String) {
    try {
        val uri = withContext(Dispatchers.IO) {
            val name = "MiSans-LICENSE.pdf"
            val bytes = context.assets.open("reading-font/$name").use { it.readBytes() }
            val file = ArtifactExporter.writeTempExportFile(context, name, bytes)
            FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
        }
        val intent = Intent(Intent.ACTION_VIEW)
            .setDataAndType(uri, "application/pdf")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        ArtifactExporter.launchIntentSafely(context, intent)
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (_: Exception) {
        try {
            ArtifactExporter.launchIntentSafely(context, Intent(Intent.ACTION_VIEW, officialUrl.toUri()))
        } catch (_: Exception) {
            Toast.makeText(context, "无法打开 MiSans 许可协议，请安装 PDF 阅读器后重试。", Toast.LENGTH_LONG).show()
        }
    }
}
