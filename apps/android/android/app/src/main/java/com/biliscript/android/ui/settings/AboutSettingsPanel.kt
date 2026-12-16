package com.biliscript.android.ui.settings

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.MenuBook
import androidx.compose.material.icons.automirrored.outlined.OpenInNew
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.biliscript.android.model.AboutInfoModel
import com.biliscript.android.model.ReleaseCheckCandidateModel
import com.biliscript.android.model.ReleaseCheckResultModel
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.theme.BiliPrimaryButton
import com.biliscript.android.ui.theme.BiliScriptRadius
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliScriptTouchMin
import com.biliscript.android.ui.theme.BiliSecondaryButton
import com.biliscript.android.ui.theme.BiliStatusDot
import com.biliscript.android.ui.theme.BiliStatusTone
import com.biliscript.android.ui.theme.BiliSurfaceCard
import com.biliscript.android.ui.theme.codeTextStyle
import com.biliscript.android.ui.theme.tabularNumberStyle
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

private const val COPY_FEEDBACK_DURATION_MS = 1800L

@Composable
internal fun AboutSettingsPanel(
    store: ReaderStore,
    versionName: String,
    versionCode: Long,
    modifier: Modifier = Modifier
) {
    val colors = BiliScriptTheme.colors
    val context = LocalContext.current
    val scope = rememberCoroutineScope()

    var aboutInfo by remember { mutableStateOf<AboutInfoModel?>(null) }
    var versionCopied by remember { mutableStateOf(false) }
    var checkingUpdate by remember { mutableStateOf(false) }
    var updateResult by remember { mutableStateOf<ReleaseCheckResultModel?>(null) }
    var linkError by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(store) {
        store.loadAboutInfo().onSuccess { info -> aboutInfo = info }
    }

    LaunchedEffect(versionCopied) {
        if (versionCopied) {
            delay(COPY_FEEDBACK_DURATION_MS)
            versionCopied = false
        }
    }

    fun openExternalUrl(url: String) {
        linkError = null
        val opened = launchExternalBrowser(context, url)
        if (!opened) {
            linkError = "未找到可用的浏览器打开外部链接。"
        }
    }

    fun copyDiagnosticVersion() {
        val clipboard = context.getSystemService(ClipboardManager::class.java)
        val diagnostic = formatAndroidDiagnosticInfo(versionName, versionCode)
        if (clipboard != null) {
            clipboard.setPrimaryClip(ClipData.newPlainText("BiliScript Version", diagnostic))
            versionCopied = true
        }
    }

    fun runUpdateCheck() {
        if (checkingUpdate) return
        checkingUpdate = true
        linkError = null
        scope.launch {
            val result = store.checkForUpdates(versionName)
            updateResult = result.getOrElse { error ->
                ReleaseCheckResultModel.Failure(
                    reason = "network",
                    message = error.message?.takeIf { it.isNotBlank() }
                        ?: "检查更新失败，请稍后重试或前往 Releases 查看。",
                    releasesUrl = ReleaseCheckCandidateModel.DEFAULT_RELEASES_URL
                )
            }
            checkingUpdate = false
        }
    }

    val info = aboutInfo

    Column(
        modifier = modifier
            .fillMaxWidth()
            .testTag("settings_panel_about"),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.section)
    ) {
        BiliSurfaceCard(modifier = Modifier.fillMaxWidth()) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)
            ) {
                Box(
                    contentAlignment = Alignment.Center,
                    modifier = Modifier
                        .size(44.dp)
                        .clip(RoundedCornerShape(BiliScriptRadius.md))
                        .background(colors.accentSoft)
                ) {
                    Icon(
                        imageVector = Icons.AutoMirrored.Outlined.MenuBook,
                        contentDescription = null,
                        tint = colors.accent,
                        modifier = Modifier.size(22.dp)
                    )
                }

                Column(
                    modifier = Modifier.weight(1f),
                    verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
                ) {
                    Text(
                        text = info?.appName ?: "BiliScript",
                        style = MaterialTheme.typography.titleMedium,
                        color = colors.textPrimary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                    Text(
                        text = info?.tagline ?: "Android 原生视频伴读工作台",
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.textSecondary
                    )
                }

                Surface(
                    onClick = ::copyDiagnosticVersion,
                    shape = RoundedCornerShape(BiliScriptRadius.pill),
                    color = if (versionCopied) colors.accentSoft else colors.surface2,
                    border = BorderStroke(1.dp, if (versionCopied) colors.accent else colors.border),
                    tonalElevation = 0.dp,
                    shadowElevation = 0.dp,
                    modifier = Modifier
                        .heightIn(min = 32.dp)
                        .testTag("settings_about_version")
                ) {
                    Box(
                        contentAlignment = Alignment.Center,
                        modifier = Modifier.padding(
                            horizontal = BiliScriptSpacing.item,
                            vertical = BiliScriptSpacing.detail
                        )
                    ) {
                        Text(
                            text = if (versionCopied) "已复制" else "v$versionName",
                            style = tabularNumberStyle(MaterialTheme.typography.labelMedium),
                            color = if (versionCopied) colors.accent else colors.textSecondary,
                            maxLines = 1
                        )
                    }
                }
            }

            SettingsDivider()

            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = BiliScriptTouchMin),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween
            ) {
                Text(
                    text = "版本更新",
                    style = MaterialTheme.typography.bodyLarge,
                    color = colors.textPrimary
                )
                BiliSecondaryButton(
                    text = if (updateResult is ReleaseCheckResultModel.Failure) "重新检查" else "检查更新",
                    onClick = ::runUpdateCheck,
                    busy = checkingUpdate,
                    modifier = Modifier.testTag("settings_about_check_update")
                )
            }

            updateResult?.let { currentResult ->
                Spacer(modifier = Modifier.height(BiliScriptSpacing.item))
                AboutUpdateFeedbackBlock(
                    result = currentResult,
                    onOpenUrl = ::openExternalUrl
                )
            }

            linkError?.let { errorText ->
                Spacer(modifier = Modifier.height(BiliScriptSpacing.related))
                Text(
                    text = errorText,
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.danger
                )
            }
        }

        if (info != null && info.links.isNotEmpty()) {
            SettingsGroupCard(
                title = "相关链接",
                contentPadding = PaddingValues(0.dp)
            ) {
                info.links.forEachIndexed { index, link ->
                    if (index > 0) {
                        SettingsRowDivider(
                            startIndent = BiliScriptSpacing.group,
                            endIndent = BiliScriptSpacing.group
                        )
                    }
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 56.dp)
                            .testTag("settings_about_link_${link.id}")
                            .clickable(role = Role.Button) { openExternalUrl(link.url) }
                            .padding(horizontal = BiliScriptSpacing.group, vertical = BiliScriptSpacing.item),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)
                    ) {
                        Column(
                            modifier = Modifier.weight(1f),
                            verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
                        ) {
                            Text(
                                text = link.label,
                                style = MaterialTheme.typography.bodyLarge,
                                color = colors.textPrimary,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                            if (link.subtitle.isNotBlank()) {
                                Text(
                                    text = link.subtitle,
                                    style = MaterialTheme.typography.bodySmall,
                                    color = colors.textSecondary,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis
                                )
                            }
                        }
                        Icon(
                            imageVector = Icons.AutoMirrored.Outlined.OpenInNew,
                            contentDescription = null,
                            tint = colors.textFaint,
                            modifier = Modifier.size(18.dp)
                        )
                    }
                }
            }
        }

        if (info != null) {
            SettingsCollapsibleCard(
                title = "开源协议与致谢",
                statusText = "MIT",
                triggerTestTag = "settings_about_license_collapsible"
            ) {
                if (info.attributions.isNotEmpty()) {
                    Text(
                        text = "开源致谢",
                        style = MaterialTheme.typography.labelMedium,
                        color = colors.textSecondary
                    )
                    Spacer(modifier = Modifier.height(BiliScriptSpacing.detail))
                    info.attributions.forEach { item ->
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .heightIn(min = 36.dp)
                                .clip(RoundedCornerShape(BiliScriptRadius.xs))
                                .clickable(role = Role.Button) { openExternalUrl(item.url) }
                                .padding(vertical = BiliScriptSpacing.detail),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.SpaceBetween
                        ) {
                            Text(
                                text = item.name,
                                style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.Medium),
                                color = colors.accent,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f, fill = false)
                            )
                            Spacer(modifier = Modifier.size(BiliScriptSpacing.related))
                            Text(
                                text = item.role,
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.textSecondary,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                        }
                    }
                    Spacer(modifier = Modifier.height(BiliScriptSpacing.item))
                }

                Text(
                    text = info.licenseName,
                    style = MaterialTheme.typography.labelMedium,
                    color = colors.textSecondary
                )
                Spacer(modifier = Modifier.height(BiliScriptSpacing.detail))
                Text(
                    text = info.licenseText,
                    style = codeTextStyle(MaterialTheme.typography.bodySmall),
                    color = colors.textSecondary,
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(BiliScriptRadius.sm))
                        .background(colors.surface2)
                        .padding(BiliScriptSpacing.item)
                        .testTag("settings_about_license_text")
                )
                Spacer(modifier = Modifier.height(BiliScriptSpacing.item))
                BiliSecondaryButton(
                    text = "查看 GitHub LICENSE 原文",
                    onClick = { openExternalUrl(info.licenseUrl) }
                )
            }
        }

        if (info != null && info.disclaimers.isNotEmpty()) {
            SettingsGroupCard(
                title = "免责声明",
                modifier = Modifier.testTag("settings_about_disclaimer")
            ) {
                info.disclaimers.forEachIndexed { index, item ->
                    if (index > 0) {
                        SettingsDivider()
                    }
                    Text(
                        text = item.title,
                        style = MaterialTheme.typography.bodyLarge.copy(fontWeight = FontWeight.Medium),
                        color = colors.textPrimary
                    )
                    Spacer(modifier = Modifier.height(BiliScriptSpacing.detail))
                    Text(
                        text = item.body,
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.textSecondary
                    )
                }
            }
        }
    }
}

