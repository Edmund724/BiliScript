package com.biliscript.reader

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.core.parseSettingsSearchIndexStrict
import com.biliscript.mobile.settings.AboutInfoModel
import com.biliscript.mobile.settings.AboutSettings
import com.biliscript.mobile.settings.SettingsSearchPlatform
import com.biliscript.mobile.settings.resolveSettingsSearchEntries
import com.biliscript.mobile.theme.BiliLazyColumn
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliSecondaryButton
import com.biliscript.mobile.theme.dialogShape
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json

internal class SettingsResources(read: (String) -> String) {
    val about = Json.decodeFromString<AboutInfoModel>(read("about.json"))
    val entries = resolveSettingsSearchEntries(
        SettingsSearchPlatform.IOS,
        index = parseSettingsSearchIndexStrict(read("settings-search-index.json"))
    )
}

@Composable
internal fun AppleAboutContent(
    about: AboutInfoModel,
    appVersion: String,
    icon: ImageBitmap,
    readThirdPartyNotices: (() -> String)? = null,
    onCopyVersion: () -> Boolean
) {
    val handler = LocalUriHandler.current
    var linkError by remember { mutableStateOf<String?>(null) }
    var showNotices by remember { mutableStateOf(false) }
    AboutSettings(
        appName = about.appName, tagline = about.tagline.orEmpty(), versionName = appVersion,
        info = remember(about) { about.details() },
        onCopyVersion = onCopyVersion,
        onOpenUrl = { url ->
            linkError = runCatching { handler.openUri(url) }.exceptionOrNull()?.let {
                if (url.startsWith("mailto:")) "无法打开邮件应用，请手动发送至 ${url.substringAfter("mailto:").substringBefore('?')}。"
                else "无法打开此链接，请检查系统浏览器。"
            }
        },
        appIcon = {
            Image(
                icon, contentDescription = null,
                modifier = Modifier.size(64.dp).background(Color.White, MaterialTheme.shapes.large).padding(2.dp)
            )
        },
        linkError = linkError,
        onReadThirdPartyNotices = readThirdPartyNotices?.let { { showNotices = true } }
    )
    if (showNotices && readThirdPartyNotices != null) {
        AppleThirdPartyNoticesDialog(readThirdPartyNotices) { showNotices = false }
    }
}

@Composable
private fun AppleThirdPartyNoticesDialog(readNotices: () -> String, onDismiss: () -> Unit) {
    var sections by remember { mutableStateOf(listOf("正在读取第三方声明…")) }
    LaunchedEffect(readNotices) {
        sections = withContext(Dispatchers.Default) {
            runCatching {
                readNotices().lineSequence().chunked(20).map { it.joinToString("\n") }.toList()
                    .ifEmpty { listOf("第三方声明内容为空，请重新安装完整版本。") }
            }.getOrElse {
                listOf("无法读取随安装包提供的第三方声明，请重新安装完整版本。")
            }
        }
    }
    val colors = BiliScriptTheme.colors
    AlertDialog(
        onDismissRequest = onDismiss,
        shape = colors.dialogShape,
        containerColor = colors.elevated,
        titleContentColor = colors.textPrimary,
        textContentColor = colors.textSecondary,
        title = { Text("第三方声明", style = BiliScriptTheme.typography.dialogTitle) },
        text = {
            BiliLazyColumn(
                modifier = Modifier.fillMaxWidth().heightIn(max = 480.dp).testTag("settings_text_preview"),
                compact = true,
                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)
            ) {
                items(sections) {
                    SelectionContainer { Text(it, style = MaterialTheme.typography.bodySmall) }
                }
            }
        },
        confirmButton = {
            BiliSecondaryButton("关闭", onDismiss, Modifier.testTag("settings_text_close"))
        }
    )
}
