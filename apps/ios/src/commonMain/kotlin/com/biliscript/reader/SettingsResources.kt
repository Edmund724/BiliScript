package com.biliscript.reader

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.settings.AboutInfoModel
import com.biliscript.mobile.settings.AboutSettings
import com.biliscript.mobile.settings.SettingsSearchIndex
import com.biliscript.mobile.settings.SettingsSearchPlatform
import com.biliscript.mobile.settings.resolveSettingsSearchEntries
import kotlinx.serialization.json.Json

internal class SettingsResources(read: (String) -> String) {
    val about = Json.decodeFromString<AboutInfoModel>(read("about.json"))
    val entries = resolveSettingsSearchEntries(
        SettingsSearchPlatform.IOS,
        index = Json.decodeFromString<SettingsSearchIndex>(read("settings-search-index.json")).also {
            require(it.version == 1) { "不支持的设置索引版本" }
        }
    )
}

@Composable
internal fun AppleAboutContent(
    about: AboutInfoModel, appVersion: String, icon: ImageBitmap, onCopyVersion: () -> Boolean
) {
    val handler = LocalUriHandler.current
    var linkError by remember { mutableStateOf<String?>(null) }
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
        linkError = linkError
    )
}
