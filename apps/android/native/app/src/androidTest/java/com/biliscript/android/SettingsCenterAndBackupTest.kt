package com.biliscript.android

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.ComponentName
import android.content.ContextWrapper
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.activity.result.ActivityResultRegistry
import androidx.activity.result.ActivityResultRegistryOwner
import androidx.activity.result.contract.ActivityResultContract
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.app.ActivityOptionsCompat
import androidx.core.content.IntentCompat
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.imeAnimationTarget
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.DeviceConfigurationOverride
import androidx.compose.ui.test.ForcedSize
import androidx.compose.ui.test.assertHeightIsAtLeast
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsFocused
import androidx.compose.ui.test.assertIsOff
import androidx.compose.ui.test.assertIsOn
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.assertTouchHeightIsEqualTo
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.click
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.hasScrollToIndexAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.StateRestorationTester
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performKeyInput
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.pressKey
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.test.espresso.Espresso
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.biliscript.android.export.ArtifactExporter
import com.biliscript.android.export.CONFIG_BACKUP_MAX_BYTES
import com.biliscript.android.export.CONFIG_BACKUP_MIME_TYPE
import com.biliscript.android.export.ConfigBackupExporter
import com.biliscript.android.export.TargetApp
import com.biliscript.android.export.videoTargets
import com.biliscript.android.model.MobileSettings
import com.biliscript.android.model.ProviderFamily
import com.biliscript.android.model.ProviderInput
import com.biliscript.android.model.ProviderItem
import com.biliscript.android.model.ProviderTestResult
import com.biliscript.android.model.ReaderPalette
import com.biliscript.android.model.ReaderThemeMode
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.navigation.ProviderEditorRoute
import com.biliscript.android.ui.navigation.SettingsRoute
import com.biliscript.android.ui.onboarding.OnboardingScreen
import com.biliscript.android.ui.settings.AppearanceSettingsPanel
import com.biliscript.android.ui.settings.ProviderEditorDraft
import com.biliscript.android.ui.settings.ProviderEditorScreen
import com.biliscript.android.ui.settings.ProviderEditorScreenContent
import com.biliscript.android.ui.settings.SettingsScreen
import com.biliscript.android.ui.settings.TransferReceiver
import com.biliscript.android.ui.settings.TransferSettingsPanel
import com.biliscript.android.ui.settings.VideoOpeningSettings
import com.biliscript.android.ui.settings.buildDraftFromExisting
import com.biliscript.android.ui.settings.decodeTencentCredentialsJson
import com.biliscript.android.ui.settings.encodeTencentCredentialsJson
import com.biliscript.android.ui.settings.formatProviderFailureMessage
import com.biliscript.android.ui.settings.validateHttpsBaseUrl
import com.biliscript.android.ui.settings.videoTargetOptions
import com.biliscript.android.ui.settings.withAssistantsFirst
import com.biliscript.android.ui.theme.BiliScriptTheme
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.ByteArrayInputStream
import java.io.File
import java.security.KeyStore
import java.util.UUID
import com.biliscript.android.model.toInput
import com.biliscript.mobile.settings.ProviderForm
import com.biliscript.mobile.settings.SettingsPaneLayout
import com.biliscript.mobile.settings.SettingsSection
import com.biliscript.mobile.settings.transferPaneLayout

@RunWith(AndroidJUnit4::class)
class SettingsCenterAndBackupTest {
    @get:Rule
    val composeRule = createComposeRule()

    private val context = InstrumentationRegistry.getInstrumentation().targetContext

    private inline fun withIsolatedEnvironment(
        http: NativeHttp = NativeHttp(),
        database: String = "settings-center-${UUID.randomUUID()}.db",
        block: (NativeStorage, ReaderHost, ReaderStore) -> Unit
    ) {
        val prefs = UiBootstrapPrefs(context)
        context.applicationContext
            .getSharedPreferences(UiBootstrapPrefs.PREFS_NAME, android.content.Context.MODE_PRIVATE)
            .edit()
            .clear()
            .commit()
        val storage = NativeStorage(context, database)
        val host = ReaderHost(context, storage, http = http)
        val store = ReaderStore(context, host, prefs)
        try {
            block(storage, host, store)
            composeRule.waitForIdle()
        } finally {
            store.close()
            runBlocking { host.close() }
            http.close()
            context.deleteDatabase(database)
            KeyStore.getInstance("AndroidKeyStore").apply {
                load(null)
                if (containsAlias(database)) deleteEntry(database)
            }
        }
    }

    @Test
    fun flymeLightOnboardingAndAbout() = checkOnboardingAndAbout(ReaderPalette.FLYME, ReaderThemeMode.LIGHT, 360, 100)

    @Test
    fun flymeDarkOnboardingAndAbout() = checkOnboardingAndAbout(ReaderPalette.FLYME, ReaderThemeMode.DARK, 320, 130)

    @Test
    fun editorialLightOnboardingAndAbout() = checkOnboardingAndAbout(ReaderPalette.EDITORIAL, ReaderThemeMode.LIGHT, 320, 130)

    @Test
    fun editorialDarkOnboardingAndAbout() = checkOnboardingAndAbout(ReaderPalette.EDITORIAL, ReaderThemeMode.DARK, 360, 100)

    private fun checkOnboardingAndAbout(palette: ReaderPalette, mode: ReaderThemeMode, width: Int, scale: Int) {
        fun capture(page: String) {
            if (InstrumentationRegistry.getArguments().getString("layoutScreenshots") != "true") return
            val image = composeRule.onRoot().captureToImage().asAndroidBitmap()
            File(context.cacheDir, "layout-$page-$palette-$mode.png").outputStream().use {
                image.compress(Bitmap.CompressFormat.PNG, 100, it)
            }
        }

        withIsolatedEnvironment { _, _, store ->
            runBlocking {
                store.updateSettings(
                    JSONObject().put("readerTheme", mode.wireValue)
                        .put("readerPalette", palette.wireValue)
                        .put("readerFontSizeScale", scale)
                ).getOrThrow()
            }
            var group by mutableStateOf<String?>(null)
            composeRule.setContent {
                DeviceConfigurationOverride(DeviceConfigurationOverride.ForcedSize(DpSize(width.dp, 640.dp))) {
                    BiliScriptTheme(mode, palette, scale) {
                        val section = group
                        if (section != null) {
                            SettingsScreen(
                                route = SettingsRoute(initialGroup = section),
                                store = store,
                                onBack = {},
                                onOpenProviderEditor = { _, _ -> },
                                onOpenAuthLogin = {}
                            )
                        } else {
                            OnboardingScreen(store, onOpenAiProvider = {}, onOpenAuthLogin = {})
                        }
                    }
                }
            }
            composeRule.onNodeWithText("配置 AI · API Key").assertIsDisplayed()
            composeRule.onNodeWithText("登录 B 站").assertIsDisplayed()
            composeRule.onNodeWithTag("onboarding_finish_button").assertIsDisplayed().assertHeightIsAtLeast(48.dp)
            capture("onboarding")

            composeRule.runOnIdle { group = "about" }
            composeRule.waitUntil(5_000) {
                composeRule.onAllNodesWithTag("settings_about_disclaimer").fetchSemanticsNodes().isNotEmpty()
            }
            composeRule.onNodeWithTag("settings_about_check_update").assertIsDisplayed()
            capture("about")
            composeRule.onNodeWithTag("settings_about_version").assertHeightIsAtLeast(48.dp).performClick()
            composeRule.onNodeWithText("已复制").assertIsDisplayed()
            composeRule.onNodeWithTag("settings_about_license_collapsible").performScrollTo().performClick()
            composeRule.onNodeWithTag("settings_about_license_text").performScrollTo().assertIsDisplayed()

            composeRule.runOnIdle { group = "appearance" }
            composeRule.onNodeWithText("70%").performScrollTo()
            val slider = composeRule.onNodeWithTag("settings_font_scale_slider").assertIsDisplayed()
            capture("controls")
            slider.assertTouchHeightIsEqualTo(48.dp)
            slider.performSemanticsAction(SemanticsActions.SetProgress) { assertTrue(it(114f)) }
            composeRule.waitUntil(5_000) { store.settings.value.readerFontSizeScale == 115 }
            assertEquals(115, runBlocking { store.refreshSettings().getOrThrow().readerFontSizeScale })
            composeRule.onNodeWithTag("settings_font_scale_value").assertTextContains("115%")
        }
    }

