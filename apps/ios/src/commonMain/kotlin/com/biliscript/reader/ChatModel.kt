package com.biliscript.reader

class ChatModel(
    val baseUrl: String, val name: String, internal val apiKey: String, val enableCostGuard: Boolean = false
) {
    internal val translationProfile = TranslationProfile()
    internal val modelsUrl get() = baseUrl.removeSuffix("/v1") + "/v1/models"

    internal fun matches(current: ChatModel?) =
        current != null && baseUrl == current.baseUrl && name == current.name && apiKey == current.apiKey &&
            enableCostGuard == current.enableCostGuard
}
