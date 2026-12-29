package com.biliscript.reader

internal class EditorDevice(var saved: SavedModels, private val transcription: Boolean = false) : ModelVault {
    var deletions = 0
    override fun readModels() = saved
    override fun requestModels() = saved
    override fun previewModel(input: ModelInput): ChatModel {
        val original = saved.items.getOrNull(input.position)?.takeIf {
            it.providerId == input.providerId && it.baseUrl == input.endpoint &&
                it.protocol == input.wireProtocol && it.presetId == input.presetId
        }
        return ChatModel(
            input.endpoint, input.name, if (input.clearSavedKey) "" else input.replacementKey.ifEmpty { original?.apiKey.orEmpty() },
            input.enableCostGuard, input.providerId, input.providerName, input.presetId, input.wireProtocol,
            input.models, input.enabled, input.requiresKey, input.supportsTimestamps
        )
    }
    override fun saveModel(input: ModelInput, updateCostGuard: Boolean, preserveSelection: Boolean): Boolean {
        val rows = saved.items.toMutableList()
        if (input.clearSavedKey) {
            val row = rows.getOrNull(input.position) ?: return false
            if (!input.canClearKey(row, transcription)) return false
        }
        val next = previewModel(input)
        val index = if (input.position == -1) rows.size else input.position
        if (index == rows.size) rows.add(next) else rows[index] = next
        val selected = when {
            preserveSelection && saved.current != null && index != saved.selected -> saved.selected
            next.enabled -> index
            index == saved.selected -> -1
            else -> saved.selected
        }
        saved = SavedModels(rows, selected, saved.references, saved.search, saved.chatThinkingLevel,
            saved.automaticRecognition, if (updateCostGuard) input.enableCostGuard else saved.enableCostGuard)
        return true
    }
    override fun setCostGuard(enabled: Boolean): Boolean {
        saved = SavedModels(saved.items, saved.selected, saved.references, saved.search, saved.chatThinkingLevel,
            saved.automaticRecognition, enabled)
        return true
    }
    override fun setModelEnabled(providerId: String, enabled: Boolean): Boolean {
        val index = saved.items.indexOfFirst { it.providerId == providerId }
        val row = saved.items.getOrNull(index) ?: return false
        val rows = saved.items.toMutableList()
        rows[index] = previewModel(row.draft().copy(enabled = enabled).input(index, row.name, "", row.enableCostGuard))
        val selected = if (index == saved.selected && !enabled) -1 else saved.selected
        saved = SavedModels(rows, selected, saved.references, saved.search, saved.chatThinkingLevel,
            saved.automaticRecognition, saved.enableCostGuard)
        return true
    }
    override fun selectModel(position: Int): Boolean {
        if (position != -1 && saved.items.getOrNull(position)?.enabled != true) return false
        saved = SavedModels(saved.items, position, saved.references, saved.search, saved.chatThinkingLevel,
            position == -1, saved.enableCostGuard)
        return true
    }
    override fun selectChatChoice(providerId: String, model: String, thinkingLevel: String?): Boolean {
        val index = saved.items.indexOfFirst { it.providerId == providerId }
        val row = saved.items.getOrNull(index) ?: return false
        if (!row.enabled || model !in row.models) return false
        val rows = saved.items.toMutableList()
        rows[index] = previewModel(row.draft().input(index, model, row.apiKey, row.enableCostGuard))
        saved = SavedModels(rows, index, saved.references, saved.search, thinkingLevel,
            saved.automaticRecognition, saved.enableCostGuard)
        return true
    }
    override fun removeModel(position: Int): Boolean {
        val rows = saved.items.toMutableList()
        rows.removeAt(position)
        val selected = rows.indexOfFirst { it.providerId == saved.current?.providerId }
        saved = SavedModels(rows, selected, saved.references, saved.search, saved.chatThinkingLevel,
            saved.automaticRecognition, saved.enableCostGuard)
        deletions++
        return true
    }
}
