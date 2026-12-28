package com.biliscript.reader

import androidx.compose.runtime.*
import androidx.compose.material3.Text
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import com.biliscript.mobile.settings.*
import com.biliscript.mobile.theme.*

internal enum class SearchApproval { ENABLE, PAID }

internal class SearchEditor(val position: Int, val presetId: String)

@Stable
internal class SearchPanelState(
    private val vault: SearchVault, initial: SavedModels, val presets: List<ProviderItem>,
    private val onChanged: () -> Unit
) {
    var saved by mutableStateOf(initial)
        private set
    var editor by mutableStateOf<SearchEditor?>(null)
        private set
    var pending by mutableStateOf<SearchApproval?>(null)
        private set
    var error by mutableStateOf<String?>(null)
        private set
    private val snapshot get() = saved.search ?: SearchSnapshot.off
    val settings get() = MobileSettings(
        webSearchEnabled = snapshot.enabled, activeSearchProviderId = snapshot.activeId,
        allowPaidSearchProviders = snapshot.allowPaid
    )
    val providers by derivedStateOf {
        saved.items.map { service ->
            ProviderItem(service.providerId, service.providerName, service.baseUrl,
                presetId = service.presetId, type = service.protocol, enabled = service.enabled,
                requiresKey = service.requiresKey, hasSavedKey = service.apiKey.isNotEmpty())
        }
    }
    val actions = ProviderActions(
        providerHost = { it.removePrefix("https://").substringBefore('/') },
        onToggleEnabled = { _, item, enabled ->
            val index = position(item.id)
            val original = saved.items[index]
            if (enabled && original.requiresKey && original.apiKey.isEmpty()) {
                edit(item.id)
            } else {
                val draft = original.draft(ProviderFamily.SEARCH).copy(enabled = enabled)
                refresh(vault.saveModel(draft.input(index, null, "", false, ProviderFamily.SEARCH)))
            }
        },
        onEditProvider = { _, id -> edit(id) },
        onAddFromPreset = { _, id -> editor = SearchEditor(-1, id) },
        onDeleteProvider = { _, item -> refresh(vault.removeModel(position(item.id))) }
    )

    private fun position(id: String) = saved.items.indexOfFirst { it.providerId == id }
    private fun edit(id: String) {
        val index = position(id)
        editor = SearchEditor(index, saved.items[index].presetId)
    }

    fun closeEditor(committed: Boolean) {
        editor = null
        if (committed) refresh(true)
    }

    private fun refresh(committed: Boolean) {
        val latest = vault.readModels()
        if (latest != null) saved = latest
        error = if (committed && latest != null) null else "搜索配置已更改或钥匙串不可用，请重新打开设置。"
        onChanged()
    }

    private fun update(enabled: Boolean, id: String, paid: Boolean) {
        refresh(vault.updateSearch(enabled, id, paid, emptyList()))
    }

    fun setEnabled(value: Boolean) {
        if (value) pending = SearchApproval.ENABLE else update(false, snapshot.activeId, false)
    }

    fun setActive(id: String) {
        if (snapshot.enabled) update(true, id, snapshot.allowPaid)
    }

    fun setPaid(value: Boolean) {
        if (!snapshot.enabled) return
        if (value) pending = SearchApproval.PAID else update(true, snapshot.activeId, false)
    }

    fun decide(accepted: Boolean) {
        val request = pending ?: return
        pending = null
        if (accepted) update(true, snapshot.activeId, request == SearchApproval.PAID)
    }
}

@Composable
internal fun SearchConsent(state: SearchPanelState) {
    state.error?.let { Text(it, color = BiliScriptTheme.colors.danger) }
    state.pending?.let { approval ->
        val paid = approval == SearchApproval.PAID
        BiliConfirmDialog(
            title = if (paid) "允许付费搜索？" else "开启联网搜索？",
            message = if (paid) "智能调度可能使用付费搜索服务，费用按所选平台的规则结算。"
                else "回答问题时，模型可能将查询内容发送至所选搜索平台或模型的原生搜索服务。查询可能消耗平台额度。",
            confirmLabel = if (paid) "允许付费" else "开启搜索",
            confirmModifier = Modifier.testTag(if (paid) "confirm-paid-search" else "confirm-web-search"),
            onConfirm = { state.decide(true) }, onDismiss = { state.decide(false) }
        )
    }
}

internal suspend fun CoreReader.searchPanel(vault: SearchVault, onChanged: () -> Unit): SearchPanelState {
    val catalog = readModelCatalog(ProviderFamily.SEARCH)
    var initial = checkNotNull(vault.readModels())
    if (initial.search == null) {
        val defaults = if (initial.items.isEmpty()) searchDefaults() else emptyList()
        check(vault.updateSearch(false, "", false, defaults))
        initial = checkNotNull(vault.readModels())
    }
    return SearchPanelState(vault, initial, catalog.presets, onChanged)
}
