package com.biliscript.reader

import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toAwtImage
import androidx.compose.ui.test.*
import androidx.compose.ui.test.v2.runDesktopComposeUiTest
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.sample.SampleTheme
import com.biliscript.mobile.settings.AboutDetails
import com.biliscript.mobile.settings.AboutLink
import com.biliscript.mobile.settings.AboutSettings
import com.biliscript.mobile.settings.AppearancePreferences
import com.biliscript.mobile.settings.Choice
import com.biliscript.mobile.settings.MobileSettings
import com.biliscript.mobile.settings.ModelAccount
import com.biliscript.mobile.settings.ModelAccounts
import com.biliscript.mobile.settings.ProviderActions
import com.biliscript.mobile.settings.ProviderEditorTarget
import com.biliscript.mobile.settings.ProviderEditor
import com.biliscript.mobile.settings.ProviderEditorStatus
import com.biliscript.mobile.settings.ProviderFamily
import com.biliscript.mobile.settings.ProviderForm
import com.biliscript.mobile.settings.ProviderItem
import com.biliscript.mobile.settings.ProviderListSection
import com.biliscript.mobile.settings.ReadingScaleSettings
import com.biliscript.mobile.settings.ResolvedSettingsSearchEntry
import com.biliscript.mobile.settings.SettingsOption
import com.biliscript.mobile.settings.SettingsOptions
import com.biliscript.mobile.settings.SettingsSearchIndex
import com.biliscript.mobile.settings.SettingsSearchItem
import com.biliscript.mobile.settings.SettingsSearchPlatform
import com.biliscript.mobile.settings.SettingsSearchPlatformMeta
import com.biliscript.mobile.settings.SettingsSearchPlatforms
import com.biliscript.mobile.settings.SettingsSection
import com.biliscript.mobile.settings.SettingsSectionStatuses
import com.biliscript.mobile.settings.SettingsWorkspace
import com.biliscript.mobile.settings.SpeechPreferences
import com.biliscript.mobile.settings.SpeechPreset
import com.biliscript.mobile.settings.SpeechProvider
import com.biliscript.mobile.settings.SubtitleSettingsPanel
import com.biliscript.mobile.settings.SystemVoicePicker
import com.biliscript.mobile.settings.resolveSettingsSearchEntries
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.ReaderFontScale
import com.biliscript.mobile.theme.ReaderPalette
import com.biliscript.mobile.theme.ReaderThemeMode
import com.biliscript.mobile.theme.biliVerticalScroll
import java.io.File
import javax.imageio.ImageIO
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield

@OptIn(ExperimentalTestApi::class)
class SettingsRenderingTest {
    @Test fun switchingFromCloudPlaybackToSystemVoiceReplacesQuotaAndStopsPreview() {
        runDesktopComposeUiTest(width = 360, height = 740) {
            val provider = SpeechProvider("demo", "sambert", "云端朗读", "example.org", "中文", "按字符计费", true)
            var active by mutableStateOf(provider.id)
            var playing by mutableStateOf(false)
            var voice by mutableStateOf("first")
            var rate by mutableStateOf(1.0)
            var volume by mutableStateOf(0.8)
            setContent {
                SampleTheme(ReaderThemeMode.LIGHT) {
                    SpeechPreferences(
                        rows = listOf(provider),
                        presets = listOf(SpeechPreset(provider.kind, provider.name, provider.quota)),
                        active = active,
                        rate = rate,
                        volume = volume,
                        playing = playing,
                        busy = false,
                        error = "",
                        onRetry = {},
                        onAdd = {},
                        onEdit = {},
                        onDelete = {},
                        onProviderChange = { active = it },
                        onRateChange = { rate = it },
                        onVolumeChange = { volume = it },
                        onTogglePreview = { playing = !playing },
                        modifier = Modifier.biliVerticalScroll().padding(BiliScriptTheme.pageGutter)
                    ) {
                        SystemVoicePicker(
                            selected = voice,
                            options = listOf(SettingsOption("first", "普通话"), SettingsOption("second", "粤语")),
                            loading = false,
                            notice = null,
                            onSelect = { voice = it }
                        )
                    }
                }
            }
            onNodeWithTag("tts_row_demo").assertTextContains("使用中")
            onNodeWithText("系统音色").assertDoesNotExist()
            onNodeWithTag("tts_preview").assertTextContains("按字符计费", substring = true)
            captureSettings("speech-360-flyme-light")
            onNodeWithTag("tts_active").performClick()
            onNodeWithText("系统语音").performClick()
            onNodeWithText("系统音色").performClick()
            onNodeWithText("粤语").performClick()
            onNodeWithTag("tts_rate").performScrollTo().performClick()
            onNodeWithText("1.25×").performClick()
            onNodeWithTag("tts_volume").performScrollTo().performClick()
            onNodeWithText("70%").performScrollTo().performClick()
            onNodeWithTag("tts_preview").performScrollTo().assertTextContains("系统语音引擎", substring = true).performClick()
            onNodeWithTag("tts_preview").assertTextContains("停止试听").performClick()
            runOnIdle {
                assertEquals("", active)
                assertEquals("second", voice)
                assertEquals(1.25, rate, 0.0)
                assertEquals(0.7, volume, 0.0)
                assertEquals(false, playing)
            }
        }
    }

    @Test fun appleSettingsSearchNavigatesToShippedLicenseWithoutAndroidUpdateActions() {
        val data = SettingsResources { File("sample", it).readText() }
        val logo = loadLogo()
        runDesktopComposeUiTest(width = 365, height = 730) {
            var active by mutableStateOf<SettingsSection?>(null)
            setContent {
                SampleTheme(ReaderThemeMode.DARK, ReaderPalette.EDITORIAL) {
                    SettingsWorkspace(
                        statuses = SettingsSectionStatuses("", ""),
                        activeSection = active,
                        onSectionChange = { active = it },
                        onBack = {},
                        availableSections = listOf(SettingsSection.ABOUT, SettingsSection.APPEARANCE),
                        searchEntries = data.entries
                    ) {
                        AppleAboutContent(
                            about = data.about,
                            appVersion = "0.1.0",
                            icon = logo,
                            readThirdPartyNotices = { File("sample", "third-party-notices.txt").readText() }
                        ) { true }
                    }
                }
            }
            onNodeWithTag("settings_entry_about").performClick()
            onNodeWithText("iOS 视频伴读工作台（实验版）").assertIsDisplayed()
            captureSettings("apple-about-editorial-dark")
            onNodeWithTag("settings_search_button").performClick()
            onNodeWithTag("settings_search_input").performTextInput("检查更新")
            onNodeWithTag("settings_search_empty").assertIsDisplayed()
            onNodeWithTag("settings_search_input").performTextReplacement("语速")
            onNodeWithTag("settings_search_result_tts.rate").assertIsDisplayed()
            onNodeWithTag("settings_search_input").performTextReplacement("MITNC")
            onNodeWithTag("settings_search_result_about.license").performClick()
            onNodeWithTag("settings_about_license_collapsible").performScrollTo().performClick()
            onNodeWithTag("settings_about_license_text").performScrollTo().assertTextContains("MITNC-1.0", substring = true)
            onNodeWithText("iOS 视频伴读工作台（实验版）").performScrollTo().assertIsDisplayed()
            onNodeWithTag("settings_about_check_update").assertDoesNotExist()
            onNodeWithTag("settings_about_link_cnb").performScrollTo().assertIsDisplayed()
            onNodeWithTag("settings_about_notices").performScrollTo().performClick()
            onNodeWithTag("settings_text_preview").assertIsDisplayed()
            onNodeWithText("BiliScript · iOS · 第三方许可与声明", substring = true).assertIsDisplayed()
            onNodeWithTag("settings_text_close").performClick()
            onNodeWithTag("settings_text_preview").assertDoesNotExist()
        }
    }

