package com.biliscript.reader

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import com.biliscript.mobile.settings.*
import com.biliscript.mobile.theme.*
import kotlinx.serialization.Required
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.*

// 应用启动和恢复阅读早于 worker 初始化。默认值由桌面测试与 worker 的设置、菜单选项核对。
internal const val INDEX_TRANSLATE_ID = "bilibili-index-translate"
internal const val INDEX_TRANSLATE_ORIGIN = "https://index-translate.bilibili.com"
private const val INDEX_MODEL = "Index-Translate-35B-A3B"

internal val LocalSubtitlePreferences = staticCompositionLocalOf { SubtitlePreferences() }
internal val subtitleJson = Json { encodeDefaults = true; ignoreUnknownKeys = true }

@Serializable
internal data class SubtitlePreferences(
    @Required val providerId: String = INDEX_TRANSLATE_ID,
    @Required val model: String = INDEX_MODEL,
    val targetLanguage: String = "zh",
    val exportFormat: String = "srt",
    val includeDateInFilename: Boolean = true,
    val includeTimestampInBody: Boolean = true,
    private val binding: String? = null,
    private val importedFormat: String? = null
) {
    companion object {
        // 原有用户按已选聊天平台迁移一次。停用或失去授权的账户须由用户重新指定。
        fun initial(saved: SavedModels): SubtitlePreferences {
            val defaults = SubtitlePreferences()
            if (saved.items.isEmpty()) return defaults
            val selected = saved.current ?: return defaults.copy(providerId = "", model = "")
            return defaults.select(selected.providerId, selected.name, saved)
        }
    }

    // Android 备份会保留桌面双语、译文格式。手机使用单轨，主动选择格式后覆盖完整偏好。
    val downloadFormat get() = importedFormat ?: exportFormat

    fun withDownloadFormat(value: String): SubtitlePreferences {
        val single = value.substringBefore('-')
        return copy(exportFormat = single, importedFormat = value.takeUnless { it == single })
    }

    fun select(id: String, name: String, saved: SavedModels): SubtitlePreferences {
        if (id == INDEX_TRANSLATE_ID) return copy(providerId = id, model = INDEX_MODEL, binding = null)
        val row = saved.items.single { it.providerId == id }
        require(row.enabled && name in row.models && (!row.requiresKey || row.apiKey.isNotBlank()))
        return copy(providerId = id, model = name, binding = row.translationProfile.binding)
    }

    fun translator(saved: SavedModels?): ChatModel? {
        if (providerId == INDEX_TRANSLATE_ID) {
            return ChatModel(
                "$INDEX_TRANSLATE_ORIGIN/v1", INDEX_MODEL, "", false,
                INDEX_TRANSLATE_ID, "Index-Translate", INDEX_TRANSLATE_ID, "openai", listOf(INDEX_MODEL), true, false
            ).subtitleModel(INDEX_MODEL)
        }
        val row = saved?.items?.singleOrNull { it.providerId == providerId } ?: return null
        if (!row.enabled || model.isBlank() || model !in row.models || row.requiresKey && row.apiKey.isBlank() ||
            binding != row.translationProfile.binding) return null
        return row.subtitleModel(model, saved.enableCostGuard)
    }
}

@Serializable
internal data class SubtitleCatalog(val providers: List<ProviderItem>, val options: SettingsOptions)

internal suspend fun CoreReader.subtitleCatalog(saved: SavedModels): SubtitleCatalog {
    val input = buildJsonObject {
        putJsonArray("providers") {
            saved.items.filter { it.enabled && (!it.requiresKey || it.apiKey.isNotBlank()) }
                .forEach { add(it.configurationRow(ProviderFamily.AI)) }
        }
    }
    val json = evaluateWorker(input, """
        const {settings} = biliscriptCore;
        const providers = await settings.saveProviders("ai", input.providers);
        const options = await settings.getSettingsOptions();
        return JSON.stringify({providers,options});
    """)
    return subtitleJson.decodeFromString(json)
}

@Composable
internal fun SubtitlePreferencePanel(
    saved: SavedModels, catalog: SubtitleCatalog, value: SubtitlePreferences, onChange: (SubtitlePreferences) -> Unit
) {
    val settings = MobileSettings(
        options = catalog.options,
        subtitleTranslateProviderId = value.providerId,
        subtitleTranslateModel = value.model,
        readerBilingualTargetLang = value.targetLanguage,
        defaultSubtitleExportFormat = value.exportFormat,
        includeDateInFilename = value.includeDateInFilename,
        includeTimestampInBody = value.includeTimestampInBody
    )
    Column(verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.section)) {
        if (remember(value, saved) { value.translator(saved) == null }) {
            Text("原翻译服务不可用，请重新选择平台和模型。", color = BiliScriptTheme.colors.danger)
            BiliSecondaryButton("使用 " + catalog.options.indexTranslateLabel, {
                onChange(value.select(catalog.options.indexTranslateProviderId, catalog.options.indexTranslateDefaultModel, saved))
            })
        }
        SubtitleSettingsPanel(
            settings = settings, aiProviders = catalog.providers,
            onTranslationProviderChange = { id, name -> onChange(value.select(id, name, saved)) },
            onModelChange = { onChange(value.select(value.providerId, it, saved)) },
            onLanguageChange = { onChange(value.copy(targetLanguage = it)) },
            onExportFormatChange = { onChange(value.withDownloadFormat(it)) }
        )
        SettingsGroupCard(title = "导出选项") {
            SettingsToggleRow(
                title = "导出文件名包含日期", checked = value.includeDateInFilename,
                onCheckedChange = { onChange(value.copy(includeDateInFilename = it)) },
                testTag = "settings_subtitle_include_date", searchKey = "subtitle.exportIncludeDate"
            )
            SettingsDivider()
            SettingsToggleRow(
                title = "纯文本字幕保留时间戳", checked = value.includeTimestampInBody,
                onCheckedChange = { onChange(value.copy(includeTimestampInBody = it)) },
                testTag = "settings_subtitle_include_timestamp", searchKey = "subtitle.includeTimestamp"
            )
        }
    }
}
