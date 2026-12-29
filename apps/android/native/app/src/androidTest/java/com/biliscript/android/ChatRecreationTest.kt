package com.biliscript.android

import android.app.Activity
import android.app.Instrumentation
import android.content.Context
import android.content.ContextWrapper
import android.content.Intent
import androidx.activity.BackEventCompat
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.test.performKeyInput
import androidx.compose.ui.test.pressKey
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextClearance
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTextReplacement
import androidx.core.content.FileProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.biliscript.android.model.ReaderPalette
import com.biliscript.android.model.ReaderThemeMode
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.navigation.AppNavHost
import com.biliscript.android.ui.navigation.KeyboardShortcuts
import com.biliscript.android.ui.navigation.LocalKeyboardShortcuts
import com.biliscript.android.ui.navigation.MainLaunchRequest
import com.biliscript.android.ui.navigation.MainLaunchTarget
import com.biliscript.android.ui.theme.BiliScriptTheme
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.security.KeyStore
import java.util.UUID

@RunWith(AndroidJUnit4::class)
class ChatRecreationTest {
    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>()

    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val context = instrumentation.targetContext
    private val database = "recreate-${UUID.randomUUID()}.db"
    private lateinit var host: ReaderHost
    private lateinit var store: ReaderStore

    @Before
    fun createStore() {
        val isolated = object : ContextWrapper(context) {
            override fun getApplicationContext(): Context = this
            override fun getSharedPreferences(name: String, mode: Int) = context.getSharedPreferences(database, mode)
        }
        host = ReaderHost(context, NativeStorage(context, database), NativeHttp(PublicVideoServer().client))
        store = ReaderStore(context, host, UiBootstrapPrefs(isolated))
        runBlocking { store.refreshSettings().getOrThrow() }
    }

    @After
    fun closeStore() {
        compose.activityRule.scenario.close()
        store.close()
        runBlocking { host.close() }
        context.deleteSharedPreferences(database)
        context.deleteDatabase(database)
        KeyStore.getInstance("AndroidKeyStore").apply {
            load(null)
            deleteEntry(database)
        }
    }

    private val launchRequest = mutableStateOf<MainLaunchRequest?>(null)

    private fun awaitTag(tag: String) {
        compose.waitUntil(5_000) { compose.onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty() }
    }

    private fun display(request: MainLaunchRequest? = null) {
        launchRequest.value = request
        compose.activityRule.scenario.onActivity { activity ->
            activity.setContent {
                BiliScriptTheme(ReaderThemeMode.LIGHT, ReaderPalette.FLYME) {
                    CompositionLocalProvider(LocalKeyboardShortcuts provides remember { KeyboardShortcuts() }) {
                        AppNavHost(
                            store, initialOnboarded = true, launchRequest = launchRequest.value,
                            onLaunchRequestConsumed = { launchRequest.value = null }
                        )
                    }
                }
            }
        }
        compose.waitForIdle()
    }

    private fun attachDocument() {
        val directory = File(context.cacheDir, "exports").apply { mkdirs() }
        val file = File(directory, "$database.txt").apply { writeText("未发送的文件内容") }
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
        val picker = object : Instrumentation.ActivityMonitor() {
            override fun onStartActivity(intent: Intent): Instrumentation.ActivityResult? {
                if (intent.action != Intent.ACTION_OPEN_DOCUMENT || !intent.getBooleanExtra(Intent.EXTRA_ALLOW_MULTIPLE, false)) return null
                return Instrumentation.ActivityResult(Activity.RESULT_OK, Intent().setData(uri))
            }
        }
        instrumentation.addMonitor(picker)
        try {
            compose.onNodeWithTag("chat_tools_button").performClick()
            compose.onNodeWithTag("chat_attach_file_button").performClick()
            compose.waitUntil(5_000) {
                compose.onAllNodesWithTag("chat_composer_files").fetchSemanticsNodes().isNotEmpty()
            }
        } finally {
            instrumentation.removeMonitor(picker)
            file.delete()
        }
    }