    @Test fun aboutLinksAndCreditsRemainAccessibleWhenTheHostDoesNotOfferUpdates() {
        runDesktopComposeUiTest(width = 320, height = 640) {
            val details = AboutDetails(
                licenseName = "许可",
                licenseText = "测试许可内容",
                licenseUrl = "https://example.org/license",
                links = listOf(
                    AboutLink("项目主页", "仓库", "https://example.org", "source"),
                    AboutLink("反馈", "问题列表", "https://example.org/issues", "issues")
                ),
                attributions = listOf(AboutLink("依赖", "组件", "https://example.org/library")),
                disclaimers = emptyList()
            )
            val opened = mutableListOf<String>()
            setContent {
                SampleTheme(ReaderThemeMode.LIGHT, ReaderPalette.FLYME, 130) {
                    AboutSettings(
                        appName = "BiliScript",
                        tagline = "视频伴读",
                        versionName = "1.0.0",
                        info = details,
                        onCopyVersion = { true },
                        onOpenUrl = { opened.add(it) },
                        appIcon = {},
                        modifier = Modifier.biliVerticalScroll().padding(BiliScriptTheme.pageGutter)
                    )
                }
            }
            onNodeWithTag("settings_about_check_update").assertDoesNotExist()
            onNodeWithTag("settings_about_link_issues").performScrollTo().performClick()
            onNodeWithTag("settings_about_license_collapsible").performScrollTo().performClick()
            onNodeWithText("依赖").performScrollTo().performClick()
            onNodeWithTag("settings_about_license_text").performScrollTo().assertTextEquals("测试许可内容")
            onNodeWithText("查看 GitHub LICENSE 原文").performScrollTo().performClick()
            runOnIdle {
                assertEquals(
                    listOf("https://example.org/issues", "https://example.org/library", details.licenseUrl),
                    opened
                )
            }
        }
    }

    @Test fun translationPlatformAndDefaultModelChangeTogetherWithoutChangingExportOrLanguage() {
        runDesktopComposeUiTest(width = 360, height = 640) {
            val options = SettingsOptions(
                targetLanguages = listOf(Choice("zh", "中文"), Choice("en", "英文")),
                subtitleExportFormats = listOf(Choice("srt", "SRT"), Choice("vtt", "VTT")),
                indexTranslateProviderId = "bilibili-index-translate",
                indexTranslateLabel = "内置翻译",
                indexTranslateDefaultModel = "index"
            )
            val available = ProviderItem(
                id = "demo",
                name = "可用平台",
                baseUrl = "https://example.test/v1",
                presetId = "openai",
                translationAvailable = true,
                models = listOf("first", "second"),
                modelLabels = mapOf("first" to "首选模型", "second" to "备用模型")
            )
            val providers = listOf(available, available.copy(id = "other", name = "不可用平台", translationAvailable = false))
            var settings by mutableStateOf(MobileSettings(options = options))
            val selections = mutableListOf<Pair<String, String>>()
            setContent {
                SampleTheme(ReaderThemeMode.DARK, ReaderPalette.EDITORIAL) {
                    SubtitleSettingsPanel(
                        settings = settings,
                        aiProviders = providers,
                        onTranslationProviderChange = { provider, model ->
                            selections.add(provider to model)
                            settings = settings.copy(subtitleTranslateProviderId = provider, subtitleTranslateModel = model)
                        },
                        onModelChange = { settings = settings.copy(subtitleTranslateModel = it) },
                        onLanguageChange = { settings = settings.copy(readerBilingualTargetLang = it) },
                        onExportFormatChange = { settings = settings.copy(defaultSubtitleExportFormat = it) },
                        onIncludeDateChange = { settings = settings.copy(includeDateInFilename = it) },
                        onIncludeTimestampChange = { settings = settings.copy(includeTimestampInBody = it) },
                        modifier = Modifier.biliVerticalScroll().padding(BiliScriptTheme.pageGutter)
                    )
                }
            }
            onNodeWithTag("settings_translate_model_picker").assertDoesNotExist()
            onNodeWithTag("settings_translate_provider_picker").performClick()
            onNodeWithText("不可用平台").assertDoesNotExist()
            onNodeWithText("可用平台").performClick()
            onNodeWithTag("settings_translate_model_picker").assertTextContains("首选模型").performClick()
            onNodeWithText("备用模型").performClick()
            onNodeWithTag("settings_target_lang_picker").performClick()
            onNodeWithText("英文").performClick()
            onNodeWithText("VTT").performClick()
            runOnIdle { assertEquals("second", settings.subtitleTranslateModel) }
            captureSettings("translation-360-editorial-dark")
            onNodeWithTag("settings_translate_provider_picker").performClick()
            onNodeWithText("内置翻译").performClick()
            onNodeWithTag("settings_translate_model_picker").assertDoesNotExist()
            runOnIdle {
                assertEquals(listOf("demo" to "first", "bilibili-index-translate" to "index"), selections)
                assertEquals("vtt", settings.defaultSubtitleExportFormat)
                assertEquals("en", settings.readerBilingualTargetLang)
            }
        }
    }