    @Test
    fun speechPreviewRoutesOnlyToTheSelectedPlatformAndKeepsTheSecretPrivate() {
        val marker = UUID.randomUUID().toString()
        val received = java.util.concurrent.atomic.AtomicBoolean()
        val wave = java.nio.ByteBuffer.allocate(8044).order(java.nio.ByteOrder.LITTLE_ENDIAN)
            .put("RIFF".toByteArray()).putInt(8036).put("WAVEfmt ".toByteArray()).putInt(16)
            .putShort(1).putShort(1).putInt(8000).putInt(16000).putShort(2).putShort(16)
            .put("data".toByteArray()).putInt(8000).array()
        val audio = android.util.Base64.encodeToString(wave, android.util.Base64.NO_WRAP)
        val client = OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            check(request.url.host == "api.xiaomimimo.com" && request.header("Authorization") == "Bearer $marker")
            val body = okio.Buffer().also { request.body!!.writeTo(it) }
            check(JSONObject(body.readUtf8()).getJSONArray("messages").getJSONObject(0).getString("content").contains("朗读音色"))
            received.set(true)
            request.reply(200, """{"choices":[{"message":{"audio":{"data":"$audio"}}}]}""".toByteArray())
        }.build()
        withIsolatedEnvironment(NativeHttp(client)) { _, host, _ ->
            composeRule.setContent {
                BiliScriptTheme(ReaderThemeMode.LIGHT, ReaderPalette.FLYME, fontSizeScale = 100) {
                    androidx.compose.foundation.layout.Column(
                        Modifier.verticalScroll(androidx.compose.foundation.rememberScrollState())
                    ) { com.biliscript.android.ui.settings.SpeechSettingsPanel(host) }
                }
            }
            composeRule.waitUntil(10_000) { composeRule.onAllNodesWithTag("tts_add").fetchSemanticsNodes().isNotEmpty() }
            composeRule.onNodeWithTag("tts_add").performScrollTo().performClick()
            composeRule.onNodeWithText("小米 MiMo").performClick()
            composeRule.onNodeWithTag("tts_key").performScrollTo().performTextInput(marker)
            composeRule.onNodeWithTag("tts_save").performClick()
            composeRule.waitUntil(10_000) { composeRule.onAllNodesWithTag("tts_save").fetchSemanticsNodes().isEmpty() }
            suspend fun settings() = host.dispatch("speechSettings", JSONArray().put(JSONObject()))
            val saved = runBlocking { settings() }
            assertFalse(saved.contains(marker))
            assertEquals("", JSONObject(saved).getString("activeId"))
            composeRule.onNodeWithTag("tts_active").performScrollTo().performClick()
            composeRule.onNode(hasText("小米 MiMo") and androidx.compose.ui.test.isSelectable()).performClick()
            composeRule.waitUntil(10_000) {
                composeRule.onAllNodesWithText("朗读文字会发送给所选平台", substring = true).fetchSemanticsNodes().isNotEmpty()
            }
            composeRule.onNodeWithText("使用中", useUnmergedTree = true).assertExists()
            composeRule.onNodeWithTag("tts_preview").performScrollTo().performClick()
            composeRule.waitUntil(15_000) { received.get() }
            composeRule.waitUntil(10_000) { composeRule.onAllNodesWithText("试听").fetchSemanticsNodes().isNotEmpty() }
            composeRule.onNodeWithText("朗读中断").assertDoesNotExist()
            assertFalse(runBlocking { host.dispatch("exportSettings", JSONArray()) }.contains(marker))
        }
    }

    private fun startTransfer(): String {
        composeRule.onNodeWithText("接收 API Key").performClick()
        composeRule.waitUntil(5_000) {
            composeRule.onAllNodesWithTag("transfer_code").fetchSemanticsNodes().isNotEmpty()
        }
        return transferCode()
    }

    private fun transferCode(): String =
        composeRule.onNodeWithTag("transfer_code").fetchSemanticsNode()
            .config[SemanticsProperties.Text].single().text

    @Test
    fun transferCodeSurvivesResizeAndRecreationUntilLeavingSection() {
        withIsolatedEnvironment { _, _, store ->
            var width by mutableStateOf(360.dp)
            val restoration = StateRestorationTester(composeRule)
            restoration.setContent {
                DeviceConfigurationOverride(DeviceConfigurationOverride.ForcedSize(DpSize(width, 800.dp))) {
                    BiliScriptTheme(ReaderThemeMode.DARK, ReaderPalette.EDITORIAL, fontSizeScale = 100) {
                        SettingsScreen(SettingsRoute("transfer"), store, {}, { _, _ -> }, {})
                    }
                }
            }
            val code = startTransfer()
            width = 720.dp
            composeRule.onNodeWithTag("settings_master_pane").assertIsDisplayed()
            assertTrue(code == transferCode())
            restoration.emulateSavedInstanceStateRestore()
            assertTrue(code == transferCode())
            composeRule.onNodeWithTag("settings_entry_ai").performScrollTo().performClick()
            composeRule.onNodeWithTag("settings_entry_transfer").performScrollTo().performClick()
            composeRule.onNodeWithTag("transfer_code").assertDoesNotExist()
            composeRule.onNodeWithText("接收 API Key").assertIsDisplayed()
        }
    }

    @Test
    fun settingsDetailKeepsScrollWhenSwitchingBetweenOneAndTwoPanes() {
        withIsolatedEnvironment { _, _, store ->
            var width by mutableStateOf(360.dp)
            composeRule.setContent {
                DeviceConfigurationOverride(DeviceConfigurationOverride.ForcedSize(DpSize(width, 400.dp))) {
                    BiliScriptTheme(ReaderThemeMode.LIGHT, ReaderPalette.FLYME, fontSizeScale = 100) {
                        SettingsScreen(SettingsRoute("storage"), store, {}, { _, _ -> }, {})
                    }
                }
            }
            fun detailOffset() = composeRule.onNodeWithTag("settings_detail_pane").fetchSemanticsNode()
                .config[SemanticsProperties.VerticalScrollAxisRange].value()
            composeRule.onNodeWithTag("settings_import_button").performScrollTo()
            assertTrue(detailOffset() > 0f)
            width = 720.dp
            composeRule.onNodeWithTag("settings_master_pane").assertIsDisplayed()
            assertTrue(detailOffset() > 0f)
            width = 360.dp
            composeRule.onNodeWithTag("settings_master_pane").assertDoesNotExist()
            assertTrue(detailOffset() > 0f)
        }
    }

    @OptIn(ExperimentalLayoutApi::class)
    @Test
    fun providerEditorKeepsFocusedFieldAndSaveButtonAboveKeyboard() {
        withIsolatedEnvironment { _, _, store ->
            lateinit var ime: WindowInsets
            lateinit var target: WindowInsets
            composeRule.setContent {
                ime = WindowInsets.ime
                target = WindowInsets.imeAnimationTarget
                BiliScriptTheme(ReaderThemeMode.LIGHT, ReaderPalette.FLYME) {
                    ProviderEditorScreen(ProviderEditorRoute(ProviderFamily.AI.wireValue), store, {})
                }
            }
            composeRule.waitUntil(5_000) {
                composeRule.onAllNodesWithTag("provider_field_base_url").fetchSemanticsNodes().isNotEmpty()
            }
            val field = composeRule.onNodeWithTag("provider_field_base_url")
            field.performScrollTo().performClick().assertIsFocused()
            val density = composeRule.density
            composeRule.waitUntil(5_000) {
                ime.getBottom(density) > 0 && ime.getBottom(density) == target.getBottom(density)
            }
            val keyboardTop = with(density) {
                (composeRule.onRoot().fetchSemanticsNode().size.height - ime.getBottom(this)).toDp()
            }
            val save = composeRule.onNodeWithTag("provider_save_button").assertIsDisplayed().getUnclippedBoundsInRoot()
            val input = field.assertIsFocused().assertIsDisplayed().getUnclippedBoundsInRoot()
            assertTrue("保存按钮底部 ${save.bottom} 超出键盘上沿 $keyboardTop", save.bottom <= keyboardTop)
            assertTrue("接口地址输入框 $input 被操作栏 $save 遮挡", input.bottom <= save.top)
        }
    }

    @Test
    fun goProtocolSwitchFollowsPresetAndPreservesEditedUrlWithoutReusingSavedKey() = runBlocking {
        withIsolatedEnvironment { _, _, store ->
            val family = ProviderFamily.AI
            val go = store.listPresets(family).getOrThrow().single { it.id == "opencodego" }
            val providers = store.saveProviders(family, listOf(go.toInput(UUID.randomUUID().toString()))).getOrThrow()
            assertTrue(providers.single().hasSavedKey)
            val chatLabel = store.settings.value.options.aiProtocols.single { it.value == "openai" }.label
            var saved by mutableStateOf(false)
            composeRule.setContent {
                BiliScriptTheme(ReaderThemeMode.LIGHT, ReaderPalette.FLYME) {
                    ProviderEditorScreen(ProviderEditorRoute(family.wireValue, go.id), store) { saved = true }
                }
            }
            composeRule.waitUntil(5_000) {
                composeRule.onAllNodesWithTag("provider_advanced").fetchSemanticsNodes().isNotEmpty()
            }
            composeRule.onNodeWithTag("provider_advanced").performScrollTo().performClick()
            val picker = composeRule.onNodeWithTag("provider_ai_protocol_picker")
            picker.performScrollTo().performClick()
            composeRule.onNodeWithText("OpenAI Responses").performClick()
            val url = composeRule.onNodeWithTag("provider_field_base_url")
            url.performScrollTo().assertTextContains("https://opencode.ai/inference/go/openai/v1")
            url.performTextReplacement("https://gateway.example.com/v1")
            picker.performScrollTo().performClick()
            composeRule.onNodeWithText(chatLabel).performClick()
            composeRule.onNodeWithTag("provider_save_button").performClick()
            composeRule.waitUntil(5_000) { saved }
            val row = store.listProviders(family).getOrThrow().single()
            assertEquals("openai", row.protocol)
            assertEquals("https://gateway.example.com/v1", row.baseUrl)
            assertFalse(row.hasSavedKey)
        }
    }

    @Test
    fun providerDraftSurvivesRecreationAndStillRequiresDiscardConfirmation() {
        withIsolatedEnvironment { _, _, store ->
            val restoration = StateRestorationTester(composeRule)
            restoration.setContent {
                BiliScriptTheme(ReaderThemeMode.LIGHT, ReaderPalette.FLYME, fontSizeScale = 100) {
                    ProviderEditorScreen(ProviderEditorRoute(ProviderFamily.AI.wireValue), store, {})
                }
            }
            fun nameField() = composeRule.onNodeWithTag("provider_field_name").also {
                composeRule.waitUntil(5_000) {
                    composeRule.onAllNodesWithTag("provider_field_name").fetchSemanticsNodes().isNotEmpty()
                }
            }
            nameField().performScrollTo().performTextInput("未保存的平台")
            restoration.emulateSavedInstanceStateRestore()
            nameField().performScrollTo().assertTextContains("未保存的平台")
            composeRule.onNodeWithTag("provider_editor_back").performClick()
            composeRule.onNodeWithText("放弃未保存的修改？").assertIsDisplayed()
        }
    }

    @Test
    fun pendingModelIdSurvivesRecreationAndProtectsSystemBack() {
        withIsolatedEnvironment { _, _, store ->
            var closed = false
            val restoration = StateRestorationTester(composeRule)
            restoration.setContent {
                BiliScriptTheme(ReaderThemeMode.LIGHT, ReaderPalette.FLYME) {
                    ProviderEditorScreen(ProviderEditorRoute(ProviderFamily.AI.wireValue), store) { closed = true }
                }
            }
            fun pendingModel() = composeRule.onNodeWithTag("provider_custom_model_input").also {
                composeRule.waitUntil(5_000) {
                    composeRule.onAllNodesWithTag("provider_custom_model_input").fetchSemanticsNodes().isNotEmpty()
                }
            }
            pendingModel().performScrollTo().performTextInput("pending-model")
            Espresso.closeSoftKeyboard()
            restoration.emulateSavedInstanceStateRestore()
            pendingModel().performScrollTo().assertTextContains("pending-model")
            Espresso.pressBack()
            composeRule.waitUntil(5_000) {
                composeRule.onAllNodesWithText("继续编辑").fetchSemanticsNodes().isNotEmpty()
            }
            composeRule.onNodeWithText("继续编辑").assertIsDisplayed().performClick()
            assertFalse(closed)
            pendingModel().assertTextContains("pending-model")
            composeRule.onNodeWithTag("provider_editor_back").performClick()
            composeRule.onNodeWithText("放弃修改").performClick()
            assertTrue(closed)
        }
    }

    @Test
    fun providerDirtyEditorRepeatedBackKeepsDiscardDialogAndButtonsRemainUsable() {
        withIsolatedEnvironment { _, _, store ->
            var backCalled = false
            composeRule.setContent {
                BiliScriptTheme(ReaderThemeMode.LIGHT, ReaderPalette.FLYME, fontSizeScale = 100) {
                    ProviderEditorScreen(ProviderEditorRoute(ProviderFamily.AI.wireValue), store) { backCalled = true }
                }
            }
            composeRule.waitUntil(5_000) {
                composeRule.onAllNodesWithTag("provider_field_enabled").fetchSemanticsNodes().isNotEmpty()
            }
            composeRule.onNodeWithTag("provider_field_enabled").performScrollTo().performClick()
            composeRule.waitForIdle()
            Espresso.pressBack()
            composeRule.waitUntil(5_000) {
                composeRule.onAllNodesWithText("放弃未保存的修改？").fetchSemanticsNodes().isNotEmpty()
            }
            Espresso.pressBack()
            composeRule.waitForIdle()
            composeRule.onNodeWithText("放弃未保存的修改？").assertIsDisplayed()
            assertFalse(backCalled)

            composeRule.onNodeWithText("继续编辑").performClick()
            composeRule.onNodeWithText("放弃未保存的修改？").assertDoesNotExist()
            assertFalse(backCalled)

            composeRule.onNodeWithTag("provider_editor_back").performClick()
            composeRule.onNodeWithText("放弃未保存的修改？").assertIsDisplayed()
            composeRule.onNodeWithText("放弃修改").performClick()
            composeRule.waitForIdle()
            assertTrue(backCalled)
            composeRule.onNodeWithText("放弃未保存的修改？").assertDoesNotExist()
        }
    }

    @Test
    fun providerDiscardDialogSurvivesStateRestorationAndRemainsDismissible() {
        withIsolatedEnvironment { _, _, store ->
            val restoration = StateRestorationTester(composeRule)
            restoration.setContent {
                BiliScriptTheme(ReaderThemeMode.LIGHT, ReaderPalette.FLYME, fontSizeScale = 100) {
                    ProviderEditorScreen(ProviderEditorRoute(ProviderFamily.AI.wireValue), store, {})
                }
            }
            composeRule.waitUntil(5_000) {
                composeRule.onAllNodesWithTag("provider_field_enabled").fetchSemanticsNodes().isNotEmpty()
            }
            composeRule.onNodeWithTag("provider_field_enabled").performScrollTo().performClick()
            composeRule.waitForIdle()
            composeRule.onNodeWithTag("provider_editor_back").performClick()
            composeRule.onNodeWithText("放弃未保存的修改？").assertIsDisplayed()

            restoration.emulateSavedInstanceStateRestore()
            composeRule.onNodeWithText("放弃未保存的修改？").assertIsDisplayed()
            composeRule.onNodeWithText("继续编辑").performClick()
            composeRule.onNodeWithText("放弃未保存的修改？").assertDoesNotExist()
            composeRule.onNodeWithTag("provider_editor_back").performClick()
            composeRule.onNodeWithText("放弃未保存的修改？").assertIsDisplayed()
            composeRule.onNodeWithText("放弃修改").performClick()
            composeRule.onNodeWithText("放弃未保存的修改？").assertDoesNotExist()
        }
    }

    @Test
    fun leavingTransferPageAndCancellingBothDiscardTheCode() {
        withIsolatedEnvironment { _, _, store ->
            composeRule.setContent {
                DeviceConfigurationOverride(DeviceConfigurationOverride.ForcedSize(DpSize(360.dp, 800.dp))) {
                    BiliScriptTheme(ReaderThemeMode.DARK, ReaderPalette.EDITORIAL, fontSizeScale = 130) {
                        SettingsScreen(
                            route = SettingsRoute(),
                            store = store,
                            onBack = {},
                            onOpenProviderEditor = { _, _ -> },
                            onOpenAuthLogin = {}
                        )
                    }
                }
            }
            val entry = composeRule.onNodeWithTag("settings_entry_transfer")
            entry.performScrollTo().performClick()
            val first = startTransfer()
            composeRule.onNodeWithTag("settings_back_button").performClick()
            entry.performScrollTo().performClick()
            val second = startTransfer()
            assertFalse(first == second)
            composeRule.onNodeWithText("取消接收").performScrollTo().performClick()
            composeRule.onNodeWithTag("transfer_code").assertDoesNotExist()
            composeRule.onNodeWithText("接收 API Key").assertIsDisplayed()
        }
    }

    @Test
    fun scanReviewAndConfirmOnlySelectedCredentialsAcrossCategories() = runBlocking {
        withIsolatedEnvironment { _, _, store ->
            val old = ProviderInput(
                id = "shared", name = "本机模型", baseUrl = "https://old.example.com/v1",
                protocol = "openai", models = listOf("demo"), apiKey = UUID.randomUUID().toString()
            )
            val local = store.saveProviders(ProviderFamily.AI, listOf(old)).getOrThrow().single()
            assertTrue(local.hasSavedKey)
            val incoming = old.copy(name = "电脑模型", baseUrl = "https://new.example.com/v1", apiKey = UUID.randomUUID().toString())
            val rows = JSONArray()
                .put(incoming.toJson().put("kind", "ai"))
                .put(JSONObject().put("kind", "asr").put("id", "shared").put("presetId", "custom")
                    .put("name", "电脑转写").put("baseUrl", "https://voice.example.com/v1")
                    .put("enabled", true).put("type", "openai-transcriptions").put("model", "whisper-1")
                    .put("supportsTimestamps", true).put("apiKey", UUID.randomUUID().toString()))
                .put(incoming.copy(id = "skipped", name = "未选模型").toJson().put("kind", "ai"))
            val json = JSONObject().put("entries", rows).toString()
            var qr = ""
            val restoration = StateRestorationTester(composeRule)
            restoration.setContent {
                BiliScriptTheme(ReaderThemeMode.DARK, ReaderPalette.EDITORIAL, fontSizeScale = 100) {
                    val receiver = viewModel { TransferReceiver(store) }
                    val scroll = rememberScrollState()
                    val pane = transferPaneLayout(SettingsSection.TRANSFER, receiver.step)
                    Column(if (pane == SettingsPaneLayout.FIXED) Modifier else Modifier.verticalScroll(scroll)) {
                        TransferSettingsPanel(receiver) { scan, _ ->
                            LaunchedEffect(Unit) { scan(qr) }
                        }
                    }
                }
            }

            fun recognizePackage() {
                qr = TransferTestSender.scan(startTransfer(), json)
                composeRule.onNodeWithText("扫描迁移二维码").performScrollTo().performClick()
                composeRule.waitUntil(5_000) {
                    composeRule.onAllNodesWithText("已识别二维码").fetchSemanticsNodes().isNotEmpty()
                }
                composeRule.onNodeWithText("已识别二维码").assertIsDisplayed()
                composeRule.onNodeWithTag("transfer_entry_0").assertDoesNotExist()
            }

            fun scanPackage() {
                recognizePackage()
                composeRule.waitUntil(5_000) {
                    composeRule.onAllNodesWithTag("transfer_entry_0").fetchSemanticsNodes().isNotEmpty()
                }
            }

            recognizePackage()
            composeRule.onNodeWithText("取消扫码").assertIsDisplayed().performClick()
            composeRule.onNodeWithText("接收 API Key").assertIsDisplayed()

            scanPackage()
            composeRule.onNodeWithText("取消导入").performScrollTo().performClick()
            assertEquals(old.baseUrl, store.listProviders(ProviderFamily.AI).getOrThrow().single().baseUrl)
            assertTrue(store.listProviders(ProviderFamily.ASR).getOrThrow().isEmpty())

            scanPackage()
            composeRule.onNodeWithText("AI 模型").assertExists()
            composeRule.onNodeWithText("语音转写").assertExists()
            val conflict = composeRule.onNodeWithTag("transfer_entry_0")
            conflict.assertIsOff().assertTextContains(old.baseUrl, substring = true)
                .assertTextContains(incoming.baseUrl, substring = true)
            composeRule.onNodeWithTag("transfer_entry_1").assertIsOn()
            composeRule.onNodeWithTag("transfer_entry_2").assertIsOn().performScrollTo().performClick()
            conflict.performScrollTo().performClick()
            composeRule.onNodeWithText("取消").performClick()
            conflict.assertIsOff().performClick()
            composeRule.onNodeWithText("允许替换").performClick()
            restoration.emulateSavedInstanceStateRestore()
            conflict.assertIsOn()
            composeRule.onNodeWithTag("transfer_entry_2").assertIsOff()
            composeRule.onNodeWithText("确认导入（2）").performScrollTo().performClick()
            composeRule.waitUntil(5_000) {
                composeRule.onAllNodesWithText("已保存 2 项凭据。").fetchSemanticsNodes().isNotEmpty()
            }
            val ai = store.listProviders(ProviderFamily.AI).getOrThrow().single()
            val asr = store.listProviders(ProviderFamily.ASR).getOrThrow().single()
            assertEquals(incoming.baseUrl, ai.baseUrl)
            assertEquals("https://voice.example.com/v1", asr.baseUrl)
            assertTrue(ai.hasSavedKey && asr.hasSavedKey)
        }
    }

    @Test
    fun videoTargetsKeepAskFirstAndPrioritizeAssistantsByPackageOrShareLabel() {
        val mail = TargetApp(ComponentName("example.mail", "Send"), "Mail")
        val yuanbao = TargetApp(ComponentName("com.tencent.hunyuan.app.chat", "Share"), "发送给元宝")
        val notes = TargetApp(ComponentName("example.notes", "Save"), "笔记")
        val xiaoai = TargetApp(ComponentName("example.system", "Share"), "问小爱")
        val deepSeek = TargetApp(ComponentName("example.assistant", "Share"), "DeepSeek")
        val apps = listOf(deepSeek, mail, yuanbao, notes, xiaoai).withAssistantsFirst()
        val options = videoTargetOptions(apps)
        assertEquals(
            listOf(null, deepSeek.component, yuanbao.component, xiaoai.component, mail.component, notes.component),
            options.map { it.value }
        )
    }

    @Test
    fun videoTargetShowsAppIconAndConfirmsWithoutPackageNameBeforeSaving() {
        withIsolatedEnvironment { _, _, store ->
            val app = context.videoTargets(VideoDelivery.PASTE, "com.android.settings").first()
            store.setVideoOpening(VideoOpening(delivery = VideoDelivery.PASTE))
            composeRule.setContent {
                BiliScriptTheme(ReaderThemeMode.LIGHT, ReaderPalette.FLYME) {
                    VideoOpeningSettings(store)
                }
            }
            composeRule.onNodeWithTag("settings_video_target").performClick()
            composeRule.waitUntil(5_000) {
                composeRule.onAllNodesWithTag("video_target_icon", useUnmergedTree = true)
                    .fetchSemanticsNodes().isNotEmpty()
            }
            composeRule.onNode(hasScrollToIndexAction()).performScrollToNode(hasText(app.label))
            composeRule.onNodeWithText(app.component.packageName, substring = true).assertDoesNotExist()
            composeRule.onNodeWithText(app.label).performClick()
            composeRule.onNodeWithText("手动粘贴", substring = true).assertIsDisplayed()
            composeRule.onNodeWithText(app.component.packageName, substring = true).assertDoesNotExist()
            assertNull(store.videoOpening.value?.target)
            composeRule.onNodeWithText("确认使用").performClick()
            assertEquals(app.component, store.videoOpening.value?.target?.component)
        }
    }

    @Test
    fun readingPreviewRespectsMinimumSizeAndScalesOnce() {
        var settings by mutableStateOf(MobileSettings(readerFontSizeScale = 70))
        composeRule.setContent {
            BiliScriptTheme(settings.readerTheme, settings.readerPalette, settings.readerFontSizeScale) {
                Column(Modifier.verticalScroll(rememberScrollState())) {
                    AppearanceSettingsPanel(settings, onUpdateSettings = {})
                }
            }
        }
        fun previewStyle(): TextStyle {
            val layouts = mutableListOf<TextLayoutResult>()
            composeRule.onNodeWithTag("settings_font_scale_preview")
                .performScrollTo()
                .performSemanticsAction(SemanticsActions.GetTextLayoutResult) { assertTrue(it(layouts)) }
            return layouts.single().layoutInput.style
        }
        val small = previewStyle()
        assertEquals(12.sp, small.fontSize)
        assertEquals(19.sp, small.lineHeight)
        composeRule.runOnIdle { settings = settings.copy(readerFontSizeScale = 130) }
        assertEquals(19.5.sp, previewStyle().fontSize)
        composeRule.runOnIdle { settings = settings.copy(readerFontSizeScale = 114) }
        val slider = composeRule.onNodeWithTag("settings_font_scale_slider").performScrollTo()
        val range = slider.fetchSemanticsNode().config[SemanticsProperties.ProgressBarRangeInfo]
        assertEquals(114f, range.current, 0.01f)
        slider.performSemanticsAction(SemanticsActions.SetProgress) { assertTrue(it(115f)) }
        composeRule.onNodeWithTag("settings_font_scale_value").assertTextContains("115%")
        slider.performTouchInput { click(center) }
        composeRule.onNodeWithTag("settings_font_scale_value").assertTextContains("100%")
        slider.performSemanticsAction(SemanticsActions.RequestFocus)
            .performKeyInput { pressKey(Key.DirectionRight) }
        assertEquals("105%", slider.fetchSemanticsNode().config[SemanticsProperties.StateDescription])
    }

    @Test
    fun settingsWriteFailureRestoresToggleAndAllowsRetry() {
        val database = "settings-center-${UUID.randomUUID()}.db"
        withIsolatedEnvironment(database = database) { _, _, store ->
            composeRule.setContent {
                BiliScriptTheme(ReaderThemeMode.LIGHT, ReaderPalette.FLYME, fontSizeScale = 100) {
                    SettingsScreen(SettingsRoute("ai"), store, {}, { _, _ -> }, {})
                }
            }
            composeRule.waitUntil(5_000) { store.settingsLoaded.value }
            val toggle = composeRule.onNodeWithTag("settings_cost_guard_toggle")
            context.openOrCreateDatabase(database, 0, null).use { db ->
                db.execSQL("""
                    CREATE TRIGGER block_settings BEFORE INSERT ON local_values
                    WHEN NEW.name = 'androidConfig' BEGIN SELECT RAISE(ABORT, 'storage full'); END
                """)
                toggle.performScrollTo().assertIsOff().performClick()
                val message = "无法保存阅读设置，请检查设备存储空间。"
                composeRule.waitUntil(5_000) { composeRule.onAllNodesWithText(message).fetchSemanticsNodes().isNotEmpty() }
                composeRule.onNodeWithText(message).assertIsDisplayed()
                assertFalse(store.settings.value.enableCostGuard)
                db.execSQL("DROP TRIGGER block_settings")
            }
            toggle.assertIsOff().performClick()
            composeRule.waitUntil(5_000) { store.settings.value.enableCostGuard }
            toggle.assertIsOn()
            assertTrue(runBlocking { store.refreshSettings().getOrThrow().enableCostGuard })
        }
    }

    @Test
    fun settingsSectionsMasterDetailRenderProgressiveDisclosureAndPersistUpdates() {
        withIsolatedEnvironment { _, _, store ->
            val haptics = composeRule.setContentRecordingHaptics {
                val settings by store.settings.collectAsState()
                DeviceConfigurationOverride(
                    DeviceConfigurationOverride.ForcedSize(DpSize(720.dp, 900.dp))
                ) {
                    BiliScriptTheme(
                        mode = settings.readerTheme,
                        palette = settings.readerPalette,
                        fontSizeScale = settings.readerFontSizeScale
                    ) {
                        SettingsScreen(
                            route = SettingsRoute(),
                            store = store,
                            onBack = {},
                            onOpenProviderEditor = { _, _ -> },
                            onOpenAuthLogin = {}
                        )
                    }
                }
            }

            composeRule.waitUntil(5_000) { store.settingsLoaded.value }
            composeRule.waitForIdle()

            // >= 600.dp renders Master-Detail simultaneously and defaults to AI providers
            composeRule.onNodeWithTag("settings_master_pane").assertIsDisplayed()
            composeRule.onNodeWithTag("settings_detail_pane").assertIsDisplayed()
            composeRule.onNodeWithTag("settings_root_view").assertDoesNotExist()
            composeRule.onNodeWithTag("settings_compact_tabs").assertDoesNotExist()
            composeRule.onNodeWithTag("settings_panel_ai").assertIsDisplayed()

            composeRule.onNodeWithTag("settings_cost_guard_toggle").performScrollTo().performClick()
            composeRule.waitUntil(5_000) { store.settings.value.enableCostGuard }
            assertEquals(HapticFeedbackType.ToggleOn, haptics.last())

            composeRule.onNodeWithTag("settings_entry_subtitle_recognition").performScrollTo().performClick()
            composeRule.onNodeWithTag("settings_panel_subtitle_recognition").assertIsDisplayed()
            composeRule.waitUntil(5_000) {
                composeRule.onAllNodesWithText("硅基流动的 FunAudioLLM/SenseVoiceSmall 模型免费（VAD 辅助时间戳）。")
                    .fetchSemanticsNodes().isNotEmpty()
            }
            composeRule.onNodeWithText("中文").performScrollTo().performClick()
            composeRule.waitUntil(5_000) { store.settings.value.asrLanguage == "zh" }

            composeRule.onNodeWithTag("settings_entry_overview_chat").performScrollTo().performClick()
            composeRule.onNodeWithTag("settings_panel_overview_chat").assertIsDisplayed()
            composeRule.onNodeWithTag("settings_overview_summary_mode_segment").performScrollTo()
            composeRule.onNodeWithText("深入").performClick()
            composeRule.waitUntil(5_000) { store.settings.value.overviewSummaryMode == "deep" }
            composeRule.onNodeWithTag("settings_overview_comments_toggle").performScrollTo().performClick()
            composeRule.waitUntil(5_000) { store.settings.value.summaryIncludeComments }
            composeRule.onNodeWithTag("settings_auto_questions_toggle").performScrollTo().assertIsOn().performClick()
            composeRule.waitUntil(5_000) { !store.settings.value.autoGenerateQuestions }
            assertTrue(store.settings.value.chatSendOnEnter)
            composeRule.onNodeWithTag("settings_chat_send_on_enter").performScrollTo().performClick()
            composeRule.waitUntil(5_000) { !store.settings.value.chatSendOnEnter }
            composeRule.onNodeWithTag("settings_web_search_toggle").performScrollTo().assertIsDisplayed()
            composeRule.onNodeWithTag("settings_allow_paid_search_toggle").performScrollTo().assertIsDisplayed()

            // Turn web search off -> hides search parameters; turn back on -> reveals them
            composeRule.onNodeWithTag("settings_web_search_toggle").performScrollTo().performClick()
            composeRule.waitUntil(5_000) { !store.settings.value.webSearchEnabled }
            assertEquals(HapticFeedbackType.ToggleOff, haptics.last())
            composeRule.waitForIdle()
            composeRule.onNodeWithTag("settings_allow_paid_search_toggle").assertDoesNotExist()

            composeRule.onNodeWithTag("settings_web_search_toggle").performScrollTo().performClick()
            composeRule.waitUntil(5_000) { store.settings.value.webSearchEnabled }
            composeRule.waitForIdle()
            composeRule.onNodeWithTag("settings_allow_paid_search_toggle").performScrollTo().performClick()
            composeRule.waitUntil(5_000) { store.settings.value.allowPaidSearchProviders }

            composeRule.onNodeWithTag("settings_entry_appearance").performScrollTo().performClick()
            composeRule.onNodeWithTag("settings_panel_appearance").assertIsDisplayed()
            composeRule.waitUntil(5_000) {
                composeRule.onAllNodesWithTag("settings_panel_tts").fetchSemanticsNodes().isNotEmpty()
            }
            composeRule.onNodeWithText("深色").performClick()
            composeRule.waitUntil(5_000) { store.settings.value.readerTheme == ReaderThemeMode.DARK }
            composeRule.onNodeWithText("数字刊物").performClick()
            composeRule.waitUntil(5_000) { store.settings.value.readerPalette == ReaderPalette.EDITORIAL }

            composeRule.onNodeWithTag("settings_entry_subtitle").performScrollTo().performClick()
            composeRule.onNodeWithTag("settings_panel_subtitle").assertIsDisplayed()
            composeRule.onNodeWithText("VTT").performScrollTo().performClick()
            composeRule.waitUntil(5_000) { store.settings.value.defaultSubtitleExportFormat == "vtt" }

            composeRule.onNodeWithTag("settings_entry_storage").performScrollTo().performClick()
            composeRule.onNodeWithTag("settings_panel_storage").assertIsDisplayed()
            composeRule.onNodeWithTag("settings_chat_history").performScrollTo().performClick()
            composeRule.onNodeWithText("50 条").performClick()
            composeRule.waitUntil(5_000) { store.settings.value.chatHistoryMaxCount == 50 }
            composeRule.onNodeWithTag("settings_about_version").assertDoesNotExist()

            composeRule.onNodeWithTag("settings_entry_about").performScrollTo().performClick()
            composeRule.onNodeWithTag("settings_panel_about").assertIsDisplayed()
            composeRule.onNodeWithTag("settings_about_version").performScrollTo().assertIsDisplayed()
            composeRule.waitUntil(5_000) {
                runCatching {
                    composeRule.onNodeWithTag("settings_about_disclaimer").assertExists()
                    true
                }.getOrDefault(false)
            }
            for (linkId in listOf("website", "github", "releases", "privacy")) {
                composeRule.onNodeWithTag("settings_about_link_$linkId").performScrollTo().assertIsDisplayed()
            }
            composeRule.onNodeWithTag("settings_about_license_text").assertDoesNotExist()
            composeRule.onNodeWithTag("settings_about_license_collapsible").performScrollTo().performClick()
            composeRule.waitForIdle()
            composeRule.onNodeWithTag("settings_about_notices").performScrollTo().performClick()
            val heading = context.assets.open("third-party-notices.txt").bufferedReader().use { it.readLine()!! }
            composeRule.waitUntil(5_000) {
                composeRule.onAllNodesWithText(heading, substring = true).fetchSemanticsNodes().isNotEmpty()
            }
            composeRule.onNodeWithTag("settings_text_close").performClick()
            composeRule.onNodeWithTag("settings_about_license_text")
                .performScrollTo()
                .assertIsDisplayed()
                .assertTextContains("MITNC-1.0", substring = true)
            composeRule.onNodeWithTag("settings_about_disclaimer")
                .performScrollTo()
                .assertIsDisplayed()
            composeRule.onNodeWithText("免责声明").performScrollTo().assertIsDisplayed()

            // Verify persisted round-trip from SQLite/core-worker
            runBlocking {
                val persisted = store.refreshSettings().getOrThrow()
                assertTrue(persisted.enableCostGuard)
                assertEquals("zh", persisted.asrLanguage)
                assertTrue(persisted.webSearchEnabled)
                assertTrue(persisted.allowPaidSearchProviders)
                assertEquals(ReaderThemeMode.DARK, persisted.readerTheme)
                assertEquals(ReaderPalette.EDITORIAL, persisted.readerPalette)
                assertTrue(persisted.summaryIncludeComments)
                assertFalse(persisted.autoGenerateQuestions)
                assertEquals(3, persisted.options.initialQuickPrompts.size)
                assertEquals("deep", persisted.overviewSummaryMode)
                assertEquals("vtt", persisted.defaultSubtitleExportFormat)
                assertEquals(50, persisted.chatHistoryMaxCount)
            }
        }
    }

    @Test
    fun compactProgressiveDisclosureRootNavigationLiveSummaryAndDeepLink() {
        withIsolatedEnvironment { _, _, store ->
            var currentRoute by mutableStateOf(SettingsRoute())
            var rootBackCount = 0

            composeRule.setContent {
                val settings by store.settings.collectAsState()
                DeviceConfigurationOverride(
                    DeviceConfigurationOverride.ForcedSize(DpSize(412.dp, 915.dp))
                ) {
                    BiliScriptTheme(
                        mode = settings.readerTheme,
                        palette = settings.readerPalette,
                        fontSizeScale = settings.readerFontSizeScale
                    ) {
                        SettingsScreen(
                            route = currentRoute,
                            store = store,
                            onBack = { rootBackCount++ },
                            onOpenProviderEditor = { _, _ -> },
                            onOpenAuthLogin = {}
                        )
                    }
                }
            }

            composeRule.waitUntil(5_000) { store.settingsLoaded.value }
            composeRule.waitForIdle()

            // Default SettingsRoute() lands on root overview with no horizontal strip
            composeRule.onNodeWithTag("settings_root_view").assertIsDisplayed()
            composeRule.onNodeWithTag("settings_compact_tabs").assertDoesNotExist()
            composeRule.onNodeWithTag("settings_master_pane").assertDoesNotExist()
            composeRule.onNodeWithTag("settings_detail_pane").assertDoesNotExist()
            composeRule.onNodeWithText("设置").assertIsDisplayed()

            // Core service rows show concise status; preference rows show left subtitles without right summaries
            composeRule.onNodeWithTag("settings_entry_ai")
                .performScrollTo()
                .assertIsDisplayed()
                .assertTextContains("未配置")
            composeRule.onNodeWithTag("settings_entry_subtitle_recognition")
                .performScrollTo()
                .assertIsDisplayed()
                .assertTextContains("未开启")
            composeRule.onNodeWithTag("settings_entry_tts").assertDoesNotExist()
            composeRule.onNodeWithTag("settings_entry_appearance")
                .performScrollTo()
                .assertIsDisplayed()
                .assertTextContains("主题 · 字体 · 朗读")
            composeRule.onNodeWithTag("settings_entry_about")
                .performScrollTo()
                .assertIsDisplayed()
                .assertTextContains("v", substring = true)

            // Tap Appearance row -> pushes detail subpage and switches top bar title
            composeRule.onNodeWithTag("settings_entry_appearance").performClick()
            composeRule.waitForIdle()
            composeRule.onNodeWithTag("settings_detail_pane").assertIsDisplayed()
            composeRule.onNodeWithTag("settings_panel_appearance").assertIsDisplayed()
            composeRule.onNodeWithTag("settings_root_view").assertDoesNotExist()
            composeRule.onNodeWithText("外观与阅读").assertIsDisplayed()

            // Mutate theme + palette, navigate back -> root view restores cleanly without verbose right summaries
            composeRule.onNodeWithText("深色").performClick()
            composeRule.waitUntil(5_000) { store.settings.value.readerTheme == ReaderThemeMode.DARK }
            composeRule.onNodeWithText("数字刊物").performClick()
            composeRule.waitUntil(5_000) { store.settings.value.readerPalette == ReaderPalette.EDITORIAL }

            composeRule.onNodeWithTag("settings_back_button").performClick()
            composeRule.waitForIdle()
            assertEquals(0, rootBackCount)
            composeRule.onNodeWithTag("settings_root_view").assertIsDisplayed()
            composeRule.onNodeWithText("设置").assertIsDisplayed()
            composeRule.onNodeWithTag("settings_entry_appearance")
                .performScrollTo()
                .assertIsDisplayed()

            // Back from root view invokes host onBack
            composeRule.onNodeWithTag("settings_back_button").performClick()
            composeRule.waitForIdle()
            assertEquals(1, rootBackCount)

            // Direct deep-link SettingsRoute(initialGroup = "ai") opens AI subpage and back pops to root
            composeRule.runOnUiThread {
                currentRoute = SettingsRoute(initialGroup = "ai")
            }
            composeRule.waitForIdle()
            composeRule.onNodeWithTag("settings_detail_pane").assertIsDisplayed()
            composeRule.onNodeWithTag("settings_panel_ai").assertIsDisplayed()
            composeRule.onNodeWithTag("settings_root_view").assertDoesNotExist()
            composeRule.onNodeWithText("AI 模型平台").assertIsDisplayed()

            composeRule.onNodeWithTag("settings_back_button").performClick()
            composeRule.waitForIdle()
            assertEquals(1, rootBackCount)
            composeRule.onNodeWithTag("settings_root_view").assertIsDisplayed()
            composeRule.onNodeWithText("设置").assertIsDisplayed()

            // Direct deep-link SettingsRoute(initialGroup = "about") lands on dedicated About subpage
            composeRule.runOnUiThread {
                currentRoute = SettingsRoute(initialGroup = "about")
            }
            composeRule.waitForIdle()
            composeRule.onNodeWithTag("settings_detail_pane").assertIsDisplayed()
            composeRule.onNodeWithTag("settings_panel_about").assertIsDisplayed()
            composeRule.onNodeWithText("关于 BiliScript").assertIsDisplayed()
        }
    }

    private fun releaseCheckHttp(github: () -> String, cnbAvailable: () -> Boolean): NativeHttp {
        val client = OkHttpClient.Builder().addInterceptor { chain ->
            val req = chain.request()
            when {
                req.url.host == "api.github.com" -> req.reply(200, github().toByteArray(), "Content-Type", "application/json")
                !cnbAvailable() -> req.reply(503)
                req.url.encodedPath.endsWith("/latest") ->
                    req.reply(307, headers = arrayOf("Location", "/Edmund724/BiliScript/-/releases/tag/v9.9.4"))
                req.url.encodedPath.endsWith("/download/v9.9.4/BiliScript-v9.9.4-Android.apk") ->
                    req.reply(200, headers = arrayOf("Content-Type", "application/vnd.android.package-archive"))
                else -> req.reply(404)
            }
        }.build()
        return NativeHttp(client)
    }

    @Test
    fun feedbackPreviewsOnlyLatestFailureExportsAllAndHonoursDisabledLogging() {
        var available = true
        val http = releaseCheckHttp({ "invalid" }, { available })
        withIsolatedEnvironment(http) { storage, _, store ->
            val log = storage.feedback
            val file = File.createTempFile("diagnostics-", ".txt", context.cacheDir)
            val dispatched = mutableListOf<Intent>()
            val external = object : ContextWrapper(context) {
                override fun startActivity(intent: Intent) {
                    dispatched += intent
                    throw ActivityNotFoundException()
                }
            }
            val picker = object : ActivityResultRegistryOwner {
                override val activityResultRegistry = object : ActivityResultRegistry() {
                    override fun <I, O> onLaunch(
                        requestCode: Int, contract: ActivityResultContract<I, O>, input: I, options: ActivityOptionsCompat?
                    ) {
                        check(contract.createIntent(context, input).type == "text/plain")
                        check(dispatchResult(requestCode, Activity.RESULT_OK, Intent().setData(Uri.fromFile(file))))
                    }
                }
            }
            try {
                runBlocking {
                    val _ = store.checkForUpdates("1.0.0").getOrThrow()
                    available = false
                    val _ = store.checkForUpdates("1.0.0").getOrThrow()
                    log.task("chat").apply {
                        identify("deepseek", "https://private.invalid", "private-model")
                        reason("private-error")
                    }.finish(failed = true)
                }
                composeRule.setContent {
                    BiliScriptTheme(ReaderThemeMode.LIGHT, ReaderPalette.FLYME) {
                        CompositionLocalProvider(LocalActivityResultRegistryOwner provides picker, LocalContext provides external) {
                            SettingsScreen(SettingsRoute(), store, {}, { _, _ -> }, {})
                        }
                    }
                }
                composeRule.onNodeWithTag("settings_entry_feedback").performScrollTo().performClick()
                composeRule.waitUntil(5_000) {
                    composeRule.onAllNodesWithTag("settings_feedback_summary").fetchSemanticsNodes().isNotEmpty()
                }
                composeRule.onNodeWithTag("settings_feedback_summary").assertTextContains("自定义", substring = true)
                composeRule.onNodeWithTag("settings_feedback_email").performScrollTo().performClick()
                val draft = dispatched.single()
                assertEquals(Intent.ACTION_SENDTO, draft.action)
                assertEquals("mailto", draft.data?.scheme)
                assertEquals(log.email, draft.getStringArrayExtra(Intent.EXTRA_EMAIL)?.single())
                val summary = checkNotNull(draft.getStringExtra(Intent.EXTRA_TEXT))
                assertTrue(summary.contains("对话 · 失败"))
                assertFalse(summary.contains("检查更新"))
                assertFalse(summary.contains("private"))
                composeRule.onNodeWithText("无法打开邮件应用", substring = true).assertExists()
                composeRule.onNodeWithTag("settings_feedback_include").assertIsOn().performClick()
                composeRule.onNodeWithTag("settings_feedback_summary").assertDoesNotExist()
                composeRule.onNodeWithTag("settings_feedback_email").performScrollTo().performClick()
                assertNull(dispatched.last().getStringExtra(Intent.EXTRA_TEXT))
                assertFalse(dispatched.last().dataString.orEmpty().contains("body="))
                composeRule.onNodeWithTag("settings_feedback_video_comments").performScrollTo().performClick()
                assertEquals(log.videoCommentsUrl, dispatched.last().dataString)
                composeRule.onNodeWithTag("settings_feedback_issues").performScrollTo().performClick()
                assertEquals(log.issuesUrl, dispatched.last().dataString)
                composeRule.onNodeWithTag("settings_feedback_preview").performScrollTo().performClick()
                composeRule.onNodeWithTag("settings_text_preview").assertIsDisplayed()
                composeRule.onNodeWithTag("settings_text_close").performClick()
                composeRule.onNodeWithTag("settings_feedback_export").performScrollTo().performClick()
                composeRule.waitUntil(5_000) {
                    composeRule.onAllNodesWithText("已保存诊断日志。").fetchSemanticsNodes().isNotEmpty()
                }
                val text = file.readText()
                assertTrue(text.contains("检查更新 · 已恢复"))
                assertTrue(text.contains("检查更新 · 失败"))
                assertTrue(text.contains("重试 1 次"))
                assertFalse(text.contains("private"))
                composeRule.onNodeWithTag("settings_feedback_record").performScrollTo().assertIsOn().performClick()
                composeRule.onNodeWithTag("settings_feedback_confirm").performClick()
                composeRule.waitUntil(5_000) { runBlocking { !log.snapshot().enabled } }
                runBlocking {
                    val _ = store.checkForUpdates("1.0.0").getOrThrow()
                    assertEquals(0L, log.snapshot().usedBytes)
                }
                composeRule.onNodeWithTag("settings_feedback_record").assertIsOff()
            } finally {
                file.delete()
            }
        }
    }

    @Test
    fun aboutSubpageChecksUpdatesWithApkFilterAndFallback() {
        var cnbAvailable = false
        var responseJson = """
            [
              {
                "tag_name": "v9.9.2",
                "name": "v9.9.2 — 仅桌面端热修",
                "draft": false,
                "prerelease": false,
                "published_at": "2026-12-20T00:00:00Z",
                "html_url": "https://github.com/Edmund724/BiliScript/releases/tag/v9.9.2",
                "assets": [
                  { "name": "BiliScript-v9.9.2-Chromium.zip", "browser_download_url": "https://github.com/c.zip" }
                ]
              },
              {
                "tag_name": "v9.9.1",
                "name": "v9.9.1 — Android 新版本",
                "body": "# v9.9.1\n\n本次更新优化了**原生伴读性能**并缩减正式包体积。\n\n---\n\n## 升级方式\n\n下载 APK 覆盖安装。",
                "draft": false,
                "prerelease": false,
                "published_at": "2026-12-19T00:00:00Z",
                "html_url": "https://github.com/Edmund724/BiliScript/releases/tag/v9.9.1",
                "assets": [
                  { "name": "BiliScript-v9.9.1-Android.apk", "browser_download_url": "https://github.com/a.apk" }
                ]
              }
            ]
        """.trimIndent()
        val stubHttp = releaseCheckHttp({ responseJson }, { cnbAvailable })

        withIsolatedEnvironment(http = stubHttp) { _, _, store ->
            composeRule.setContent {
                val settings by store.settings.collectAsState()
                BiliScriptTheme(
                    mode = settings.readerTheme,
                    palette = settings.readerPalette,
                    fontSizeScale = settings.readerFontSizeScale
                ) {
                    SettingsScreen(
                        route = SettingsRoute(initialGroup = "about"),
                        store = store,
                        onBack = {},
                        onOpenProviderEditor = { _, _ -> },
                        onOpenAuthLogin = {}
                    )
                }
            }

            composeRule.waitUntil(5_000) { store.settingsLoaded.value }
            composeRule.onNodeWithTag("settings_about_check_update").performScrollTo().performClick()
            composeRule.waitUntil(5_000) {
                runCatching {
                    composeRule.onNodeWithTag("settings_about_update_feedback").assertExists()
                    true
                }.getOrDefault(false)
            }
            composeRule.onNodeWithText("发现新版本 v9.9.1 · 2026-12-19").assertIsDisplayed()
            composeRule.onNodeWithText("Android 新版本").assertIsDisplayed()
            composeRule.onNodeWithTag("settings_about_update_summary")
                .assertIsDisplayed()
                .assertTextContains("原生伴读性能", substring = true)
            composeRule.onNodeWithTag("settings_about_update_open_release").assertIsDisplayed()

            responseJson = """
                [
                  {
                    "tag_name": "v9.9.3",
                    "name": "v9.9.3 — 桌面热修",
                    "draft": false,
                    "prerelease": false,
                    "published_at": "2026-12-21T00:00:00Z",
                    "html_url": "https://github.com/Edmund724/BiliScript/releases/tag/v9.9.3",
                    "assets": [
                      { "name": "BiliScript-v9.9.3-Chromium.zip", "browser_download_url": "https://github.com/c.zip" }
                    ]
                  }
                ]
            """.trimIndent()
            composeRule.onNodeWithTag("settings_about_check_update").performScrollTo().performClick()
            composeRule.waitUntil(5_000) {
                runCatching {
                    composeRule.onNodeWithText("未找到可用的 Android 安装包").assertExists()
                    true
                }.getOrDefault(false)
            }
            composeRule.onNodeWithText("未找到可用的 Android 安装包").assertIsDisplayed()
            composeRule.onNodeWithTag("settings_about_link_cnb").assertExists()

            cnbAvailable = true
            composeRule.onNodeWithTag("settings_about_check_update").performScrollTo().performClick()
            composeRule.waitUntil(5_000) {
                composeRule.onAllNodesWithText("发现新版本 v9.9.4").fetchSemanticsNodes().isNotEmpty()
            }
            composeRule.onNodeWithText("前往 CNB 下载").performScrollTo().assertIsDisplayed()
        }
    }

    @Test
    fun providerEditorDirtyConfirmationSavedKeyNonEchoTencentPackingAndLanError() {
        // Pure HTTPS validation
        assertNull(validateHttpsBaseUrl("https://api.deepseek.com/v1"))
        assertNotNull(validateHttpsBaseUrl("http://localhost:8080/v1"))
        assertNotNull(validateHttpsBaseUrl("https://api.example.com/v1?token=1"))

        // Tencent ASR triple credential JSON packing & validation
        val packedWithApp = encodeTencentCredentialsJson("AKID_DEMO", "SEC_DEMO", "12500001")
        val parsedWithApp = JSONObject(packedWithApp)
        assertEquals("AKID_DEMO", parsedWithApp.getString("secretId"))
        assertEquals("SEC_DEMO", parsedWithApp.getString("secretKey"))
        assertEquals("12500001", parsedWithApp.getString("appId"))
        assertEquals("12500001", decodeTencentCredentialsJson(packedWithApp).appId)

        val packedNoApp = encodeTencentCredentialsJson("AKID_ONLY", "SEC_ONLY", "")
        assertFalse(JSONObject(packedNoApp).has("appId"))

        val partialTencentDraft = ProviderEditorDraft(
            form = ProviderForm(
                id = "tencent-asr",
                presetId = "tencent-asr",
                type = "tencent-asr",
                baseUrl = "https://asr.tencentcloudapi.com"
            ),
            tencentSecretId = "AKID_ONLY",
            tencentSecretKey = ""
        )
        assertNotNull(partialTencentDraft.resolveCredentialError(ProviderFamily.ASR))
        val validTencentDraft = partialTencentDraft.copy(tencentSecretKey = "SEC_ONLY", tencentAppId = "125123")
        assertNull(validTencentDraft.resolveCredentialError(ProviderFamily.ASR))
        assertEquals(
            encodeTencentCredentialsJson("AKID_ONLY", "SEC_ONLY", "125123"),
            validTencentDraft.toProviderInput(ProviderFamily.ASR).apiKey
        )

        // Android 17 LAN error formatting
        val lanMsg = formatProviderFailureMessage(ProviderFamily.AI, "timeout", isLocalNetworkError = true)
        assertTrue(lanMsg.contains("Android 17"))
        assertTrue(lanMsg.contains("局域网"))

        // Compose UI check: saved key never echoed, dirty leave confirm dialog, LAN failure banner
        val existing = ProviderItem(
            id = "demo-ai",
            name = "Demo AI",
            baseUrl = "https://demo.local/v1",
            presetId = "custom",
            models = listOf("demo-model"),
            protocol = "openai",
            enabled = true,
            requiresKey = true,
            hasSavedKey = true
        )
        val seed = buildDraftFromExisting(existing)
        assertEquals("", seed.apiKeyInput)

        var backCalled = false
        composeRule.setContent {
            var draft by remember { mutableStateOf(seed) }
            BiliScriptTheme(mode = ReaderThemeMode.LIGHT, palette = ReaderPalette.FLYME) {
                ProviderEditorScreenContent(
                    family = ProviderFamily.AI,
                    loading = false,
                    loadError = null,
                    isEditing = true,
                    hasSavedKey = true,
                    originalBaseUrl = existing.baseUrl,
                    presets = emptyList(),
                    draft = draft,
                    initialDraft = seed,
                    onDraftChange = { draft = it },
                    onSelectPresetForCreate = {},
                    testing = false,
                    testResult = ProviderTestResult(
                        ok = false,
                        error = "AI 服务连接失败",
                        isLocalNetworkError = true
                    ),
                    onTestConnection = {},
                    fetchingModels = false,
                    remoteModels = emptyList(),
                    remoteModelsError = null,
                    remoteModelsLocalError = false,
                    onFetchRemoteModels = {},
                    saving = false,
                    saveError = null,
                    onSave = {},
                    onBack = { backCalled = true }
                )
            }
        }

        composeRule.onNodeWithText("已保存密钥（留空保持不变）").assertIsDisplayed()
        val secret = composeRule.onNodeWithTag("provider_field_api_key")
        fun displayedKey(): String {
            val layouts = mutableListOf<TextLayoutResult>()
            secret.performSemanticsAction(SemanticsActions.GetTextLayoutResult) { assertTrue(it(layouts)) }
            return layouts.single().layoutInput.text.text
        }
        val typed = "temporary-input"
        secret.performScrollTo().performTextInput(typed)
        assertFalse(displayedKey().contains(typed))
        composeRule.onNodeWithContentDescription("显示密钥").performClick()
        assertEquals(typed, displayedKey())
        composeRule.onNodeWithContentDescription("隐藏密钥").performClick()
        assertFalse(displayedKey().contains(typed))
        val clear = composeRule.onNodeWithTag("provider_clear_saved_key")
        clear.performScrollTo().performClick()
        clear.performClick()
        assertEquals("", displayedKey())
        // Android 17 LAN error banner displayed
        composeRule.onNodeWithTag("provider_test_error").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("Android 17 局域网访问限制提示").assertIsDisplayed()

        // Make form dirty and verify leave confirmation dialog
        composeRule.onNodeWithTag("provider_field_name").performScrollTo().performTextInput(" Edited")
        composeRule.onNodeWithTag("provider_editor_back").performClick()
        composeRule.onNodeWithText("放弃未保存的修改？").assertIsDisplayed()
        assertFalse(backCalled)

        // Stay on screen first
        composeRule.onNodeWithText("继续编辑").performClick()
        assertFalse(backCalled)

        // Confirm discard
        composeRule.onNodeWithTag("provider_editor_back").performClick()
        composeRule.onNodeWithText("放弃修改").performClick()
        assertTrue(backCalled)
    }

    @Test
    fun cacheLruTrimAndClearDerivedCachePreservesUserAssets() = runBlocking {
        withIsolatedEnvironment { storage, _, store ->
            // Seed evictable cache entries totaling 80 MiB (> 50 MiB budget)
            val runtime = CoreRuntime(context) { storage.bind(this) }
            try {
                runtime.evaluate(
                    """
                    (async () => {
                        const s = biliscriptCore.storage;
                        await s.set("user-asset", "androidDraft:legacy", "旧草稿");
                        const chunk = 20 * 1024 * 1024;
                        await s.writeCacheEntry("cache_a", "a", { family: "sub", clipKey: "clipA", nowMs: 1, bytes: chunk });
                        await s.writeCacheEntry("cache_b", "b", { family: "sub", clipKey: "clipB", nowMs: 2, bytes: chunk });
                        await s.writeCacheEntry("cache_c", "c", { family: "sub", clipKey: "clipC", nowMs: 3, bytes: chunk });
                        await s.writeCacheEntry("cache_d", "d", { family: "sub", clipKey: "clipD", nowMs: 4, bytes: chunk });
                        return "ok";
                    })()
                    """.trimIndent()
                )
            } finally {
                runtime.close()
            }

            val clipKey = "bilibili|BV1assetTest|1"
            val conversationId = "conv-preserved-1"
            store.saveConversation(
                JSONObject()
                    .put("id", conversationId)
                    .put("kind", "chat")
                    .put("contextKey", clipKey)
                    .put("isVideoContext", true)
                    .put("title", "重要对话")
                    .put("createdAt", 1700000000000L)
                    .put("updatedAt", 1700000000000L)
                    .put(
                        "messages",
                        JSONArray().put(JSONObject().put("role", "user").put("content", "请保留这条对话"))
                    )
            ).getOrThrow()

            val initialBytes = store.refreshCacheBytes().getOrThrow()
            assertEquals(80L * 1024L * 1024L, initialBytes)

            // Updating videoCacheMaxMb to 50 triggers LRU trim automatically and refreshes cacheBytes
            val settings = store.updateSettings(JSONObject().put("videoCacheMaxMb", 50)).getOrThrow()
            assertEquals(50, settings.videoCacheMaxMb)
            val trimmedBytes = store.cacheBytes.value
            assertTrue("Expected trimmedBytes <= 50 MiB, got $trimmedBytes", trimmedBytes <= 50L * 1024L * 1024L)
            assertTrue("Expected some cache retained within 50 MiB, got $trimmedBytes", trimmedBytes > 0L)

            // Seed an expired temporary backup file to verify clearDerivedCache cleans exports too
            val exportsDir = File(context.cacheDir, ArtifactExporter.EXPORTS_DIR_NAME).apply { mkdirs() }
            val expiredExport = File(exportsDir, "stale-clear-${UUID.randomUUID()}.json").apply {
                writeText("{}", Charsets.UTF_8)
                setLastModified(System.currentTimeMillis() - 48L * 60L * 60L * 1000L)
            }
            try {
                // Clear derived cache zeroes cache bytes while preserving notes & conversations
                val afterClear = store.clearDerivedCache().getOrThrow()
                assertEquals(0L, afterClear)
                assertEquals(0L, store.cacheBytes.value)
                assertFalse("Expired backup temp file should be cleaned on clearDerivedCache", expiredExport.exists())
            } finally {
                expiredExport.delete()
            }

            val verifyRuntime = CoreRuntime(context) { storage.bind(this) }
            try {
                val keysRaw = verifyRuntime.evaluate("biliscriptCore.storage.listKeys('user-asset').then(JSON.stringify)")
                val assetKeys = JSONArray(keysRaw)
                assertTrue("User assets must survive clearDerivedCache", assetKeys.length() >= 2)

                val convRaw = verifyRuntime.evaluate(
                    "biliscriptCore.reader.history.loadConversation(${JSONObject.quote(clipKey)}, ${JSONObject.quote(conversationId)}).then(v => JSON.stringify(v ?? null))"
                )
                assertFalse("Saved conversation must survive clearDerivedCache", convRaw == "null")
                val restoredConv = JSONObject(convRaw)
                assertEquals("重要对话", restoredConv.getString("title"))
                assertEquals(
                    "请保留这条对话",
                    restoredConv.getJSONArray("messages").getJSONObject(0).getString("content")
                )
            } finally {
                verifyRuntime.close()
            }
        }
    }

    @Test
    fun importShowsOnlyTheSkippedSearchCountAndClearsItForTheNextFile() {
        withIsolatedEnvironment { _, _, store ->
            val file = File.createTempFile("settings-import-", ".json", context.cacheDir)
            val picker = object : ActivityResultRegistryOwner {
                override val activityResultRegistry = object : ActivityResultRegistry() {
                    override fun <I, O> onLaunch(
                        requestCode: Int, contract: ActivityResultContract<I, O>, input: I, options: ActivityOptionsCompat?
                    ) {
                        check(contract is ActivityResultContracts.OpenDocument)
                        check(dispatchResult(requestCode, Activity.RESULT_OK, Intent().setData(Uri.fromFile(file))))
                    }
                }
            }
            fun importFile(json: String) {
                file.writeText(json)
                composeRule.onNodeWithTag("settings_import_button").performScrollTo().performClick()
                composeRule.waitUntil(5_000) { composeRule.onAllNodesWithText("确认导入").fetchSemanticsNodes().isNotEmpty() }
                composeRule.onNodeWithText("确认导入").performClick()
                composeRule.waitUntil(5_000) {
                    composeRule.onAllNodesWithTag("settings_backup_feedback").fetchSemanticsNodes().isNotEmpty()
                }
                composeRule.onNodeWithTag("settings_backup_feedback").performScrollTo().assertIsDisplayed()
                composeRule.onNodeWithText("private-fixture", substring = true).assertDoesNotExist()
            }
            try {
                composeRule.setContent {
                    CompositionLocalProvider(LocalActivityResultRegistryOwner provides picker) {
                        BiliScriptTheme(ReaderThemeMode.LIGHT, ReaderPalette.FLYME, fontSizeScale = 100) {
                            SettingsScreen(SettingsRoute("storage"), store, {}, { _, _ -> }, {})
                        }
                    }
                }
                composeRule.waitUntil(5_000) { store.settingsLoaded.value }
                importFile("""
                    {"app":"biliscript","schemaVersion":1,"settings":{"readerPalette":"editorial"},
                     "providers":{"search":[
                        {"id":"private-fixture-1","name":"private-fixture","type":"you","baseUrl":"https://api.you.com"},
                        {"id":"private-fixture-2","type":"volcengine","baseUrl":"https://open.feedcoopapi.com"},
                        {"id":"web","type":"firecrawl","baseUrl":"https://search.test"}
                     ]}}
                """.trimIndent())
                assertEquals(ReaderPalette.EDITORIAL, store.settings.value.readerPalette)
                composeRule.onNodeWithText("已跳过本机不支持的 2 个搜索服务，其余兼容配置已导入。").assertIsDisplayed()
                importFile("""{"app":"biliscript","schemaVersion":1,"settings":{"readerPalette":"flyme"}}""")
                assertEquals(ReaderPalette.FLYME, store.settings.value.readerPalette)
                composeRule.onNodeWithText("配置已导入并立即生效。").assertIsDisplayed()
                importFile("""
                    {"app":"biliscript","schemaVersion":1,"settings":{"readerPalette":"editorial"},
                     "providers":{"search":[{"id":"private-fixture","type":"you","baseUrl":"https://bad.test/?invalid"}]}}
                """.trimIndent())
                composeRule.onNodeWithText("操作未完成").assertIsDisplayed()
                assertEquals(ReaderPalette.FLYME, store.settings.value.readerPalette)
            } finally {
                file.delete()
            }
        }
    }

    @Test
    fun configBackupRedactionSizeLimitTempCleanupAndRoundTripImport() = runBlocking {
        val secretMarker = "sk-topsecret-${UUID.randomUUID()}"
        var exportedJson = ""

        withIsolatedEnvironment { _, _, sourceStore ->
            val providers = sourceStore.saveProviders(
                ProviderFamily.AI,
                listOf(
                    ProviderInput(
                        id = "demo-provider",
                        name = "Demo Provider",
                        baseUrl = "https://api.example.com/v1",
                        presetId = "custom",
                        models = listOf("model-alpha", "model-beta"),
                        protocol = "openai",
                        enabled = true,
                        requiresKey = true,
                        apiKey = secretMarker
                    )
                )
            ).getOrThrow()
            assertTrue(providers.single().hasSavedKey)

            val settings = sourceStore.updateSettings(
                JSONObject()
                    .put("readerTheme", "dark")
                    .put("readerPalette", "editorial")
                    .put("readerFontSizeScale", 115)
                    .put("defaultModel", "demo-provider")
                    .put("defaultAiModel", "model-beta")
            ).getOrThrow()
            assertEquals("model-beta", settings.defaultAiModel)

            exportedJson = sourceStore.exportRedactedSettingsJson().getOrThrow()
            assertFalse(exportedJson.contains(secretMarker))

            // Kotlin-side defense-in-depth redaction check passes for valid export
            val redactionCheck = ConfigBackupExporter.verifyRedactedBackupJson(exportedJson)
            assertTrue("Expected redaction ok, violations: ${redactionCheck.violations}", redactionCheck.ok)

            // Rejects leaked apiKey
            val leakedKey = JSONObject(exportedJson).apply {
                getJSONObject("providers").getJSONArray("ai").getJSONObject(0).put("apiKey", "leaked-key")
            }
            assertFalse(ConfigBackupExporter.verifyRedactedBackupJson(leakedKey.toString()).ok)

            // Rejects includesSecrets == true
            val secretFlagTrue = JSONObject(exportedJson).put("includesSecrets", true)
            assertFalse(ConfigBackupExporter.verifyRedactedBackupJson(secretFlagTrue.toString()).ok)

            // Rejects leaked Bilibili auth cookie fields
            val leakedBili = JSONObject(exportedJson).apply {
                getJSONObject("settings").put("SESSDATA", "cookie-val")
            }
            assertFalse(ConfigBackupExporter.verifyRedactedBackupJson(leakedBili.toString()).ok)

            // Rejects > 1 MiB payload
            val oversized = ByteArray(CONFIG_BACKUP_MAX_BYTES + 16) { 'a'.code.toByte() }
            assertTrue(
                ConfigBackupExporter.readUtf8WithinLimit(ByteArrayInputStream(oversized)).isFailure
            )

            // Temp export file creation, expired cleanup (> 24h), and FileProvider share intent via unified ArtifactExporter seam
            val exportsDir = File(context.cacheDir, ArtifactExporter.EXPORTS_DIR_NAME).apply { mkdirs() }
            val leakedGuardTarget = File(exportsDir, "leaked-should-not-write.json").apply { delete() }
            val leakedShareResult = runBlocking {
                ConfigBackupExporter.shareRedactedBackup(
                    context = context,
                    redactedJson = leakedKey.toString(),
                    fileName = leakedGuardTarget.name,
                    onDispatchIntent = { _, _ -> error("Unredacted backup must never dispatch share intent") }
                )
            }
            assertTrue(leakedShareResult.isFailure)
            assertFalse("Unredacted backup must never write to disk", leakedGuardTarget.exists())

            val expiredFile = File(exportsDir, "expired-old.json").apply {
                writeText("{}", Charsets.UTF_8)
                setLastModified(System.currentTimeMillis() - 48L * 60L * 60L * 1000L)
            }
            var dispatchedFile: File? = null
            var shareIntent: Intent? = null
            val written = runBlocking {
                ConfigBackupExporter.shareRedactedBackup(
                    context = context,
                    redactedJson = exportedJson,
                    fileName = ConfigBackupExporter.formatBackupFileName(),
                    onDispatchIntent = { file, intent ->
                        dispatchedFile = file
                        shareIntent = intent
                    }
                )
            }.getOrThrow()
            try {
                assertTrue(written.exists())
                assertEquals(written, dispatchedFile)
                assertTrue(written.name.matches(Regex("""biliscript-config-\d{4}-\d{2}-\d{2}\.json""")))
                assertFalse("Expired export file must be auto-cleaned", expiredFile.exists())

                val chooser = shareIntent
                assertNotNull(chooser)
                assertEquals(Intent.ACTION_CHOOSER, chooser!!.action)
                val target = IntentCompat.getParcelableExtra(chooser, Intent.EXTRA_INTENT, Intent::class.java)
                assertNotNull(target)
                assertEquals(Intent.ACTION_SEND, target!!.action)
                assertEquals(CONFIG_BACKUP_MIME_TYPE, target.type)
                assertTrue((target.flags and Intent.FLAG_GRANT_READ_URI_PERMISSION) != 0)
            } finally {
                written.delete()
                expiredFile.delete()
                leakedGuardTarget.delete()
            }
        }

        // Round-trip import into a completely fresh isolated ReaderStore
        val inspection = ConfigBackupExporter.inspectBackupJson(exportedJson).getOrThrow()
        assertFalse(inspection.includesSecrets)
        assertEquals(1, inspection.aiProviderCount)

        withIsolatedEnvironment { _, _, targetStore ->
            val imported = targetStore.importSettingsJson(exportedJson).getOrThrow()
            assertEquals(ReaderThemeMode.DARK, imported.readerTheme)
            assertEquals(ReaderPalette.EDITORIAL, imported.readerPalette)
            assertEquals(115, imported.readerFontSizeScale)
            assertEquals("demo-provider", imported.defaultModel)
            assertEquals("model-beta", imported.defaultAiModel)

            val providers = targetStore.listProviders(ProviderFamily.AI).getOrThrow()
            assertEquals(1, providers.size)
            assertEquals("demo-provider", providers[0].id)
            assertFalse("Redacted import must not fabricate saved key", providers[0].hasSavedKey)
        }
    }
}
