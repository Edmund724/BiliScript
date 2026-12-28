package com.biliscript.mobile.chat

import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import com.biliscript.mobile.theme.BiliSwitch

@Composable
internal fun AutoReadMenuItem(enabled: Boolean, onToggle: () -> Unit) {
    DropdownMenuItem(
        text = { Text("自动朗读新回复") },
        trailingIcon = { BiliSwitch(checked = enabled, onCheckedChange = null) },
        onClick = onToggle,
        modifier = Modifier.testTag("chat_auto_read").semantics {
            stateDescription = if (enabled) "已开启" else "已关闭"
        }
    )
}