    @Test fun settingsKeepsSelectionAcrossBreakpointAndSearchesOnlyAvailableSections() {
        runDesktopComposeUiTest(width = 840, height = 600) {
            var width by mutableStateOf(599.dp)
            var active by mutableStateOf<SettingsSection?>(null)
            var scale by mutableStateOf(130)
            var search by mutableStateOf<List<ResolvedSettingsSearchEntry>?>(null)
            var exits = 0
            val index = SettingsSearchIndex(
                version = 1,
                items = listOf(
                    SettingsSearchItem(
                        "appearance.fontSizeScale", "阅读字号", listOf("字大小"), listOf("外观与阅读"),
                        SettingsSearchPlatforms(android = SettingsSearchPlatformMeta(section = "appearance"))
                    ),
                    SettingsSearchItem(
                        "subtitle.translateModel", "翻译模型", listOf("翻译"), listOf("字幕与翻译"),
                        SettingsSearchPlatforms(android = SettingsSearchPlatformMeta(section = "subtitle"))
                    )
                )
            )
            setContent {
                SampleTheme(ReaderThemeMode.LIGHT, ReaderPalette.FLYME, scale) {
                    SettingsWorkspace(
                        statuses = SettingsSectionStatuses("", ""),
                        activeSection = active,
                        onSectionChange = { active = it },
                        onBack = { exits++ },
                        modifier = Modifier.width(width),
                        availableSections = listOf(SettingsSection.APPEARANCE),
                        sectionSubtitles = mapOf(SettingsSection.APPEARANCE to "阅读字号"),
                        searchEntries = search
                    ) {
                        ReadingScaleSettings(scale, { scale = it })
                    }
                }
            }
            onNodeWithTag("settings_master_pane").assertDoesNotExist()
            onNodeWithTag("settings_entry_ai").assertDoesNotExist()
            onNodeWithTag("settings_search_button").assertDoesNotExist()
            onNodeWithTag("settings_entry_appearance").assertTextContains("阅读字号").performClick()
            onNodeWithTag("settings_font_scale_value").assertTextEquals("130%")
            runOnIdle { width = 600.dp }
            onNodeWithTag("settings_master_pane").assertIsDisplayed()
            onNodeWithTag("settings_entry_appearance").assertIsSelected()
            onNodeWithTag("settings_entry_ai").assertDoesNotExist()
            onNodeWithTag("settings_font_scale_value").assertTextEquals("130%")
            captureSettings("settings-600-flyme-light", onNodeWithTag("settings_screen"))
            onNodeWithTag("settings_font_scale_reset").performClick()
            runOnIdle {
                width = 840.dp
                search = resolveSettingsSearchEntries(SettingsSearchPlatform.ANDROID, index = index)
            }
            onNodeWithTag("settings_search_button").performClick()
            onNodeWithTag("settings_search_input").performTextInput("翻译")
            onNodeWithTag("settings_search_empty").assertIsDisplayed()
            onNodeWithTag("settings_search_input").performTextReplacement("字大小")
            onNodeWithTag("settings_search_result_appearance.fontSizeScale").performClick()
            onNodeWithTag("settings_search_view").assertDoesNotExist()
            runOnIdle { width = 599.dp }
            onNodeWithTag("settings_master_pane").assertDoesNotExist()
            onNodeWithTag("settings_font_scale_value").assertTextEquals("100%")
            onNodeWithTag("settings_back_button").performClick()
            onNodeWithTag("settings_root_view").assertIsDisplayed()
            runOnIdle { assertEquals(0, exits) }
            onNodeWithTag("settings_back_button").performClick()
            runOnIdle { assertEquals(1, exits) }
        }
    }

