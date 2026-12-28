package com.biliscript.reader

import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import com.biliscript.mobile.settings.*
import com.biliscript.mobile.theme.*

internal enum class SearchApproval { ENABLE, PAID }

@Stable
internal class SearchPanelState(
    private val vault: SearchVault, initial: SavedModels, catalog: ModelCatalog, onChanged: () -> Unit
) : ProviderPanelState(ProviderFamily.SEARCH, vault, initial, catalog, onChanged) {
    var pending by mutableStateOf<SearchApproval?>(null)
        private set
    private val snapshot get() = saved.search ?: SearchSnapshot.off
    val settings get() = MobileSettings(
        webSearchEnabled = snapshot.enabled, activeSearchProviderId = snapshot.activeId,
        allowPaidSearchProviders = snapshot.allowPaid
    )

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
    return SearchPanelState(vault, initial, catalog, onChanged)
}
