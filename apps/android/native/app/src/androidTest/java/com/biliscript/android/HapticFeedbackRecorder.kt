package com.biliscript.android

import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.hapticfeedback.HapticFeedback
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.test.junit4.ComposeContentTestRule

internal fun ComposeContentTestRule.setContentRecordingHaptics(
    content: @Composable () -> Unit
): List<HapticFeedbackType> {
    val events = mutableListOf<HapticFeedbackType>()
    val recorder = object : HapticFeedback {
        override fun performHapticFeedback(hapticFeedbackType: HapticFeedbackType) {
            events += hapticFeedbackType
        }
    }
    setContent { CompositionLocalProvider(LocalHapticFeedback provides recorder, content = content) }
    return events
}
