package com.biliscript.mobile.settings

import androidx.compose.foundation.Image
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import com.biliscript.mobile.theme.BiliConfirmDialog
import com.biliscript.mobile.theme.BiliPrimaryButton
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliScriptTouchMin
import com.biliscript.mobile.theme.BiliSecondaryButton
import com.biliscript.mobile.theme.BiliSegmentOption
import com.biliscript.mobile.theme.BiliSegmentedControl
import com.biliscript.mobile.theme.cardRadius

@Composable
internal fun ReadingFontSettings(
    store: ReadingFontController,
    previewImage: (Int) -> ImageBitmap,
    onLicense: () -> Unit
) {
    val colors = BiliScriptTheme.colors
    var preview by rememberSaveable(store.installed) { mutableStateOf(false) }
    var confirmDelete by rememberSaveable { mutableStateOf(false) }
    SettingsGroupCard(
        title = "阅读字体",
        subtle = true,
        modifier = Modifier.settingsSearchAnchor("appearance.readingFont")
    ) {
        BiliSegmentedControl(
            options = listOf(BiliSegmentOption(false, "系统默认"), BiliSegmentOption(true, "MiSans")),
            selected = store.activeFamily != null,
            enabled = !store.busy,
            modifier = Modifier.testTag("settings_reading_font"),
            onSelect = { useMiSans ->
                when {
                    !useMiSans -> store.useSystem()
                    store.installed -> store.useMiSans()
                    else -> preview = true
                }
            }
        )
        if (store.installed) {
            Row(
                modifier = Modifier.fillMaxWidth().padding(top = BiliScriptSpacing.detail),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween
            ) {
                FontLicense(onLicense)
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
    if (preview && !store.installed) FontPreview(store, previewImage, onLicense) { preview = false }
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
private fun FontPreview(
    store: ReadingFontController,
    previewImage: (Int) -> ImageBitmap,
    onLicense: () -> Unit,
    onDismiss: () -> Unit
) {
    val colors = BiliScriptTheme.colors
    var size by rememberSaveable { mutableIntStateOf(15) }
    val image = remember(size) { previewImage(size) }
    val progress = store.progress
    val source = store.source
    val tenths = (source.compressedBytes + 50_000L) / 100_000L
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
                    "小米官方 · 下载 ${tenths / 10}.${tenths % 10} MB",
                    color = colors.textSecondary,
                    style = MaterialTheme.typography.bodyMedium
                )
                FontLicense(onLicense)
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
private fun FontLicense(onLicense: () -> Unit) {
    Row(
        modifier = Modifier
            .heightIn(min = BiliScriptTouchMin)
            .clickable(role = Role.Button, onClick = onLicense),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text(
            "MiSans 许可协议",
            color = BiliScriptTheme.colors.tintedAccentText,
            style = MaterialTheme.typography.labelLarge
        )
    }
}
