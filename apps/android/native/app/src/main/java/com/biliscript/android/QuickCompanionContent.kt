package com.biliscript.android

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.me.WatchHistoryScreen
import com.biliscript.android.ui.navigation.LocalBottomOverlayPadding
import com.biliscript.android.ui.theme.BiliLazyColumn
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliSecondaryButton

@Composable
internal fun QuickCompanionContent(
    store: ReaderStore,
    onOpen: (String) -> Unit,
    onClose: () -> Unit,
    onLogin: () -> Unit
) {
    val context = LocalContext.current
    var choices by remember { mutableStateOf<List<PlaybackChoice>?>(null) }
    var stopped by remember { mutableStateOf(false) }
    LaunchedEffect(store) {
        val playback = context.readBiliPlayback()
        val matches = if (playback == null) emptyList() else store.resolvePlayback(playback)
        val current = context.readBiliPlayback()
        if (store.authManager.requests.paused) {
            stopped = true
        } else if (current != playback) {
            choices = emptyList()
        } else if (matches.size == 1) {
            onOpen(matches.single().input)
        } else {
            choices = matches
        }
    }

    val candidates = choices
    if (candidates != null && candidates.isEmpty()) {
        WatchHistoryScreen(store, onClose, onOpen, onLogin)
        return
    }

    val colors = BiliScriptTheme.colors
    BiliLazyColumn(
        modifier = Modifier.fillMaxWidth().testTag("quick_companion_choices"),
        contentPadding = PaddingValues(
            start = BiliScriptTheme.pageGutter,
            top = BiliScriptTheme.pageGutter,
            end = BiliScriptTheme.pageGutter,
            bottom = BiliScriptTheme.pageGutter + LocalBottomOverlayPadding.current
        ),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
    ) {
        item {
            Text(
                when {
                    stopped -> "识别因 B 站风控停止，请恢复请求后重新打开伴读。"
                    candidates == null -> "正在识别 B 站视频…"
                    else -> "请选择正在播放的分集"
                },
                style = MaterialTheme.typography.titleLarge,
                color = colors.textPrimary
            )
        }
        items(candidates.orEmpty()) { choice ->
            Text(
                choice.title,
                style = MaterialTheme.typography.bodyLarge,
                color = colors.textPrimary,
                modifier = Modifier.fillMaxWidth().clickable(role = Role.Button) { onOpen(choice.input) }
                    .padding(vertical = BiliScriptSpacing.group)
            )
        }
        item {
            BiliSecondaryButton(text = "关闭", onClick = onClose, modifier = Modifier.fillMaxWidth())
        }
    }
}
