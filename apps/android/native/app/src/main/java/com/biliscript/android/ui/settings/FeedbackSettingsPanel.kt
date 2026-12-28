package com.biliscript.android.ui.settings

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.Icon
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.biliscript.android.FeedbackLog
import com.biliscript.android.FeedbackSnapshot
import com.biliscript.android.export.ArtifactExporter
import com.biliscript.mobile.settings.SettingsGroupCard
import com.biliscript.mobile.settings.SettingsToggleRow
import com.biliscript.mobile.settings.settingsSearchAnchor
import com.biliscript.mobile.theme.BiliConfirmDialog
import com.biliscript.mobile.theme.BiliDangerButton
import com.biliscript.mobile.theme.BiliLazyColumn
import com.biliscript.mobile.theme.BiliPrimaryButton
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliSecondaryButton
import com.biliscript.mobile.theme.BiliSegmentedListItem
import com.biliscript.mobile.theme.ReaderIcons
import com.biliscript.mobile.theme.dialogShape
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private const val SUBJECT = "BiliScript 问题反馈"

internal fun feedbackIntent(email: String, summary: String): Intent {
    val body = if (summary.isEmpty()) "" else "\r\n\r\n" + summary.replace("\n", "\r\n")
    val query = "?subject=${Uri.encode(SUBJECT)}" + if (body.isEmpty()) "" else "&body=${Uri.encode(body)}"
    return Intent(Intent.ACTION_SENDTO, Uri.parse("mailto:$email$query")).apply {
        putExtra(Intent.EXTRA_EMAIL, arrayOf(email))
        putExtra(Intent.EXTRA_SUBJECT, SUBJECT)
        if (body.isNotEmpty()) putExtra(Intent.EXTRA_TEXT, body)
    }
}

@Composable
internal fun SettingsTextDialog(title: String, paragraphs: List<String>, onDismiss: () -> Unit) {
    val colors = BiliScriptTheme.colors
    AlertDialog(
        onDismissRequest = onDismiss,
        shape = colors.dialogShape,
        containerColor = colors.elevated,
        titleContentColor = colors.textPrimary,
        textContentColor = colors.textSecondary,
        title = { Text(title, style = BiliScriptTheme.typography.dialogTitle) },
        text = {
            BiliLazyColumn(
                modifier = Modifier.fillMaxWidth().heightIn(max = 480.dp).testTag("settings_text_preview"),
                compact = true,
                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)
            ) {
                items(paragraphs) {
                    SelectionContainer { Text(it, style = MaterialTheme.typography.bodySmall) }
                }
            }
        },
        confirmButton = {
            BiliSecondaryButton("关闭", onDismiss, Modifier.testTag("settings_text_close"))
        }
    )
}