    @Test fun advancedEditorKeepsCustomEndpointAndSavesOnlySelectedModels() {
        runDesktopComposeUiTest(width = 600, height = 820) {
            val options = SettingsOptions(aiProtocols = listOf(Choice("openai", "对话"), Choice("responses", "响应")))
            val preset = ProviderItem(
                id = "demo",
                name = "Demo",
                baseUrl = "https://example.org/v1",
                protocolBaseUrls = mapOf("openai" to "https://example.org/v1", "responses" to "https://example.test/v1")
            )
            val initial = ProviderForm(id = "first", name = "Demo", baseUrl = preset.baseUrl, presetId = preset.id)
            var draft by mutableStateOf(initial)
            var remote by mutableStateOf(emptyList<String>())
            var saved: ProviderForm? = null
            setContent {
                SampleTheme(ReaderThemeMode.LIGHT, ReaderPalette.EDITORIAL) {
                    ProviderEditor(
                        options = options,
                        family = ProviderFamily.AI,
                        presets = listOf(preset),
                        draft = draft,
                        initialDraft = initial,
                        status = ProviderEditorStatus(
                            loading = false,
                            loadError = null,
                            isEditing = true,
                            isDirty = draft != initial,
                            hasSavedKey = true,
                            isTencent = false,
                            baseUrlError = null,
                            baseUrlChangedWithSavedKey = initial.baseUrl != draft.baseUrl,
                            idError = null,
                            modelMissing = false,
                            testing = false,
                            testPassed = false,
                            testFailure = null,
                            canTest = draft.models.isNotEmpty(),
                            fetchingModels = false,
                            remoteModelsFailure = null,
                            saving = false,
                            saveError = null,
                            canSave = true
                        ),
                        remoteModels = remote,
                        providerHost = { it.removePrefix("https://") },
                        onDraftChange = { draft = it },
                        onSelectPresetForCreate = {},
                        onTestConnection = {},
                        onFetchRemoteModels = { remote = listOf("speech", "Translate-A") },
                        onSave = { saved = draft },
                        onBack = {},
                        onOpenKeyPage = {},
                        credentials = {}
                    )
                }
            }
            onNodeWithTag("provider_advanced").performClick()
            onNodeWithTag("provider_field_id").assertIsNotEnabled()
            onNodeWithTag("provider_ai_protocol_picker").performScrollTo().performClick()
            onNodeWithText("响应").performClick()
            onNodeWithTag("provider_field_base_url").assertTextContains("https://example.test/v1")
            onNodeWithTag("provider_field_base_url").performTextReplacement("https://example.com/v1")
            onNodeWithTag("provider_ai_protocol_picker").performClick()
            onNodeWithText("对话").performClick()
            onNodeWithTag("provider_field_base_url").assertTextContains("https://example.com/v1")
            onNodeWithTag("provider_test_button").assertIsNotEnabled()
            onNodeWithTag("provider_custom_model_input").performScrollTo().performTextInput("manual")
            onNodeWithTag("provider_custom_model_add").performClick()
            onNodeWithTag("provider_fetch_models_button").performScrollTo().performClick()
            onNodeWithTag("provider_remote_model_filter").performScrollTo().performTextInput("trans")
            onNodeWithText("speech").assertDoesNotExist()
            onNodeWithTag("provider_test_button").performScrollTo().assertIsEnabled()
            onNodeWithText("Translate-A").performScrollTo().assertIsDisplayed().performClick()
            runOnIdle { assertEquals(listOf("manual", "Translate-A"), draft.models) }
            onNodeWithContentDescription("移除 manual").performScrollTo().performClick()
            onNodeWithTag("provider_test_button").performScrollTo().assertIsEnabled()
            captureSettings("editor-600-editorial-light")
            onNodeWithTag("provider_save_button").performClick()
            runOnIdle {
                assertEquals("https://example.com/v1", saved?.baseUrl)
                assertEquals(listOf("Translate-A"), saved?.models)
            }
        }
    }

