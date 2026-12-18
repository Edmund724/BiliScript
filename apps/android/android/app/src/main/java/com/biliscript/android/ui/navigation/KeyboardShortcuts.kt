package com.biliscript.android.ui.navigation

import android.view.KeyEvent
import android.view.KeyboardShortcutGroup
import android.view.KeyboardShortcutInfo
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.lifecycle.compose.LifecycleResumeEffect

internal val LocalKeyboardShortcuts = staticCompositionLocalOf<KeyboardShortcuts?> { null }

@Composable
internal fun Modifier.handleKeyboardShortcuts(): Modifier {
    val shortcuts = LocalKeyboardShortcuts.current ?: return this
    return onPreviewKeyEvent { shortcuts.handle(it.nativeKeyEvent) }
}

internal class KeyboardShortcuts {
    private val commands = mutableMapOf<Int, Pair<String, () -> Unit>>()

    fun register(key: Int, label: String, action: () -> Unit): () -> Unit {
        val command = label to action
        commands[key] = command
        return { commands.remove(key, command) }
    }

    fun handle(event: KeyEvent): Boolean {
        if (event.action != KeyEvent.ACTION_DOWN || event.repeatCount != 0 ||
            !event.hasModifiers(KeyEvent.META_CTRL_ON)
        ) return false
        val command = commands[event.keyCode] ?: return false
        command.second()
        return true
    }

    fun addTo(groups: MutableList<KeyboardShortcutGroup>?) {
        if (commands.isEmpty()) return
        val items = commands.map { (code, command) ->
            KeyboardShortcutInfo(command.first, code, KeyEvent.META_CTRL_ON)
        }
        groups?.add(KeyboardShortcutGroup("BiliScript", items))
    }
}

@Composable
internal fun CtrlShortcut(key: Int, label: String, action: () -> Unit) {
    val shortcuts = LocalKeyboardShortcuts.current ?: return
    val currentAction by rememberUpdatedState(action)
    LifecycleResumeEffect(shortcuts, key, label) {
        val unregister = shortcuts.register(key, label) { currentAction() }
        onPauseOrDispose { unregister() }
    }
}