private enum class LogAction { CLEAR, DISABLE }

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
internal fun FeedbackSettingsPanel(log: FeedbackLog, versionName: String, versionCode: Long) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val colors = BiliScriptTheme.colors
    val environment = formatAndroidDiagnosticInfo(versionName, versionCode)
    var snapshot by remember(log) { mutableStateOf<FeedbackSnapshot?>(null) }
    var include by rememberSaveable { mutableStateOf(true) }
    var showLog by remember { mutableStateOf(false) }
    var confirm by remember { mutableStateOf<LogAction?>(null) }
    var message by remember { mutableStateOf<String?>(null) }
    var readFailed by remember { mutableStateOf(false) }
    var pendingExport by remember { mutableStateOf<List<String>?>(null) }
    var exporting by remember { mutableStateOf(false) }

    LaunchedEffect(log) {
        log.changes.collect {
            try {
                snapshot = log.snapshot()
                readFailed = false
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                snapshot = null
                readFailed = true
            }
        }
    }

    fun changeLog(operation: suspend () -> Unit) {
        scope.launch {
            message = null
            try {
                pendingExport = null
                operation()
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                message = "无法修改诊断日志，请检查设备存储后重试。"
            }
        }
    }

    val saveFile = rememberLauncherForActivityResult(ArtifactExporter.CreateDocumentWithMimeContract) { uri ->
        val records = pendingExport
        pendingExport = null
        if (uri == null) return@rememberLauncherForActivityResult
        if (records == null) {
            message = "预览已失效，请重新查看并导出诊断日志。"
            return@rememberLauncherForActivityResult
        }
        exporting = true
        scope.launch {
            val result = ArtifactExporter.writeToSafUri(context, uri) {
                (environment + "\n\n" + records.joinToString("\n")).toByteArray()
            }
            message = if (result.isSuccess) "已保存诊断日志。" else "无法保存日志，请检查存储空间或更换保存位置。"
            exporting = false
        }
    }

    fun open(url: String) {
        message = if (launchExternalBrowser(context, url)) null else "无法打开链接，请安装浏览器后重试。"
    }

    Column(
        modifier = Modifier.fillMaxWidth().testTag("settings_panel_feedback"),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.section)
    ) {
        if (readFailed) {
            Text("无法读取诊断日志，请检查设备存储后重新打开帮助与反馈。", color = colors.warn)
        }
        val state = snapshot
        if (state == null && !readFailed) return@Column
        val records = state?.records.orEmpty()
        val summary = if (include) listOfNotNull(environment, records.firstOrNull()).joinToString("\n") else ""
        Column(verticalArrangement = Arrangement.spacedBy(ListItemDefaults.SegmentedGap)) {
            BiliSegmentedListItem(
                index = 0, count = 2, title = "B 站视频评论区",
                subtitle = "优先反馈常规问题与建议。公开讨论，请勿发布个人信息或密钥。",
                onClick = { open(log.videoCommentsUrl) },
                modifier = Modifier.testTag("settings_feedback_video_comments")
            ) { Icon(ReaderIcons.openInNew, null, Modifier.size(20.dp)) }
            BiliSegmentedListItem(
                index = 1, count = 2, title = "GitHub Issues",
                subtitle = "公开讨论，请勿发布个人信息或密钥。",
                onClick = { open(log.issuesUrl) },
                modifier = Modifier.testTag("settings_feedback_issues")
            ) { Icon(ReaderIcons.openInNew, null, Modifier.size(20.dp)) }
        }

        SettingsGroupCard("邮件反馈") {
            SelectionContainer {
                Text(log.email, color = colors.textPrimary, style = BiliScriptTheme.typography.emphasizedBody)
            }
            SettingsToggleRow(
                title = if (records.isEmpty()) "附上环境信息" else "附上环境和最近一次故障",
                checked = include,
                onCheckedChange = { include = it },
                testTag = "settings_feedback_include"
            )
            if (include) {
                Text(
                    summary, color = colors.textSecondary, style = MaterialTheme.typography.bodySmall,
                    modifier = Modifier.testTag("settings_feedback_summary")
                )
            }
            Spacer(Modifier.height(BiliScriptSpacing.item))
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related),
                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
            ) {
                BiliPrimaryButton(
                    text = "写邮件",
                    onClick = {
                        message = runCatching { context.startActivity(feedbackIntent(log.email, summary)) }
                            .exceptionOrNull()?.let { "无法打开邮件应用，请复制反馈信息，在常用邮箱中撰写邮件。" }
                    },
                    modifier = Modifier.weight(1f).testTag("settings_feedback_email").settingsSearchAnchor("feedback.open")
                )
                BiliSecondaryButton(
                    text = "复制反馈信息",
                    onClick = {
                        message = runCatching {
                            val clipboard = checkNotNull(context.getSystemService(ClipboardManager::class.java))
                            val text = listOf(log.email, SUBJECT, summary).joinToString("\n").trimEnd()
                            clipboard.setPrimaryClip(ClipData.newPlainText(SUBJECT, text))
                            "已复制反馈信息。"
                        }.getOrElse { "无法复制反馈信息，请长按邮箱地址手动复制。" }
                    },
                    modifier = Modifier.weight(1f).testTag("settings_feedback_copy")
                )
            }
            message?.let {
                Spacer(Modifier.height(BiliScriptSpacing.related))
                Text(
                    it, style = MaterialTheme.typography.bodySmall, color = colors.textSecondary,
                    modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite }
                )
            }
        }

        Column(verticalArrangement = Arrangement.spacedBy(ListItemDefaults.SegmentedGap)) {
            BiliSegmentedListItem(
                index = 0, count = 1, title = "排障指南",
                onClick = { open(log.guideUrl) },
                modifier = Modifier.testTag("settings_feedback_guide")
            ) { Icon(ReaderIcons.openInNew, null, Modifier.size(20.dp)) }
        }

        if (state == null) return@Column
        SettingsGroupCard("诊断日志") {
            SettingsToggleRow(
                title = "在本机记录故障",
                subtitle = "${records.size} 条 · ${formatByteCount(state.usedBytes)} / ${formatByteCount(log.maxBytes)} · 保留 ${log.maxDays} 天",
                checked = state.enabled,
                onCheckedChange = { enabled ->
                    if (enabled) changeLog { log.enable() } else confirm = LogAction.DISABLE
                },
                testTag = "settings_feedback_record"
            )
            Spacer(Modifier.height(BiliScriptSpacing.item))
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related),
                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
            ) {
                BiliSecondaryButton(
                    "查看", { showLog = true }, Modifier.weight(1f).testTag("settings_feedback_preview"),
                    enabled = records.isNotEmpty()
                )
                BiliSecondaryButton(
                    "导出", {
                        message = null
                        pendingExport = records
                        ArtifactExporter.launchSafCreateDocument(
                            saveFile, "BiliScript-Android-日志.txt", "text/plain"
                        ).onFailure {
                            pendingExport = null
                            message = "无法打开文件选择器，请检查系统文件应用后重试。"
                        }
                    },
                    Modifier.weight(1f).testTag("settings_feedback_export"), enabled = records.isNotEmpty(), busy = exporting
                )
                BiliDangerButton(
                    "清空", { confirm = LogAction.CLEAR }, Modifier.weight(1f).testTag("settings_feedback_clear"),
                    enabled = records.isNotEmpty() && !exporting
                )
            }
        }
        if (showLog) {
            SettingsTextDialog("诊断日志", listOf(environment) + records) { showLog = false }
        }
    }

    confirm?.let { action ->
        val disable = action == LogAction.DISABLE
        BiliConfirmDialog(
            title = if (disable) "关闭记录并清空日志？" else "清空诊断日志？",
            message = if (disable) "将删除本机诊断日志，并停止记录新故障。已导出的文件会保留。"
                else "将删除本机所有诊断日志。已导出的文件会保留。",
            confirmLabel = if (disable) "关闭并清空" else "清空",
            onConfirm = {
                confirm = null
                changeLog { log.clear(disable) }
            },
            onDismiss = { confirm = null },
            destructive = true,
            confirmModifier = Modifier.testTag("settings_feedback_confirm")
        )
    }
}

@Composable
internal fun ThirdPartyNotices(onDismiss: () -> Unit) {
    val assets = LocalContext.current.assets
    var sections by remember { mutableStateOf(listOf("正在读取第三方声明…")) }
    LaunchedEffect(assets) {
        sections = withContext(Dispatchers.IO) {
            try {
                assets.open("third-party-notices.txt").bufferedReader().useLines { lines ->
                    lines.chunked(20).map { it.joinToString("\n") }.toList()
                }
            } catch (_: java.io.IOException) {
                listOf("无法读取随安装包提供的第三方声明，请重新安装完整版本。")
            }
        }
    }
    SettingsTextDialog("第三方声明", sections, onDismiss)
}
