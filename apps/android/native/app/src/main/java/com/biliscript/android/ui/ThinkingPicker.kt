package com.biliscript.android.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import com.biliscript.android.model.ProviderItem
import com.biliscript.android.model.ThinkingView
import com.biliscript.android.store.ReaderStore

@Composable
internal fun rememberThinkingView(
    store: ReaderStore,
    provider: ProviderItem?,
    model: String,
    level: String,
    chat: Boolean = false,
    chatThinkingLevel: String? = null
): ThinkingView? {
    if (provider == null || model.isBlank()) return null
    var view by remember(store, provider, model, level, chat, chatThinkingLevel) { mutableStateOf<ThinkingView?>(null) }
    LaunchedEffect(store, provider, model, level, chat, chatThinkingLevel) {
        view = store.getThinkingView(provider, model, level, chat, chatThinkingLevel).getOrElse {
            ThinkingView("—", emptyList(), "无法读取思考档位，请重新选择模型。")
        }
    }
    return view
}
