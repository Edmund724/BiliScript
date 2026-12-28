package com.biliscript.mobile.settings

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.theme.BiliConfirmDialog
import com.biliscript.mobile.theme.BiliDangerButton
import com.biliscript.mobile.theme.BiliPrimaryButton
import com.biliscript.mobile.theme.BiliScriptRadius
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliSecondaryButton
import com.biliscript.mobile.theme.BiliStatusDot
import com.biliscript.mobile.theme.BiliStatusTone
import com.biliscript.mobile.theme.ReaderIcons
import com.biliscript.mobile.theme.tabularNumberStyle

@Composable
internal fun StorageAccountSettingsPanel(
    settings: MobileSettings,
    cacheSize: String,
    clearingCache: Boolean,
    clearCacheFailed: Boolean,
    backupBusy: Boolean,
    backupFeedback: Pair<String, Boolean>?,
    onCacheLimitChange: (Int) -> Unit,
    onHistoryLimitChange: (Int) -> Unit,
    onClearDerivedCache: () -> Unit,
    onShareRedactedBackup: () -> Unit,
    onSaveRedactedBackup: () -> Unit,
    onImportBackupJson: () -> Unit,
    modifier: Modifier = Modifier
) {
    Column(
        modifier = modifier
            .fillMaxWidth()
            .testTag("settings_panel_storage"),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.section)
    ) {
        StorageCachePanel(
            cacheSize = cacheSize,
            clearingCache = clearingCache,
            clearCacheFailed = clearCacheFailed,
            onClearDerivedCache = onClearDerivedCache,
            cacheDescription = "不含字幕高亮与历史对话",
            clearDescription = "将清理视频历史记录、字幕、译文和总结。保留字幕高亮和历史对话。"
        ) {
            VideoCacheLimitRow(
                options = settings.options.videoCacheMb,
                selected = settings.videoCacheMaxMb,
                subtitle = "修改后立即生效，超出上限时优先清理最久未使用的缓存。",
                onSelect = onCacheLimitChange
            )

            SettingsDivider()

            ChatHistoryLimitRow(
                title = "历史会话保留上限",
                options = settings.options.chatHistoryMaxCount,
                selected = settings.chatHistoryMaxCount,
                onSelect = onHistoryLimitChange
            )

            SettingsDivider()
        }

        BackupActions(
            backupBusy, backupFeedback, onShareRedactedBackup, onSaveRedactedBackup, onImportBackupJson
        )
    }
}

@Composable
internal fun VideoCacheLimitRow(
    options: List<Int>, selected: Int, subtitle: String, enabled: Boolean = true, onSelect: (Int) -> Unit
) {
    SettingsPickerRow(
        title = "视频缓存上限",
        subtitle = subtitle,
        options = options.map { mb -> SettingsOption(mb, if (mb == 0) "不限" else formatCacheLimitMb(mb)) },
        selected = selected,
        onSelect = onSelect,
        enabled = enabled,
        testTag = "settings_video_cache_limit",
        searchKey = "storage.cacheMax"
    )
}

@Composable
internal fun ChatHistoryLimitRow(
    title: String, options: List<Int>, selected: Int, onSelect: (Int) -> Unit
) {
    SettingsPickerRow(
        title = title,
        options = options.map { count -> SettingsOption(count, if (count == 0) "不限" else "$count 条") },
        selected = selected,
        onSelect = onSelect,
        testTag = "settings_chat_history",
        searchKey = "storage.chatHistoryMax"
    )
}

