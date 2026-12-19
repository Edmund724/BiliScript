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
    level: String
): ThinkingView? {
    if (provider == null || model.isBlank()) return null
    var view by remember(store, provider, model, level) { mutableStateOf<ThinkingView?>(null) }
    LaunchedEffect(store, provider, model, level) {
        view = store.getThinkingView(provider, model, level).getOrElse {
            ThinkingView("—", emptyList(), "无法读取思考档位，请重新选择模型。")
        }
    }
    return view
}

internal fun thinkingLabel(label: String): String = when (label) {
    "Default" -> "默认"
    "Off" -> "关闭"
    "On" -> "开启"
    "Minimal" -> "极低"
    "Low" -> "低"
    "Medium" -> "中"
    "High" -> "高"
    "Xhigh" -> "极高"
    "Max" -> "最大"
    else -> label
}
