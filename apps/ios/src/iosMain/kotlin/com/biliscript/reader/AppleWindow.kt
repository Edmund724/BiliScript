package com.biliscript.reader

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.runtime.*
import androidx.compose.ui.uikit.LocalUIViewController
import androidx.compose.ui.window.DialogProperties
import com.biliscript.mobile.richmedia.LatexRichMediaRenderer
import com.biliscript.mobile.richmedia.LocalRichMediaRenderer
import com.biliscript.mobile.theme.LocalInputPauseEffect
import com.biliscript.mobile.theme.LocalPillEffects
import com.biliscript.mobile.theme.LocalVisualPreferences
import com.biliscript.mobile.theme.VisualPreferences
import platform.Foundation.NSNotificationCenter
import platform.Foundation.NSOperationQueue
import platform.UIKit.UIAccessibilityDarkerSystemColorsEnabled
import platform.UIKit.UIAccessibilityDarkerSystemColorsStatusDidChangeNotification
import platform.UIKit.UIAccessibilityIsReduceMotionEnabled
import platform.UIKit.UIAccessibilityIsReduceTransparencyEnabled
import platform.UIKit.UIAccessibilityReduceMotionStatusDidChangeNotification
import platform.UIKit.UIAccessibilityReduceTransparencyStatusDidChangeNotification
import platform.UIKit.UISceneWillDeactivateNotification

private val mediaRenderer = LatexRichMediaRenderer(DialogProperties(usePlatformDefaultWidth = false))

private fun visualPreferences() = VisualPreferences(
    reducedMotion = UIAccessibilityIsReduceMotionEnabled(),
    highContrast = UIAccessibilityDarkerSystemColorsEnabled(),
    reducedTransparency = UIAccessibilityIsReduceTransparencyEnabled()
)

@Composable
private fun rememberAppleVisualPreferences(): VisualPreferences {
    var preferences by remember { mutableStateOf(visualPreferences()) }
    DisposableEffect(Unit) {
        val center = NSNotificationCenter.defaultCenter
        val observers = listOf(
            UIAccessibilityReduceMotionStatusDidChangeNotification,
            UIAccessibilityDarkerSystemColorsStatusDidChangeNotification,
            UIAccessibilityReduceTransparencyStatusDidChangeNotification
        ).map { name ->
            center.addObserverForName(name, null, NSOperationQueue.mainQueue) {
                preferences = visualPreferences()
            }
        }
        onDispose { observers.forEach { center.removeObserver(it) } }
    }
    return preferences
}

@Composable
private fun PublishBeforeDeactivation(publish: () -> Unit) {
    val controller = LocalUIViewController.current
    val current by rememberUpdatedState(publish)
    DisposableEffect(controller) {
        val center = NSNotificationCenter.defaultCenter
        val observer = center.addObserverForName(
            UISceneWillDeactivateNotification, null, NSOperationQueue.mainQueue
        ) { notification ->
            if (notification?.`object` == controller.view.window?.windowScene) current()
        }
        onDispose { center.removeObserver(observer) }
    }
}

@Composable
internal fun AppleWindow(
    entry: VideoEntry, mainApp: Boolean, choices: AppleChatChoices, subtitles: SubtitlePreferences,
    exportCard: suspend (String, ByteArray, QuoteCardAction) -> Unit, notice: (String) -> Unit,
    content: @Composable BoxScope.() -> Unit
) {
    val host = LocalUIViewController.current
    val picker = remember(host, mainApp) { if (mainApp) AppleAttachmentPicker(host) else null }
    CompositionLocalProvider(
        LocalAppleChatChoices provides choices,
        LocalReaderNotice provides notice,
        LocalQuoteCardExport provides exportCard,
        LocalSubtitlePreferences provides subtitles,
        LocalAttachmentPicker provides picker,
        LocalVideoFrameSheetFactory provides if (mainApp) entry::appleContactSheetService else null,
        LocalDictation provides if (!mainApp) null else { chat, speech -> entry.rememberDictation(chat, speech) },
        LocalVisualPreferences provides rememberAppleVisualPreferences(),
        LocalPillEffects provides ApplePillEffects,
        LocalRichMediaRenderer provides mediaRenderer,
        LocalWidgetReader provides rememberWidgetReader(::appleConfiguration),
        LocalInputPauseEffect provides { publish -> PublishBeforeDeactivation(publish) }
    ) {
        AppleSpeechProvider(entry, enabled = mainApp) { Box(content = content) }
    }
}
