package com.biliscript.android

import android.accessibilityservice.AccessibilityService
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.os.ParcelFileDescriptor
import android.provider.Settings
import android.view.View
import android.view.inspector.WindowInspector
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.runner.lifecycle.ActivityLifecycleMonitorRegistry
import androidx.test.runner.lifecycle.Stage
import com.biliscript.android.model.ReaderPalette
import com.biliscript.android.model.ReaderThemeMode
import com.biliscript.android.ui.reader.ReaderSessionState
import com.biliscript.android.ui.settings.QuickCompanionSettings
import com.biliscript.android.ui.theme.BiliScriptTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class QuickCompanionTest {
    @get:Rule val compose = createComposeRule()
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val context = instrumentation.targetContext

    private fun overlayOp(command: String): String {
        val fd = instrumentation.uiAutomation.executeShellCommand("cmd appops $command")
        return ParcelFileDescriptor.AutoCloseInputStream(fd).bufferedReader().use { it.readText() }
    }

    private fun withOverlay(block: () -> Unit) {
        val op = "${context.packageName} SYSTEM_ALERT_WINDOW"
        val current = overlayOp("get $op")
        val original = Regex("(?m)^SYSTEM_ALERT_WINDOW: (\\w+)").find(current)?.groupValues?.get(1) ?: "default"
        val prefs = context.getSharedPreferences("quick_companion", Context.MODE_PRIVATE)
        val saved = prefs.all
        try {
            overlayOp("set $op allow")
            assertTrue(Settings.canDrawOverlays(context))
            assertFalse(QuickCompanion.hasMediaAccess(context))
            instrumentation.runOnMainSync { QuickCompanion.setMode(context, BallMode.OFF) }
            block()
        } finally {
            instrumentation.runOnMainSync {
                QuickCompanion.setMode(context, BallMode.OFF)
                (context.applicationContext as ReaderApplication).windowCoordinator.closeActiveShareWindow()
                prefs.edit().clear().apply {
                    saved.forEach { (key, value) -> putBoolean(key, value as Boolean) }
                }.apply()
            }
            overlayOp("set $op $original")
        }
    }

    private fun ball(): View? = WindowInspector.getGlobalWindowViews()
        .singleOrNull { it.contentDescription == "打开 BiliScript 伴读" }

    private fun resumedShare() = ActivityLifecycleMonitorRegistry.getInstance()
        .getActivitiesInStage(Stage.RESUMED).filterIsInstance<ShareActivity>().singleOrNull()

    private fun enableSharing() {
        compose.setContent {
            BiliScriptTheme(ReaderThemeMode.LIGHT, ReaderPalette.FLYME) { QuickCompanionSettings() }
        }
        compose.onNodeWithTag("quick_companion_auto").assertDoesNotExist()
        compose.onNodeWithTag("quick_companion_toggle").performClick()
        compose.onNodeWithTag("quick_companion_auto").assertIsDisplayed()
        assertEquals(BallMode.SHARE, QuickCompanion.mode(context))
    }

    @Test
    fun leavingNotificationSettingsWithoutAccessKeepsSharingEnabled() = withOverlay {
        enableSharing()
        val automation = instrumentation.uiAutomation
        compose.onNodeWithTag("quick_companion_auto").performClick()
        compose.waitUntil(5_000) { automation.rootInActiveWindow?.packageName == "com.android.settings" }
        assertTrue(automation.performGlobalAction(AccessibilityService.GLOBAL_ACTION_BACK))
        compose.waitUntil(5_000) { automation.rootInActiveWindow?.packageName == context.packageName }
        compose.onNodeWithTag("quick_companion_auto").assertIsDisplayed()
        assertFalse(QuickCompanion.hasMediaAccess(context))
        assertEquals(BallMode.SHARE, QuickCompanion.mode(context))
    }

    @Test
    fun sharingRestoresTheSelectedPartWithoutNotificationAccess() = withOverlay {
        enableSharing()
        val url = "https://www.bilibili.com/video/BV1mAam6tEL8?p=2"
        val send = Intent(context, ShareActivity::class.java).setAction(Intent.ACTION_SEND)
            .setType("text/plain").putExtra(Intent.EXTRA_TEXT, url).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        appBiliRequests.pause()
        try {
            val share = instrumentation.startActivitySync(send)
            instrumentation.runOnMainSync { share.finishAndRemoveTask() }
            compose.waitUntil(5_000) { compose.runOnUiThread { ball() != null } }
            compose.runOnUiThread { assertTrue(requireNotNull(ball()).performClick()) }
            compose.waitUntil(5_000) { compose.runOnUiThread { resumedShare() != null } }
            compose.runOnUiThread {
                val restored = requireNotNull(resumedShare())
                val saved = Bundle()
                instrumentation.callActivityOnSaveInstanceState(restored, saved)
                assertEquals(url, ReaderSessionState.fromBundle(saved)?.input)
                assertNull(ball())
                restored.finishAndRemoveTask()
            }
            compose.waitUntil(5_000) { compose.runOnUiThread { ball() != null } }
            compose.runOnUiThread { assertTrue(requireNotNull(ball()).performLongClick()) }
            compose.runOnUiThread { assertNull(ball()) }
            assertEquals(BallMode.SHARE, QuickCompanion.mode(context))
            val next = instrumentation.startActivitySync(send.putExtra(Intent.EXTRA_TEXT, "av42"))
            instrumentation.runOnMainSync { next.finishAndRemoveTask() }
            compose.waitUntil(5_000) { compose.runOnUiThread { ball() != null } }
            compose.onNodeWithTag("quick_companion_toggle").performClick()
            compose.onNodeWithTag("quick_companion_auto").assertDoesNotExist()
            compose.runOnUiThread { assertNull(ball()) }
            assertEquals(BallMode.OFF, QuickCompanion.mode(context))
        } finally {
            appBiliRequests.resume()
        }
    }
}