    @Test
    fun settingsHandoffsUpdateTheTopPageAndPreserveTheReturnTarget() {
        display()
        compose.onNodeWithTag("main_tab_me").performClick()
        compose.onNodeWithTag("me_item_settings").performScrollTo().performClick()
        compose.onNodeWithTag("settings_root_view").assertExists()
        compose.runOnIdle {
            launchRequest.value = MainLaunchRequest(1L, MainLaunchTarget.SETTINGS, settingsGroup = "storage")
        }
        awaitTag("settings_panel_storage")
        compose.runOnIdle {
            launchRequest.value = MainLaunchRequest(2L, MainLaunchTarget.SETTINGS, settingsGroup = "ai")
        }
        awaitTag("settings_panel_ai")
        compose.activityRule.scenario.recreate()
        display()
        compose.onNodeWithTag("settings_panel_ai").assertExists()
        compose.onNodeWithTag("settings_back_button").performClick()
        compose.onNodeWithTag("settings_root_view").assertExists()
        compose.onNodeWithTag("settings_back_button").performClick()
        compose.onNodeWithTag("me_tab_screen").assertExists()
    }

    @Test
    fun videoHandoffClearsSubpagesAndDoesNotReopenThemOnBack() {
        val snapshot = runBlocking { store.openVideo("av42").getOrThrow() }
        display(MainLaunchRequest(1L, MainLaunchTarget.SETTINGS, settingsGroup = "ai"))
        openProviderEditor()
        compose.runOnIdle {
            launchRequest.value = MainLaunchRequest(
                requestId = 2L, input = snapshot.clip.url, clipKey = snapshot.clipKey,
                initialTab = "subtitles", skipAutoOverview = true
            )
        }
        awaitTag("reader_subtitle_search")
        compose.runOnIdle { compose.activity.onBackPressedDispatcher.onBackPressed() }
        compose.onNodeWithTag("reader_chat_input").assertExists()
        compose.runOnIdle { compose.activity.onBackPressedDispatcher.onBackPressed() }
        compose.onNodeWithTag("home_screen").assertExists()
    }

    @Test
    fun editorDraftSurvivesRecreationButNotDiscardAndReentry() {
        display(MainLaunchRequest(1L, MainLaunchTarget.SETTINGS, settingsGroup = "ai"))
        openProviderEditor()
        val name = compose.onNodeWithTag("provider_field_name")
        val original = name.fetchSemanticsNode().config[SemanticsProperties.EditableText].text
        name.performScrollTo().performTextReplacement("未保存的平台")
        compose.activityRule.scenario.recreate()
        display()
        awaitTag("provider_field_name")
        name.assertTextContains("未保存的平台")
        compose.onNodeWithTag("provider_editor_back").performClick()
        compose.onNodeWithText("放弃修改").performClick()
        openProviderEditor()
        name.assertTextContains(original)
    }

    private fun openProviderEditor() {
        compose.onNodeWithTag("provider_add_ai").performScrollTo().performClick()
        awaitTag("provider_advanced")
        compose.onNodeWithTag("provider_advanced").performScrollTo().performClick()
        awaitTag("provider_field_name")
    }

    @Test
    fun restoredSettingsSlideWithoutScalingAndSupportCancellingPredictiveBack() {
        display(MainLaunchRequest(requestId = 1L, target = MainLaunchTarget.SETTINGS))
        compose.onNodeWithTag("settings_screen").assertExists()
        compose.activityRule.scenario.recreate()
        display()

        val settings = compose.onNodeWithTag("settings_screen")
        val initial = settings.fetchSemanticsNode().boundsInRoot
        val back = compose.activity.onBackPressedDispatcher
        fun swipeHalfway() {
            compose.runOnIdle {
                back.dispatchOnBackStarted(BackEventCompat(0f, initial.center.y, 0f, BackEventCompat.EDGE_LEFT))
                back.dispatchOnBackProgressed(BackEventCompat(initial.center.x, initial.center.y, 0.5f, BackEventCompat.EDGE_LEFT))
            }
            compose.waitForIdle()
        }

        swipeHalfway()
        val moving = settings.fetchSemanticsNode().boundsInRoot
        assertTrue(moving.left > initial.left)
        assertEquals(initial.height, moving.height, 1f)
        compose.runOnIdle { back.dispatchOnBackCancelled() }
        assertEquals(initial, settings.fetchSemanticsNode().boundsInRoot)

        swipeHalfway()
        compose.runOnIdle { back.onBackPressed() }
        settings.assertDoesNotExist()
        compose.onNodeWithTag("home_screen").assertExists()
    }