    @Test fun presetRowsKeepLogoSwitchMenuAndEditActionsSeparate() {
        runDesktopComposeUiTest(width = 360, height = 640) {
            val presets = listOf(
                ProviderItem("moonshot", "Kimi", "https://example.org", presetId = "moonshot"),
                ProviderItem("openai", "OpenAI", "https://example.test", presetId = "openai", hasSavedKey = true),
                ProviderItem("gemini", "Gemini", "https://example.com", presetId = "gemini", models = listOf("demo")),
                ProviderItem("deepseek", "DeepSeek", "https://demo.test", presetId = "deepseek")
            )
            var providers by mutableStateOf(presets)
            var edited = ""
            var deleted = ""
            setContent {
                SampleTheme(ReaderThemeMode.DARK, ReaderPalette.FLYME) {
                    ProviderListSection(
                        title = "已配置平台",
                        family = ProviderFamily.AI,
                        providers = providers,
                        presets = presets,
                        actions = ProviderActions(
                            providerHost = { it.removePrefix("https://") },
                            onToggleEnabled = { _, item, enabled ->
                                providers = providers.toMutableList().apply {
                                    this[indexOf(item)] = item.copy(enabled = enabled)
                                }
                            },
                            onOpenEditor = { target ->
                                check(target is ProviderEditorTarget.Existing && target.family == ProviderFamily.AI)
                                edited = target.providerId
                            },
                            onDeleteProvider = { _, item -> deleted = item.id }
                        ),
                        modifier = Modifier.padding(BiliScriptTheme.pageGutter)
                    )
                }
            }
            onNodeWithTag("provider_row_ai_moonshot").assertIsDisplayed()
            captureSettings("providers-360-flyme-dark")
            onNodeWithTag("provider_switch_ai_openai").performClick().assertIsOff()
            runOnIdle { assertEquals("", edited) }
            onNodeWithTag("provider_row_ai_gemini").performClick()
            onNodeWithContentDescription("Kimi 的更多操作").performClick()
            onNodeWithTag("provider_delete_ai_moonshot").performClick()
            runOnIdle { assertEquals("", deleted) }
            onNodeWithText("确认删除").performClick()
            runOnIdle {
                assertEquals("gemini", edited)
                assertEquals("moonshot", deleted)
            }
        }
    }

