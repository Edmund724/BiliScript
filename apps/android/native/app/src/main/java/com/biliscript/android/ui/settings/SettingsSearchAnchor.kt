package com.biliscript.android.ui.settings

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.focusable
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.SemanticsPropertyKey
import androidx.compose.ui.semantics.semantics
import com.biliscript.android.ui.theme.BiliScriptTheme

internal val SettingsSearchAnchorActiveKey = SemanticsPropertyKey<Boolean>("SettingsSearchAnchorActive")

@Stable
internal class SettingsSearchAnchorState {
    var targetKey by mutableStateOf<String?>(null)
        private set
    var requestToken by mutableLongStateOf(0L)
        private set
    var landedToken by mutableLongStateOf(-1L)
        private set

    fun navigateTo(key: String) {
        targetKey = key
        requestToken += 1
    }

    fun clear() {
        targetKey = null
        requestToken += 1
    }

    fun markLanded(token: Long) {
        if (token == requestToken) landedToken = token
    }
}

internal val LocalSettingsSearchAnchorState = compositionLocalOf<SettingsSearchAnchorState?> { null }

@Composable
internal fun Modifier.settingsSearchAnchor(key: String): Modifier {
    val state = LocalSettingsSearchAnchorState.current ?: return this
    val colors = BiliScriptTheme.colors
    val active = state.targetKey == key
    val highlight by animateColorAsState(
        targetValue = if (active) colors.accentSoft else Color.Transparent,
        animationSpec = tween(durationMillis = if (active) 180 else 320),
        label = "settings_search_anchor_highlight"
    )
    val requester = remember { BringIntoViewRequester() }
    val focusRequester = remember { FocusRequester() }
    val token = state.requestToken
    LaunchedEffect(token, key) {
        if (state.targetKey != key) return@LaunchedEffect
        withFrameNanos { }
        runCatching { requester.bringIntoView() }
        state.markLanded(token)
    }
    LaunchedEffect(token, key) {
        if (state.targetKey != key) return@LaunchedEffect
        withFrameNanos { }
        runCatching { focusRequester.requestFocus() }
    }
    return this
        .drawWithContent {
            drawContent()
            if (highlight.alpha > 0.001f) drawRect(color = highlight)
        }
        .bringIntoViewRequester(requester)
        .semantics { this[SettingsSearchAnchorActiveKey] = active }
        .then(if (active) Modifier.focusRequester(focusRequester).focusable() else Modifier)
}
