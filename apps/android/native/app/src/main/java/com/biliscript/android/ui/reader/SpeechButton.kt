package com.biliscript.android.ui.reader

import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.VolumeUp
import androidx.compose.material.icons.outlined.StopCircle
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.biliscript.android.ui.chat.ChatSpeech
import com.biliscript.android.ui.theme.BiliTouchIconButton

@Composable
internal fun SpeechButton(speech: ChatSpeech, id: String, label: String, text: () -> String) {
    val playing = speech.activeMessageId == id
    BiliTouchIconButton(
        active = playing,
        contentDescription = if (playing) "停止朗读" else label,
        onClick = { speech.toggle(id, text()) },
        modifier = Modifier.testTag("speak_$id")
    ) {
        Icon(if (playing) Icons.Outlined.StopCircle else Icons.AutoMirrored.Outlined.VolumeUp, null, Modifier.size(19.dp))
    }
}
