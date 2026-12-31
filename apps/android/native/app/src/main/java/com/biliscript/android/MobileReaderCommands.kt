package com.biliscript.android

import android.content.ClipboardManager
import android.content.Context
import android.util.Base64
import com.biliscript.mobile.core.buildAnkiExportJson
import com.biliscript.mobile.core.readTextAttachmentJson
import com.biliscript.mobile.core.renderSubtitleBatchFromJson
import com.biliscript.mobile.core.subtitleFileNameFromJson
import java.time.LocalDate
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

internal class LocalNetworkFailure(service: String) : IllegalStateException(localNetworkNotice(service))

private fun invalidateSecondaryOnSettingsChange(
    current: MutableStateFlow<ReaderEvent?>,
    method: String,
    args: JSONArray
) {
    val key = current.value?.clipKey ?: return
    if (method == "importSettings") {
        current.updateSnapshot(key) { it.remove("secondary") }
        return
    }
    if (method != "saveSettings") return
    val changes = args.optJSONObject(0) ?: return
    val providerChanged =
        changes.has("subtitleTranslateProviderId") || changes.has("subtitleTranslateModel")
    val targetChanged = changes.has("readerBilingualTargetLang")
    if (!providerChanged && !targetChanged) return
    current.updateSnapshot(key) { snapshot ->
        val existing = snapshot.optJSONObject("secondary") ?: return@updateSnapshot
        if (providerChanged) {
            snapshot.remove("secondary")
            return@updateSnapshot
        }
        val nextTarget = changes.optString("readerBilingualTargetLang").trim().lowercase()
        val existingLang = existing.optString("language").trim().lowercase()
        if (nextTarget.isEmpty() || existingLang != nextTarget) {
            snapshot.remove("secondary")
        }
    }
}

