package com.biliscript.reader

import kotlinx.serialization.json.*

internal const val SUBTITLE_SETTINGS = "subtitlePreferences"
internal const val ASR_LANGUAGE = "asrLanguage"

private val summaryFields = mapOf(
    "autoGenerateOverview" to "自动总结", "overviewSummaryMode" to "总结模式",
    "autoGenerateQuestions" to "推荐问题", "summaryIncludeComments" to "评论",
    "summaryIncludeDanmaku" to "弹幕", "chatFollowUpMode" to "排队消息", "chatSendOnEnter" to "回车发送"
)

private val protectedSwitches = setOf("autoGenerateOverview", "summaryIncludeComments", "summaryIncludeDanmaku")

// 主应用按此名单读取和提交偏好。账号、网络授权、通知和朗读均不在备份范围内。
object BackupPreferences {
    val keys = listOf("readerTheme", "readerPalette", "readerFontSizeScale", SUBTITLE_SETTINGS, ASR_LANGUAGE) +
        summaryFields.keys
    val toggles = summaryFields.keys.filterNot { it == "overviewSummaryMode" || it == "chatFollowUpMode" }
}

internal fun JsonObject.appearance() = AppearancePatch(
    get("readerTheme")?.jsonPrimitive?.contentOrNull, get("readerPalette")?.jsonPrimitive?.contentOrNull,
    get("readerFontSizeScale")?.jsonPrimitive?.intOrNull
)

private fun JsonObject.subtitles(): SubtitlePreferences? =
    get(SUBTITLE_SETTINGS)?.jsonPrimitive?.contentOrNull?.let { subtitleJson.decodeFromString(it) }

internal fun ConfigurationSnapshot.exportPreferences(appearance: AppearancePatch) = buildJsonObject {
    appearance.fields().forEach { (key, value) -> put(key, value) }
    (summaryFields.keys + ASR_LANGUAGE).forEach { key -> local[key]?.let { put(key, it) } }
    chat.chatThinkingLevel?.let { put("chatThinkingLevel", it) }
    local.subtitles()?.let { value ->
        put("downloadFormat", value.downloadFormat)
        put("includeDateInFilename", value.includeDateInFilename)
        put("includeTimestampInBody", value.includeTimestampInBody)
        put("readerBilingualTargetLang", value.targetLanguage)
        if (value.translator(chat) != null) {
            put("subtitleTranslateProviderId", value.providerId)
            put("subtitleTranslateModel", value.model)
        }
    }
}

private fun SubtitlePreferences.bindTranslation(
    id: String, model: String?, local: SavedModels, incoming: List<ModelInput>
): SubtitlePreferences? {
    if (id == INDEX_TRANSLATE_ID) {
        val builtin = SubtitlePreferences()
        return if (model == null || model == builtin.model) select(id, builtin.model, local) else null
    }
    val account = local.items.singleOrNull { it.providerId == id } ?: return null
    val change = incoming.singleOrNull { it.providerId == id } ?: return null
    if (!account.enabled || !change.enabled || model == null || model !in account.models || model !in change.models ||
        account.requiresKey && account.apiKey.isEmpty() || account.baseUrl != change.endpoint ||
        account.presetId != change.presetId || account.protocol != change.wireProtocol ||
        change.replacementKey.isNotEmpty() && change.replacementKey != account.apiKey
    ) return null
    return select(id, model, local)
}

private fun ConfigurationSnapshot.importSubtitles(
    settings: JsonObject, incoming: List<ModelInput>, notes: MutableList<String>
): SubtitlePreferences? {
    val format = settings["downloadFormat"]?.jsonPrimitive?.content
    val date = settings["includeDateInFilename"]?.jsonPrimitive?.boolean
    val time = settings["includeTimestampInBody"]?.jsonPrimitive?.boolean
    val target = settings["readerBilingualTargetLang"]?.jsonPrimitive?.content
    val id = settings["subtitleTranslateProviderId"]?.jsonPrimitive?.content
    if (format == null && date == null && time == null && target == null && id == null) return null
    var value = local.subtitles() ?: SubtitlePreferences.initial(chat)
    if (format != null) value = value.withDownloadFormat(format)
    if (id != null) {
        val selected = value.bindTranslation(id, settings["subtitleTranslateModel"]?.jsonPrimitive?.content, chat, incoming)
        if (selected != null) {
            value = selected
            notes.add("更新字幕翻译平台和模型。")
        } else {
            notes.add("翻译平台未匹配本机授权，请在字幕设置中重新选择。")
        }
    }
    if (target != null || date != null || time != null || format != null) notes.add("更新字幕语言或导出选项。")
    return value.copy(targetLanguage = target ?: value.targetLanguage,
        includeDateInFilename = date ?: value.includeDateInFilename,
        includeTimestampInBody = time ?: value.includeTimestampInBody)
}

internal fun ConfigurationSnapshot.importPreferences(
    settings: JsonObject, incoming: List<ModelInput>, notes: MutableList<String>
): JsonObject = buildJsonObject {
    settings.appearance().fields().forEach { (key, value) -> put(key, value) }
    settings[ASR_LANGUAGE]?.let {
        put(ASR_LANGUAGE, it)
        notes.add("更新转写语言。")
    }
    importSubtitles(settings, incoming, notes)?.let { put(SUBTITLE_SETTINGS, subtitleJson.encodeToString(it)) }
    val preserved = mutableListOf<String>()
    val updates = mutableMapOf<String, JsonElement>()
    summaryFields.forEach { (key, label) ->
        val value = settings[key] ?: return@forEach
        if (key in protectedSwitches && value == JsonPrimitive(true) && local[key] == JsonPrimitive(false)) {
            preserved.add(label)
        } else {
            put(key, value)
            updates[key] = value
        }
    }
    if (updates.isNotEmpty()) notes.add("更新" + updates.keys.joinToString("、") { summaryFields.getValue(it) } + "。")
    if (preserved.isNotEmpty()) notes.add("保留本机关闭的" + preserved.joinToString("、") + "。")
    val auto = "autoGenerateOverview"
    if ((updates[auto] ?: local[auto]) != JsonPrimitive(false) &&
        (auto in updates || incoming.any { it.enabled })) {
        notes.add("打开视频后会自动总结，可能产生费用。")
    }
    val community = listOf("summaryIncludeComments", "summaryIncludeDanmaku")
        .filter { updates[it] == JsonPrimitive(true) }.map { summaryFields.getValue(it) }
    if (community.isNotEmpty()) notes.add("总结时将" + community.joinToString("和") + "发送给所选模型。")
}