    @Test fun selectAndEditKeepTheirOwnAccountOnNarrowScreens() {
        runDesktopComposeUiTest(width = 320, height = 640) {
            val accounts = listOf(
                ModelAccount("reader-first", "https://example.test/v1"),
                ModelAccount("reader-translator", "https://example.org/v1")
            )
            var selected by mutableStateOf(0)
            var edited = -1
            var added = 0
            setContent {
                SampleTheme(ReaderThemeMode.DARK, ReaderPalette.EDITORIAL, 130) {
                    ModelAccounts(
                        items = accounts,
                        selected = selected,
                        onSelect = { selected = it },
                        onEdit = { edited = it },
                        onAdd = { added++ },
                        modifier = Modifier.padding(BiliScriptTheme.pageGutter)
                    )
                }
            }
            onNodeWithTag("model-title-1").assertTextEquals(accounts[1].name)
            onNodeWithTag("select-model-0").assertIsNotEnabled().assertTextContains("使用中")
            onNodeWithTag("select-model-1").performClick()
            onNodeWithTag("select-model-1").assertIsNotEnabled().assertTextContains("使用中")
            onNodeWithTag("select-model-0").assertIsEnabled()
            onNodeWithTag("edit-model-0").performClick()
            onNodeWithTag("model-add").performClick()
            runOnIdle {
                assertEquals(0, edited)
                assertEquals(1, selected)
                assertEquals(1, added)
            }
            captureSettings("accounts-320-editorial-dark")
        }
    }

    @Test fun chooseModelStopProbeAndConfirmDeletionFromOneDraft() {
        DesktopSession { yield() }.use { host ->
            val catalog = runBlocking { host.reader.readModelCatalog() }
            val records = SavedModels(listOf(ChatModel("https://example.test/v1", "reader", "original")), 0)
            val vault = EditorDevice(records)
            var saved: ChatModel? = null
            runDesktopComposeUiTest(width = 390, height = 844) {
                setContent {
                    SampleTheme(ReaderThemeMode.LIGHT) {
                        AppleProviderForm(
                            records, 0, catalog, vault, host.reader, false, {}, { saved = it }, { true },
                            probe = { _, list, _ -> if (list) listOf("reader", "translator") else awaitCancellation() }
                        )
                    }
                }
                onNodeWithText("留空保留原密钥", useUnmergedTree = true).assertIsDisplayed()
                onNodeWithTag("provider_field_base_url").performScrollTo().performTextReplacement("https://example.org/v1")
                onNodeWithText("留空保留原密钥", useUnmergedTree = true).assertDoesNotExist()
                onNodeWithTag("provider_save_button").assertIsNotEnabled()
                onNodeWithTag("model-key").performScrollTo().performTextInput("updated")
                onNodeWithTag("model-cost-guard").performScrollTo().performClick().assertIsOn()
                onNodeWithTag("provider_fetch_models_button").performScrollTo().performClick()
                onNodeWithText("translator").performScrollTo().performClick()
                onNodeWithContentDescription("移除 reader").performScrollTo().performClick()
                onNodeWithContentDescription("移除 translator").assertExists()
                onNodeWithTag("provider_test_button").performScrollTo().performClick()
                onNodeWithTag("model-key").assertIsNotEnabled()
                onNodeWithTag("provider_save_button").assertIsNotEnabled()
                onNodeWithTag("model-stop").assertIsDisplayed().performClick()
                onNodeWithTag("provider_save_button").assertIsEnabled().performClick()
                waitUntil(timeoutMillis = 10_000) { saved != null }
                onNodeWithTag("model-cost-guard").performScrollTo().assertIsOn()
                runOnIdle {
                    assertEquals("translator", saved?.name)
                    assertEquals("https://example.org/v1", saved?.baseUrl)
                    assertTrue(saved?.enableCostGuard == true)
                }
                captureSettings("model-390-flyme-light")
                onNodeWithTag("model-delete").performScrollTo().performClick()
                onNode(hasText("取消") and hasAnyAncestor(isDialog())).performClick()
                runOnIdle { assertEquals(0, vault.deletions) }
                onNodeWithTag("model-delete").performClick()
                onNodeWithTag("confirm-model-delete").performClick()
                runOnIdle { assertEquals(1, vault.deletions) }
            }
        }
    }

