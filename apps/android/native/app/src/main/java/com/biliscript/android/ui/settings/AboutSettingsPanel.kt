package com.biliscript.android.ui.settings

import com.biliscript.mobile.settings.settingsSearchAnchor
import com.biliscript.mobile.settings.SettingsGroupCard
import com.biliscript.mobile.settings.SettingsDivider
import com.biliscript.mobile.settings.SettingsCollapsibleCard
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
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
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.LineBreak
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.biliscript.android.R
import com.biliscript.android.model.AboutInfoModel
import com.biliscript.android.model.ReleaseCheckCandidateModel
import com.biliscript.android.model.ReleaseCheckResultModel
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.theme.BiliAppIcon
import com.biliscript.mobile.theme.BiliPrimaryButton
import com.biliscript.mobile.theme.BiliScriptRadius
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliSecondaryButton
import com.biliscript.mobile.theme.BiliSectionHeader
import com.biliscript.android.ui.theme.BiliSegmentedListItem
import com.biliscript.mobile.theme.BiliStatusDot
import com.biliscript.mobile.theme.BiliStatusTone
import com.biliscript.mobile.theme.BiliSurfaceCard
import com.biliscript.mobile.theme.codeTextStyle
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

private const val COPY_FEEDBACK_DURATION_MS = 1800L

private val ReleaseCheckCandidateModel.fromCnb: Boolean
    get() = Uri.parse(htmlUrl).host == "cnb.cool"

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
        updateResult = null
        linkError = null
        scope.launch {
            val result = store.checkForUpdates(versionName)
            updateResult = result.getOrElse {
                ReleaseCheckResultModel.Failure(
                    reason = "network",
                    message = "检查更新失败，请稍后重试或前往 Releases 查看。",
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
                BiliAppIcon()
                Column(
                    modifier = Modifier.weight(1f),
                    verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
                ) {
                    Text(
                        text = info?.appName ?: "BiliScript",
                        style = BiliScriptTheme.typography.brand,
                        color = colors.textPrimary,
                        modifier = Modifier.semantics { heading() }
                    )
                    Text(
                        text = info?.tagline ?: "Android 原生视频伴读工作台",
                        style = MaterialTheme.typography.bodySmall.copy(lineBreak = LineBreak.Heading),
                        color = colors.textSecondary
                    )
                }
            }
            Spacer(Modifier.height(BiliScriptSpacing.group))
            FlowRow(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related, Alignment.CenterHorizontally),
                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
            ) {
                BiliSecondaryButton(
                    text = if (versionCopied) "已复制" else "v$versionName",
                    onClick = ::copyDiagnosticVersion,
                    leadingIcon = {
                        Icon(
                            painterResource(if (versionCopied) R.drawable.ms_check else R.drawable.ms_content_copy),
                            contentDescription = null,
                            modifier = Modifier.size(18.dp)
                        )
                    },
                    modifier = Modifier
                        .weight(1f)
                        .testTag("settings_about_version")
                        .settingsSearchAnchor("about.copyVersion")
                        .semantics {
                            onClick(label = "复制版本信息", action = null)
                            liveRegion = LiveRegionMode.Polite
                        }
                )
                val checkModifier = Modifier.weight(1f)
                    .testTag("settings_about_check_update")
                    .settingsSearchAnchor("about.checkUpdate")
                BiliSecondaryButton(
                    text = if (updateResult is ReleaseCheckResultModel.Failure ||
                        updateResult is ReleaseCheckResultModel.UpdateAvailable
                    ) "重新检查" else "检查更新",
                    onClick = ::runUpdateCheck,
                    busy = checkingUpdate,
                    modifier = checkModifier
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
                    color = colors.warn
                )
            }
        }

        if (info != null && info.links.isNotEmpty()) {
            Column {
                BiliSectionHeader(title = "相关链接")
                Spacer(Modifier.height(BiliScriptSpacing.related))
                Column(verticalArrangement = Arrangement.spacedBy(ListItemDefaults.SegmentedGap)) {
                    info.links.forEachIndexed { index, link ->
                        BiliSegmentedListItem(
                            index = index,
                            count = info.links.size,
                            title = link.label,
                            subtitle = link.subtitle,
                            modifier = Modifier.testTag("settings_about_link_${link.id}"),
                            onClick = { openExternalUrl(link.url) }
                        ) {
                            Icon(painterResource(R.drawable.ms_open_in_new), null, Modifier.size(20.dp))
                        }
                    }
                }
            }
        }

        if (info != null) {
            SettingsCollapsibleCard(
                title = "开源协议与致谢",
                statusText = "MITNC-1.0",
                triggerTestTag = "settings_about_license_collapsible",
                searchKey = "about.license"
            ) {
                if (info.attributions.isNotEmpty()) {
                    Text(
                        text = "开源致谢",
                        style = MaterialTheme.typography.labelMedium,
                        color = colors.textSecondary
                    )
                    Spacer(modifier = Modifier.height(BiliScriptSpacing.detail))
                    Column(verticalArrangement = Arrangement.spacedBy(ListItemDefaults.SegmentedGap)) {
                        info.attributions.forEachIndexed { index, item ->
                            BiliSegmentedListItem(
                                index = index,
                                count = info.attributions.size,
                                title = item.name,
                                subtitle = item.role,
                                onClick = { openExternalUrl(item.url) }
                            ) {
                                Icon(painterResource(R.drawable.ms_open_in_new), null, Modifier.size(20.dp))
                            }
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
                        style = BiliScriptTheme.typography.emphasizedBody,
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
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(MaterialTheme.shapes.medium)
            .background(
                if (result is ReleaseCheckResultModel.UpdateAvailable) MaterialTheme.colorScheme.primaryContainer
                else colors.surface2
            )
            .padding(BiliScriptSpacing.item)
            .semantics { liveRegion = LiveRegionMode.Polite }
            .testTag("settings_about_update_feedback"),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
    ) {
        when (result) {
            is ReleaseCheckResultModel.UpToDate -> {
                val datePart = result.latest.publishedDate.takeIf { it.isNotBlank() }?.let { " · $it" }.orEmpty()
                BiliStatusDot(
                    label = if (result.latest.fromCnb) "CNB 暂无更新（当前 v${result.currentVersion}）"
                        else "已是最新版本（v${result.currentVersion}$datePart）",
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
                        style = MaterialTheme.typography.titleMediumEmphasized,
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
                    text = if (result.latest.fromCnb) "前往 CNB 下载" else "前往 GitHub Releases 下载",
                    onClick = { onOpenUrl(result.latest.htmlUrl) },
                    modifier = Modifier.testTag("settings_about_update_open_release")
                )
            }
            is ReleaseCheckResultModel.NoMatchingRelease -> {
                BiliStatusDot(
                    label = "未找到可用的 Android 安装包",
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
                    tone = BiliStatusTone.NEUTRAL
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
