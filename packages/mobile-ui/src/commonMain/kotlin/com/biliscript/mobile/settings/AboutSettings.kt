package com.biliscript.mobile.settings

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
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.Icon
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.LineBreak
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.theme.BiliPrimaryButton
import com.biliscript.mobile.theme.BiliScriptRadius
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliSecondaryButton
import com.biliscript.mobile.theme.BiliSectionHeader
import com.biliscript.mobile.theme.BiliSegmentedListItem
import com.biliscript.mobile.theme.BiliStatusDot
import com.biliscript.mobile.theme.BiliStatusTone
import com.biliscript.mobile.theme.BiliSurfaceCard
import com.biliscript.mobile.theme.ReaderIcons
import com.biliscript.mobile.theme.codeTextStyle
import kotlinx.coroutines.delay
import kotlinx.serialization.Serializable

private const val COPY_FEEDBACK_DURATION_MS = 1800L

@Immutable
@Serializable
internal data class AboutLink(val label: String = "", val subtitle: String = "", val url: String = "", val id: String? = null)

@Immutable
@Serializable
internal data class AboutDisclaimer(val title: String = "", val body: String = "")

@Immutable
@Serializable
internal data class AboutAttributionModel(
    val name: String = "",
    val role: String = "",
    val url: String = ""
)

@Immutable
@Serializable
internal data class AboutInfoModel(
    val appName: String = "BiliScript",
    val tagline: String? = null,
    val licenseName: String = "MIT + NO CLAUDE License (MITNC-1.0)",
    val licenseUrl: String = "https://github.com/Edmund724/BiliScript/blob/main/LICENSE",
    val licenseText: String = "",
    val links: List<AboutLink> = emptyList(),
    val attributions: List<AboutAttributionModel> = emptyList(),
    val disclaimers: List<AboutDisclaimer> = emptyList()
) {
    fun details() = AboutDetails(
        licenseName = licenseName,
        licenseText = licenseText,
        licenseUrl = licenseUrl,
        links = links.filter { it.url.isNotBlank() }.map {
            AboutLink(it.label.trim(), it.subtitle.trim(), it.url.trim(), it.id?.trim())
        },
        attributions = attributions.filter { it.url.isNotBlank() && it.name.isNotBlank() }.map {
            AboutLink(it.name.trim(), it.role.trim(), it.url.trim())
        },
        disclaimers = disclaimers.filter { it.title.isNotBlank() || it.body.isNotBlank() }.map {
            AboutDisclaimer(it.title.trim(), it.body.trim())
        }
    )
}

@Immutable
internal data class AboutDetails(
    val licenseName: String,
    val licenseText: String,
    val licenseUrl: String,
    val links: List<AboutLink>,
    val attributions: List<AboutLink>,
    val disclaimers: List<AboutDisclaimer>
)

@Immutable
internal sealed interface AboutUpdate {
    data class Current(val label: String) : AboutUpdate
    data class Available(
        val label: String,
        val title: String,
        val summary: String,
        val action: String,
        val url: String
    ) : AboutUpdate

    data class Notice(
        val label: String,
        val message: String,
        val action: String,
        val url: String,
        val retry: Boolean
    ) : AboutUpdate
}

