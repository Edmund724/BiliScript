package com.biliscript.mobile.reader

import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.theme.BiliTouchIconButton
import com.biliscript.mobile.theme.ReaderIcons

@Composable
internal fun SpeechButton(
    activeSpeechId: String?,
    id: String,
    label: String,
    onRead: (String, String) -> Unit,
    text: () -> String
) {
    val playing = activeSpeechId == id
    BiliTouchIconButton(
        active = playing,
        contentDescription = if (playing) "停止朗读" else label,
        onClick = { onRead(id, text()) },
        modifier = Modifier.testTag("speak_$id")
    ) {
        Icon(if (playing) ReaderIcons.stopCircle else ReaderIcons.volumeUp, null, Modifier.size(19.dp))
    }
}