    @Test
    fun ctrlTabShortcutsLeaveFocusedInputAndKeepTheDraft() {
        display()
        compose.onNodeWithTag("home_video_input").performClick().performKeyInput {
            keyDown(Key.CtrlLeft)
            pressKey(Key.Two)
            keyUp(Key.CtrlLeft)
        }
        compose.onNodeWithTag("reader_chat_input").performTextInput("未发送")
        compose.onNodeWithTag("reader_chat_input").performKeyInput {
            keyDown(Key.CtrlLeft)
            pressKey(Key.One)
            keyUp(Key.CtrlLeft)
        }
        compose.onNodeWithTag("home_video_input").assertExists()
        compose.waitUntil(5_000) {
            compose.onAllNodesWithTag("main_tab_chat").fetchSemanticsNodes().isNotEmpty()
        }
        compose.onNodeWithTag("main_tab_chat").performClick()
        compose.onNodeWithTag("reader_chat_input").assertTextContains("未发送")
    }

    @Test
    fun generalDraftAndAttachmentSurviveRecreation() {
        display()
        compose.onNodeWithTag("main_tab_chat").performClick()
        attachDocument()
        compose.onNodeWithTag("reader_chat_input").performTextInput("草稿")
        compose.activityRule.scenario.recreate()
        display()
        compose.onNodeWithTag("reader_chat_input").assertTextContains("草稿")
        compose.onNodeWithText("$database.txt").assertExists()
    }

    private fun awaitSelectedCue(clipKey: String, tag: String) {
        compose.waitUntil(10_000) {
            host.state.value?.clipKey == clipKey &&
                compose.onAllNodesWithTag(tag).fetchSemanticsNodes().singleOrNull()
                    ?.config?.get(SemanticsProperties.Selected) == true
        }
    }

    @Test
    fun partSearchOpensTheExactCueWithinVideoAndAcrossSeason() {
        val snapshot = runBlocking { store.openVideo("BV1xx411c7mD").getOrThrow() }
        display(MainLaunchRequest(
            requestId = 1L, input = snapshot.clip.url, clipKey = snapshot.clipKey,
            initialTab = "subtitles", skipAutoOverview = true
        ))
        awaitTag("reader_subtitle_search")
        compose.onNodeWithTag("reader_subtitle_search").performTextInput("relu")
        compose.onNodeWithTag("part_search_video").performClick()
        awaitTag("part_search_hit_2_2_0")
        compose.onNodeWithTag("part_search_hit_2_2_0")
            .assertTextContains("先看函数。")
            .assertTextContains("负数返回零。")
            .performClick()
        awaitSelectedCue("bilibili|BV1xx411c7mD|412", "subtitle_cue_body_1")
        compose.onNodeWithTag("subtitle_cue_body_1").assertTextContains("这里使用 ReLU。")
        compose.onNodeWithTag("reader_subtitle_search").performTextInput("公开")
        compose.onNodeWithTag("part_search_season").performClick()
        awaitTag("part_search_hit_2_1_0")
        compose.onNodeWithTag("part_search_hit_2_1_0").performClick()
        awaitSelectedCue("bilibili|BV1mAam6tEL8|101", "subtitle_cue_body_0")
        compose.onNodeWithTag("subtitle_cue_body_0").assertTextContains("公开字幕")
    }

    @Test
    fun videoDraftAndSubtitleQuerySurviveRecreationAndClearing() {
        val snapshot = runBlocking { store.openVideo("av42").getOrThrow() }
        val video = MainLaunchRequest(
            requestId = 1L,
            input = snapshot.clip.url,
            clipKey = snapshot.clipKey,
            skipAutoOverview = true
        )
        display(video)
        compose.onNodeWithTag("reader_chat_input").performTextInput("视频草稿")
        compose.onNodeWithText("字幕").performClick()
        compose.onNodeWithTag("reader_subtitle_search").performTextInput("公开")
        compose.activityRule.scenario.recreate()
        display(video)
        compose.onNodeWithTag("reader_chat_input").assertTextContains("视频草稿").performTextClearance()
        compose.onNodeWithText("字幕").performClick()
        compose.onNodeWithTag("reader_subtitle_search").assertTextContains("公开")
        compose.activityRule.scenario.recreate()
        display(video)
        val field = compose.onNodeWithTag("reader_chat_input").fetchSemanticsNode()
        org.junit.Assert.assertEquals("", field.config[SemanticsProperties.EditableText].text)
    }
}