@Composable
internal fun StorageCachePanel(
    cacheSize: String,
    clearingCache: Boolean,
    clearCacheFailed: Boolean,
    onClearDerivedCache: () -> Unit,
    cacheDescription: String,
    clearDescription: String,
    clearEnabled: Boolean = true,
    limits: @Composable () -> Unit = {}
) {
    val colors = BiliScriptTheme.colors
    var showClearCacheDialog by remember(clearEnabled) { mutableStateOf(false) }

    SettingsGroupCard(title = "存储与缓存") {
        limits()
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = "已用视频缓存",
                    style = MaterialTheme.typography.bodyLarge,
                    color = colors.textPrimary
                )
                Spacer(modifier = Modifier.height(BiliScriptSpacing.detail))
                Text(
                    text = cacheDescription,
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.textSecondary
                )
            }
            Text(
                text = cacheSize,
                style = tabularNumberStyle(MaterialTheme.typography.titleMedium),
                color = colors.textPrimary,
                modifier = Modifier.testTag("settings_cache_bytes")
            )
        }
        Spacer(modifier = Modifier.height(BiliScriptSpacing.item))
        BiliDangerButton(
            text = "清空视频缓存",
            onClick = { showClearCacheDialog = true },
            busy = clearingCache,
            enabled = clearEnabled,
            leadingIcon = {
                Icon(
                    imageVector = ReaderIcons.deleteSweep,
                    contentDescription = null,
                    modifier = Modifier.size(18.dp)
                )
            },
            modifier = Modifier
                .align(Alignment.End)
                .testTag("settings_clear_cache_button")
                .settingsSearchAnchor("storage.clearCache")
        )
        if (clearCacheFailed) {
            Spacer(modifier = Modifier.height(BiliScriptSpacing.related))
            BiliStatusDot(
                label = "无法确认清理结果，请重新打开设置查看缓存占用。",
                tone = BiliStatusTone.WARN
            )
        }
    }

    if (showClearCacheDialog) {
        BiliConfirmDialog(
            title = "清空视频缓存？",
            message = clearDescription,
            confirmLabel = "确认清空",
            destructive = true,
            busy = clearingCache,
            onConfirm = {
                showClearCacheDialog = false
                onClearDerivedCache()
            },
            onDismiss = { showClearCacheDialog = false }
        )
    }
}

@Composable
internal fun BackupActions(
    backupBusy: Boolean,
    backupFeedback: Pair<String, Boolean>?,
    onShareRedactedBackup: () -> Unit,
    onSaveRedactedBackup: () -> Unit,
    onImportBackupJson: () -> Unit
) {
    val colors = BiliScriptTheme.colors
    SettingsGroupCard(title = "配置备份与迁移") {
        Text(
            text = "导出的配置备份自动剔除所有 API 密钥与 B 站登录凭据，兼容桌面端导入；单文件上限 1 MB。",
            style = MaterialTheme.typography.bodySmall,
            color = colors.textSecondary
        )
        Spacer(modifier = Modifier.height(BiliScriptSpacing.item))
        BiliPrimaryButton(
            text = "分享脱敏配置 JSON",
            onClick = onShareRedactedBackup,
            busy = backupBusy,
            leadingIcon = {
                Icon(
                    imageVector = ReaderIcons.share,
                    contentDescription = null,
                    modifier = Modifier.size(18.dp)
                )
            },
            modifier = Modifier
                .fillMaxWidth()
                .testTag("settings_export_share_button")
                .settingsSearchAnchor("backup.share")
        )
        Spacer(modifier = Modifier.height(BiliScriptSpacing.related))
        FlowRow(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related),
            verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
        ) {
            BiliSecondaryButton(
                text = "另存到本地",
                onClick = onSaveRedactedBackup,
                enabled = !backupBusy,
                leadingIcon = {
                    Icon(
                        imageVector = ReaderIcons.download,
                        contentDescription = null,
                        modifier = Modifier.size(18.dp)
                    )
                },
                modifier = Modifier
                    .weight(1f).width(IntrinsicSize.Max)
                    .testTag("settings_export_saf_button")
                    .settingsSearchAnchor("backup.saveLocal")
            )
            BiliSecondaryButton(
                text = "导入配置 JSON",
                onClick = onImportBackupJson,
                enabled = !backupBusy,
                leadingIcon = {
                    Icon(
                        imageVector = ReaderIcons.upload,
                        contentDescription = null,
                        modifier = Modifier.size(18.dp)
                    )
                },
                modifier = Modifier
                    .weight(1f).width(IntrinsicSize.Max)
                    .testTag("settings_import_button")
                    .settingsSearchAnchor("backup.import")
            )
        }
        if (backupFeedback != null) {
            val (message, isError) = backupFeedback
            Spacer(modifier = Modifier.height(BiliScriptSpacing.item))
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(BiliScriptRadius.sm))
                    .background(if (isError) colors.warnSoft else colors.surface2)
                    .padding(BiliScriptSpacing.item)
                    .testTag("settings_backup_feedback"),
                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
            ) {
                BiliStatusDot(
                    label = if (isError) "操作未完成" else "已完成",
                    tone = if (isError) BiliStatusTone.WARN else BiliStatusTone.SUCCESS
                )
                Text(
                    text = message,
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.textPrimary
                )
            }
        }
    }
}