internal fun ReaderHost.registerMobileCommands(
    context: Context,
    storage: NativeStorage,
    current: MutableStateFlow<ReaderEvent?>,
    evaluateInput: suspend (String, String, String?) -> String
) {
    suspend fun evaluate(expression: String, message: String) = evaluateInput(expression, message, null)
    val bootstrapPrefs = UiBootstrapPrefs(context)

    register("open") { args ->
        val input = args.opt(0)
        require(input is String && input.isNotBlank()) { "请输入 B 站视频链接或视频编号。" }
        open(input).json
    }
    register("pasteVideo") {
        val clipboard = context.getSystemService(ClipboardManager::class.java)
        val text = clipboard?.primaryClip?.getItemAt(0)?.text?.toString()?.trim().orEmpty()
        val input = sharedReadingTarget(text) ?: text.takeIf {
            it.matches(Regex("""(?i)BV[a-z0-9]+|av\d+|(?:bangumi|pgc|cheese|pugv):(?:ep|ss)\d+"""))
        }
        require(!input.isNullOrEmpty()) { "剪贴板中未找到 B 站内容，请复制图文链接、视频链接或视频编号后重试。" }
        JSONObject.quote(input)
    }
    register("listHistory") { args ->
        withContext(Dispatchers.IO) { storage.history.list(args.optString(0)) }
    }
    register("deleteHistory") { args ->
        withContext(Dispatchers.IO) { storage.history.remove(args.getString(0)) }
        "null"
    }
    register("subtitleFileName") { args ->
        subtitleFileNameFromJson(args.getJSONObject(0).toString(), LocalDate.now().toString())
    }
    register("renderSubtitleBatch") { args ->
        renderSubtitleBatchFromJson(args.getString(0))
    }
    register("parseNativeWidgetBlock") { args ->
        evaluateInput(
            "JSON.stringify(biliscriptCore.parseNativeWidgetBlock(...JSON.parse(__winterInput())))",
            "无法解析互动组件，请重试。",
            args.toString()
        )
    }
    register("buildAnkiExport") { args ->
        val dataJson = args.getJSONObject(0).toString()
        val videoTitle = if (args.length() > 1 && !args.isNull(1)) args.optString(1) else null
        buildAnkiExportJson(dataJson, videoTitle)
    }
    register("readTextAttachment") { args ->
        val name = args.optString(0)
        val mime = args.optString(1)
        val bytes = Base64.decode(args.getString(2), Base64.DEFAULT)
        val existingCount = args.optInt(3, 0)
        readTextAttachmentJson(name, mime, bytes, existingCount)
    }
    register("previewTransfer") { args ->
        evaluateInput(
            "biliscriptCore.settings.previewTransfer(...JSON.parse(__winterInput())).then(JSON.stringify)",
            "无法读取凭据包，请在电脑上重新选择平台并生成二维码。",
            args.toString()
        )
    }
    val settingsCommands = mapOf(
        "cancelTransfer" to "无法取消接收密钥，请退出接收页后重试。",
        "confirmTransfer" to "无法保存凭据，请检查接收码有效期和本机平台配置，重新接收并核对。",
        "getSettings" to "无法读取阅读设置，请重试。",
        "getSettingsOptions" to "无法读取设置选项，请重新打开设置。",
        "getTranslationLanguageView" to "无法读取翻译语言，请重新选择字幕轨。",
        "getThinkingView" to "无法读取模型的思考档位，请重新选择模型。",
        "saveSettings" to "无法保存阅读设置，请检查设备存储空间。",
        "listPresets" to "无法读取平台预设，请重新选择类型。",
        "listProviders" to "无法读取平台配置，请检查系统密钥状态。",
        "saveProviders" to "无法保存平台，请检查 HTTPS 地址、平台标识和系统密钥状态。",
        "deleteProvider" to "无法删除平台，请检查设备存储空间。",
        "testProvider" to "连接测试失败，请检查接口地址和密钥。",
        "listModels" to "无法获取模型列表，请检查接口地址和密钥，或手动填写模型。",
        "importSettings" to "导入失败，请使用不超过 1 MB 的 BiliScript JSON 配置备份。"
    )
    for ((method, message) in settingsCommands) {
        register(method) { args ->
            val input = JSONObject.quote(args.toString())
            val call = "biliscriptCore.settings.$method(...JSON.parse($input))"
            if (method != "testProvider" && method != "listModels") {
                return@register evaluate("$call.then(value => JSON.stringify(value ?? null))", message).also { result ->
                    when (method) {
                        "getSettings" -> bootstrapPrefs.syncFromSettingsJson(result)
                        "saveSettings" -> args.optJSONObject(0)?.let(bootstrapPrefs::syncFromSettings)
                        "importSettings" -> {
                            val refreshed = evaluate(
                                "biliscriptCore.settings.getSettings().then(JSON.stringify)",
                                "无法读取阅读设置，请重试。"
                            )
                            bootstrapPrefs.syncFromSettingsJson(refreshed)
                        }
                    }
                    invalidateSecondaryOnSettingsChange(current, method, args)
                }
            }
            // 平台适配器会统一转换网络异常。在同一次串行求值中读取连接结果，避免误用上次失败。
            val probe = JSONObject(evaluate("""
                (async () => {
                    __httpTakeLocalFailure();
                    const value = await $call.catch(() => undefined);
                    const localFailure = __httpTakeLocalFailure() && (!value || value.ok === false);
                    return JSON.stringify({ value, localFailure });
                })()
            """, message))
            if (!probe.getBoolean("localFailure")) {
                check(probe.has("value")) { message }
                return@register probe.get("value").toString()
            }
            if (method == "listModels") throw LocalNetworkFailure("模型列表服务")
            val service = when (args.optString(0)) {
                "asr" -> "语音转写服务"
                "search" -> "搜索服务"
                else -> "AI 服务"
            }
            JSONObject().put("ok", false).put("error", localNetworkNotice(service)).toString()
        }
    }
    register("exportSettings") {
        evaluate("biliscriptCore.settings.exportSettings()", "无法导出配置备份，请重试。")
    }
    register("getAboutInfo") {
        evaluate("JSON.stringify(biliscriptCore.about.getInfo())", "无法读取关于信息。")
    }
    register("checkUpdate") { args ->
        val version = args.optString(0)
        val fallbackVersion = runCatching {
            context.packageManager.getPackageInfo(context.packageName, 0).versionName.orEmpty()
        }.getOrDefault("")
        storage.feedback.observe("update") {
            signal("stage", "release")
            val raw = checkAndroidUpdate(http, version, fallbackVersion)
            val result = JSONObject(raw)
            if (result.has("retryCode")) retry(result.getString("retryCode"))
            finish(failed = !result.getBoolean("ok"))
            raw
        }
    }
    register("cacheBytes") { storage.getCacheTotalBytes().toString() }
    register("clearCache") {
        storage.clearCache()
        current.value?.clipKey?.let { key -> current.updateSnapshot(key) { it.setAsrRecovery(null) } }
        "null"
    }
}