@Composable
internal fun AboutSettings(
    appName: String,
    tagline: String,
    versionName: String,
    info: AboutDetails?,
    onCopyVersion: () -> Boolean,
    onOpenUrl: (String) -> Unit,
    appIcon: @Composable () -> Unit,
    modifier: Modifier = Modifier,
    linkError: String? = null,
    checkingUpdate: Boolean = false,
    updateResult: AboutUpdate? = null,
    onCheckUpdate: (() -> Unit)? = null,
    onReadThirdPartyNotices: (() -> Unit)? = null
) {
    val colors = BiliScriptTheme.colors
    var versionCopied by remember { mutableStateOf(false) }
    LaunchedEffect(versionCopied) {
        if (versionCopied) {
            delay(COPY_FEEDBACK_DURATION_MS)
            versionCopied = false
        }
    }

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
                appIcon()
                Column(
                    modifier = Modifier.weight(1f),
                    verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
                ) {
                    Text(
                        text = appName,
                        style = BiliScriptTheme.typography.brand,
                        color = colors.textPrimary,
                        modifier = Modifier.semantics { heading() }
                    )
                    Text(
                        text = tagline,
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
                    onClick = { versionCopied = onCopyVersion() },
                    leadingIcon = {
                        Icon(
                            if (versionCopied) ReaderIcons.check else ReaderIcons.contentCopy,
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
                if (onCheckUpdate != null) {
                    val retry = updateResult is AboutUpdate.Available || (updateResult is AboutUpdate.Notice && updateResult.retry)
                    BiliSecondaryButton(
                        text = if (retry) "重新检查" else "检查更新",
                        onClick = onCheckUpdate,
                        busy = checkingUpdate,
                        modifier = Modifier.weight(1f)
                            .testTag("settings_about_check_update")
                            .settingsSearchAnchor("about.checkUpdate")
                    )
                }
            }

            updateResult?.let { currentResult ->
                Spacer(modifier = Modifier.height(BiliScriptSpacing.item))
                AboutUpdateFeedbackBlock(
                    result = currentResult,
                    onOpenUrl = onOpenUrl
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
                AboutLinks(info.links, onOpenUrl)
            }
        }

        if (info != null) {
            SettingsCollapsibleCard(
                title = if (onReadThirdPartyNotices == null) "开源协议与致谢" else "项目许可与第三方声明",
                statusText = "MITNC-1.0",
                triggerTestTag = "settings_about_license_collapsible",
                searchKey = "about.license"
            ) {
                if (onReadThirdPartyNotices != null) {
                    BiliSecondaryButton(
                        text = "查看第三方声明",
                        onClick = onReadThirdPartyNotices,
                        modifier = Modifier.fillMaxWidth().testTag("settings_about_notices")
                    )
                    Spacer(modifier = Modifier.height(BiliScriptSpacing.item))
                }
                if (info.attributions.isNotEmpty()) {
                    Text(
                        text = "开源致谢",
                        style = MaterialTheme.typography.labelMedium,
                        color = colors.textSecondary
                    )
                    Spacer(modifier = Modifier.height(BiliScriptSpacing.detail))
                    AboutLinks(info.attributions, onOpenUrl)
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
                    text = if (onReadThirdPartyNotices == null) "查看 GitHub LICENSE 原文" else "查看仓库当前许可",
                    onClick = { onOpenUrl(info.licenseUrl) }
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

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun AboutLinks(links: List<AboutLink>, onOpenUrl: (String) -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(ListItemDefaults.SegmentedGap)) {
        links.forEachIndexed { index, link ->
            BiliSegmentedListItem(
                index = index,
                count = links.size,
                title = link.label,
                subtitle = link.subtitle,
                modifier = link.id?.let { Modifier.testTag("settings_about_link_$it") } ?: Modifier,
                onClick = { onOpenUrl(link.url) }
            ) {
                Icon(ReaderIcons.openInNew, null, Modifier.size(20.dp))
            }
        }
    }
}

@Composable
private fun AboutUpdateFeedbackBlock(
    result: AboutUpdate,
    onOpenUrl: (String) -> Unit
) {
    val colors = BiliScriptTheme.colors
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(MaterialTheme.shapes.medium)
            .background(
                if (result is AboutUpdate.Available) MaterialTheme.colorScheme.primaryContainer
                else colors.surface2
            )
            .padding(BiliScriptSpacing.item)
            .semantics { liveRegion = LiveRegionMode.Polite }
            .testTag("settings_about_update_feedback"),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
    ) {
        when (result) {
            is AboutUpdate.Current -> BiliStatusDot(label = result.label, tone = BiliStatusTone.SUCCESS)
            is AboutUpdate.Available -> {
                BiliStatusDot(label = result.label, tone = BiliStatusTone.ACCENT)
                if (result.title.isNotBlank()) {
                    Text(
                        text = result.title,
                        style = MaterialTheme.typography.titleMediumEmphasized,
                        color = colors.textPrimary
                    )
                }
                if (result.summary.isNotBlank()) {
                    Text(
                        text = result.summary,
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.textSecondary,
                        maxLines = 4,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.testTag("settings_about_update_summary")
                    )
                }
                BiliPrimaryButton(
                    text = result.action,
                    onClick = { onOpenUrl(result.url) },
                    modifier = Modifier.testTag("settings_about_update_open_release")
                )
            }
            is AboutUpdate.Notice -> {
                BiliStatusDot(label = result.label, tone = BiliStatusTone.NEUTRAL)
                Text(
                    text = result.message,
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.textPrimary
                )
                BiliSecondaryButton(
                    text = result.action,
                    onClick = { onOpenUrl(result.url) },
                    modifier = Modifier.testTag("settings_about_update_open_release")
                )
            }
        }
    }
}