    @Test fun transcriptionFormDoesNotExposeChatProbesOrChargeGuard() {
        DesktopSession { yield() }.use { host ->
            val catalog = runBlocking { host.reader.readModelCatalog(ProviderFamily.ASR) }
            val records = SavedModels(emptyList(), -1)
            val vault = EditorDevice(records)
            var saved: ChatModel? = null
            runDesktopComposeUiTest(width = 780, height = 360) {
                setContent {
                    SampleTheme(ReaderThemeMode.DARK) {
                        AppleProviderForm(
                            records, -1, catalog, vault, host.reader, false, {}, { saved = it }, { true },
                            probe = { _, _, _ -> error("未确认上传") }, family = ProviderFamily.ASR
                        )
                    }
                }
                onNodeWithTag("provider_field_base_url").performScrollTo().performTextInput("https://example.test/v1")
                onNodeWithTag("provider_field_asr_model").performScrollTo().performTextReplacement("transcriber")
                onNodeWithTag("model-key").performScrollTo().performTextInput("speech")
                onNodeWithTag("model-cost-guard").assertDoesNotExist()
                onNodeWithTag("provider_ai_protocol_picker").assertDoesNotExist()
                onNodeWithTag("provider_fetch_models_button").assertDoesNotExist()
                onNodeWithTag("model-delete").assertDoesNotExist()
                onNodeWithTag("provider_test_button").performScrollTo().performClick()
                onNodeWithText("测试语音识别平台？").assertIsDisplayed()
                onNode(hasText("取消") and hasAnyAncestor(isDialog())).performClick()
                onNodeWithTag("provider_save_button").assertIsDisplayed().assertTextContains("保存平台").performClick()
                waitUntil(timeoutMillis = 10_000) { saved != null }
                runOnIdle {
                    assertEquals("transcriber", saved?.name)
                    assertEquals("openai-transcriptions", saved?.recognitionType)
                }
            }
        }
    }

    @Test fun changingThemeKeepsLargeReadingPreviewAndCanResetScale() {
        runDesktopComposeUiTest(width = 320, height = 640) {
            var mode by mutableStateOf(ReaderThemeMode.DARK)
            var palette by mutableStateOf(ReaderPalette.EDITORIAL)
            var scale by mutableStateOf(ReaderFontScale.range.last)
            setContent {
                SampleTheme(mode, palette, scale) {
                    AppearancePreferences(
                        settings = MobileSettings(readerTheme = mode, readerPalette = palette, readerFontSizeScale = scale),
                        onModeChange = { mode = it },
                        onPaletteChange = { palette = it },
                        onScaleChange = { scale = it },
                        modifier = Modifier.biliVerticalScroll().padding(BiliScriptTheme.pageGutter)
                    )
                }
            }
            onNodeWithText("系统").performClick()
            runOnIdle { assertEquals(ReaderThemeMode.SYSTEM, mode) }
            onNodeWithText("浅色").performClick()
            onNodeWithTag("settings_font_scale_value").assertTextEquals("130%")
            onNodeWithTag("settings_font_scale_preview").assertIsDisplayed()
            runOnIdle { assertEquals(ReaderThemeMode.LIGHT, mode) }
            captureSettings("appearance-320-editorial-light")
            onNodeWithTag("settings_font_scale_reset").performClick()
            onNodeWithTag("settings_font_scale_reset").assertDoesNotExist()
            onNodeWithText("跟随系统").assertIsDisplayed()
            onNodeWithTag("settings_font_scale_value").assertTextEquals("100%")
            runOnIdle { assertEquals(ReaderFontScale.DEFAULT, scale) }
        }
    }

    private fun ComposeUiTest.captureSettings(name: String, node: SemanticsNodeInteraction = onRoot()) {
        val file = File("build/reports/settings-screenshots/$name.png")
        file.parentFile.mkdirs()
        assertTrue(ImageIO.write(node.captureToImage().toAwtImage(), "png", file))
    }
}