@Composable
private fun AboutUpdateFeedbackBlock(
    result: ReleaseCheckResultModel,
    onOpenUrl: (String) -> Unit
) {
    val colors = BiliScriptTheme.colors
    val containerColor = when (result) {
        is ReleaseCheckResultModel.Failure -> colors.dangerSoft
        else -> colors.surface2
    }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(BiliScriptRadius.sm))
            .background(containerColor)
            .padding(BiliScriptSpacing.item)
            .testTag("settings_about_update_feedback"),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
    ) {
        when (result) {
            is ReleaseCheckResultModel.UpToDate -> {
                val datePart = result.latest.publishedDate.takeIf { it.isNotBlank() }?.let { " · $it" }.orEmpty()
                BiliStatusDot(
                    label = "已是最新版本（v${result.currentVersion}$datePart）",
                    tone = BiliStatusTone.SUCCESS
                )
            }
            is ReleaseCheckResultModel.UpdateAvailable -> {
                val datePart = result.latest.publishedDate.takeIf { it.isNotBlank() }?.let { " · $it" }.orEmpty()
                BiliStatusDot(
                    label = "发现新版本 v${result.latest.version}$datePart",
                    tone = BiliStatusTone.ACCENT
                )
                if (result.latest.title.isNotBlank()) {
                    Text(
                        text = result.latest.title,
                        style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.Medium),
                        color = colors.textPrimary
                    )
                }
                if (result.latest.summary.isNotBlank()) {
                    Text(
                        text = result.latest.summary,
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.textSecondary,
                        maxLines = 4,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.testTag("settings_about_update_summary")
                    )
                }
                BiliPrimaryButton(
                    text = "前往 GitHub Releases 下载",
                    onClick = { onOpenUrl(result.latest.htmlUrl) },
                    modifier = Modifier.testTag("settings_about_update_open_release")
                )
            }
            is ReleaseCheckResultModel.NoMatchingRelease -> {
                BiliStatusDot(
                    label = "暂无已发布的 Android 正式安装包",
                    tone = BiliStatusTone.NEUTRAL
                )
                Text(
                    text = result.message,
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.textPrimary
                )
                BiliSecondaryButton(
                    text = "前往 GitHub Releases",
                    onClick = { onOpenUrl(result.releasesUrl) },
                    modifier = Modifier.testTag("settings_about_update_open_release")
                )
            }
            is ReleaseCheckResultModel.Failure -> {
                BiliStatusDot(
                    label = "检查更新未完成",
                    tone = BiliStatusTone.DANGER
                )
                Text(
                    text = result.message,
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.textPrimary
                )
                BiliSecondaryButton(
                    text = "前往 Releases 手动查看",
                    onClick = { onOpenUrl(result.releasesUrl) },
                    modifier = Modifier.testTag("settings_about_update_open_release")
                )
            }
        }
    }
}

internal fun launchExternalBrowser(context: Context, url: String): Boolean {
    val uri = runCatching { Uri.parse(url) }.getOrNull() ?: return false
    if (uri.scheme != "https" && uri.scheme != "http") return false
    val intent = Intent(Intent.ACTION_VIEW, uri).apply {
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }
    return runCatching {
        context.startActivity(intent)
        true
    }.getOrDefault(false)
}
