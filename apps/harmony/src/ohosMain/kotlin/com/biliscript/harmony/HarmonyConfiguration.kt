@file:OptIn(androidx.compose.ui.ExperimentalComposeUiApi::class)

package com.biliscript.harmony

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.internal.OhosAssetReader
import com.biliscript.mobile.core.parseSettingsSearchIndexStrict
import com.biliscript.mobile.reader.MemoryStorage
import com.biliscript.mobile.settings.*
import com.biliscript.mobile.theme.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import kotlinx.serialization.json.*

internal fun harmonySettingsSearch(recognition: Boolean, worker: Boolean): List<ResolvedSettingsSearchEntry> {
    val index = parseSettingsSearchIndexStrict(OhosAssetReader.read("settings-search-index.json").decodeToString())
    return resolveSettingsSearchEntries(SettingsSearchPlatform.ANDROID, index = index).filter {
        when (SettingsSection.fromWireOrNull(it.meta.section)) {
            SettingsSection.SUBTITLE_RECOGNITION -> recognition
            SettingsSection.TRANSFER, SettingsSection.STORAGE -> worker
            SettingsSection.APPEARANCE -> worker || !it.item.id.startsWith("tts.")
            SettingsSection.SUBTITLE, SettingsSection.AI_PROVIDERS, SettingsSection.OVERVIEW_CHAT, SettingsSection.ABOUT -> true
            else -> false
        }
    }
}

internal class HarmonyConfiguration(
    val models: HarmonyModelStore,
    val recognition: HarmonyAsrStore?
) {
    val ai = models.readSnapshot()
    val asr = recognition?.readSnapshot(ai)
    private val prefs = models.readSubtitlePrefs()

    // 只同步设置页公开的字段。账户、Cookie、凭据引用和 Asset 中保存的密钥不传入导出 worker。
    fun metadata() = buildJsonObject {
        putJsonObject("settings") {
            models.appearance.json().forEach { (name, value) -> put(name, value) }
            put("includeDateInFilename", prefs.includeDateInFilename)
            put("includeTimestampInBody", prefs.includeTimestampInBody)
            put("downloadFormat", prefs.exportFormat)
            put("enableCostGuard", ai.enableCostGuard)
            put("autoGenerateOverview", models.readRawSetting("autoGenerateOverview") == "1")
            put("readerBilingualTargetLang", models.readRawSetting("readerBilingualTargetLang") ?: "zh")
            put("defaultModel", ai.selectedProviderId)
            put("defaultAiModel", ai.selectedModel)
            put("asrLanguage", asr?.language ?: "auto")
            put("activeAsrProviderId", asr?.activeProviderId.orEmpty())
            put("searchPresetsAutoActivated", true)
        }
        putJsonArray("ai") {
            for (item in ai.items) addJsonObject {
                put("id", item.id)
                put("name", item.name)
                put("presetId", item.presetId)
                put("baseUrl", item.baseUrl)
                put("enabled", item.enabled)
                put("protocol", item.protocol)
                put("requiresKey", item.requiresKey)
                putJsonArray("models") { item.models.forEach { add(it) } }
                put("apiKey", "")
            }
        }
        putJsonArray("asr") {
            for (item in asr?.items.orEmpty()) addJsonObject {
                put("id", item.id)
                put("name", item.name)
                put("presetId", item.presetId)
                put("baseUrl", item.baseUrl)
                put("enabled", item.enabled)
                put("type", item.type)
                put("requiresKey", item.requiresKey)
                put("model", item.model)
                put("supportsTimestamps", item.supportsTimestamps)
                put("apiKey", "")
            }
        }
        putJsonArray("search") {}
    }

    suspend fun backup(worker: String): String {
        val storage = MemoryStorage()
        storage.replaceSettings(metadata(), null)
        return withIsolatedJsvm(worker, "BiliScript-Backup", storage = storage) { js ->
            js.evaluateWorkerJson(buildJsonObject {}, "return await biliscriptCore.settings.exportSettings();")
        }
    }
}

@Composable
internal fun HarmonyBackupPanel(store: HarmonyModelStore, asrStore: HarmonyAsrStore?, worker: String) {
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var message by remember { mutableStateOf<String?>(null) }
    fun deliver(share: Boolean) {
        if (busy) return
        busy = true
        message = null
        scope.launch {
            try {
                val data = HarmonyConfiguration(store, asrStore).backup(worker).encodeToByteArray()
                val file = "BiliScript-settings.json"
                val result = if (share) {
                    HarmonyHostBridge.shareBytesAsTempFile(file, data, "application/json", "BiliScript 配置")
                } else {
                    HarmonyHostBridge.saveBytesAsFile(file, data, "application/json")
                }
                message = when {
                    result.cancelled -> "已取消备份"
                    !result.ok -> "无法交付配置文件，请检查存储空间后重试。"
                    share -> "已关闭分享面板"
                    else -> "已保存 $file"
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                message = "无法生成配置备份，请重新打开设置后重试。"
            } finally {
                busy = false
            }
        }
    }

    SettingsGroupCard("脱敏配置备份") {
        Column(verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)) {
            Text("包括平台地址、模型名称和通用偏好。密钥、登录状态与阅读记录不会导出。", style = MaterialTheme.typography.bodyMedium)
            BiliPrimaryButton("分享脱敏配置 JSON", { deliver(true) },
                Modifier.fillMaxWidth().settingsSearchAnchor("backup.share"), enabled = !busy)
            BiliSecondaryButton("另存到本地", { deliver(false) },
                Modifier.fillMaxWidth().settingsSearchAnchor("backup.saveLocal"), enabled = !busy)
            message?.let { Text(it, style = MaterialTheme.typography.bodySmall) }
        }
    }
}
