package com.biliscript.reader

import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toAwtImage
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.*
import androidx.compose.ui.test.v2.runDesktopComposeUiTest
import com.biliscript.mobile.reader.SubtitleExportDialog
import com.biliscript.mobile.reader.SubtitleLanguageSwitch
import com.biliscript.mobile.reader.SubtitleMenuTags
import com.biliscript.mobile.reader.SubtitleOptionsMenu
import com.biliscript.mobile.reader.SubtitlePicker
import com.biliscript.mobile.sample.BilingualReader
import com.biliscript.mobile.sample.SampleTheme
import com.biliscript.mobile.settings.SettingsOption
import com.biliscript.mobile.theme.BiliSegmentOption
import com.biliscript.mobile.theme.ReaderPalette
import com.biliscript.mobile.theme.ReaderThemeMode
import java.io.File
import javax.imageio.ImageIO
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

private val formats = listOf("srt", "vtt", "txt").map { BiliSegmentOption(it, it.uppercase(), "export-$it") }

@Composable
private fun ShareOptions(onShare: (String) -> Unit, onModels: () -> Unit) {
    var exporting by remember { mutableStateOf(false) }
    SubtitleOptionsMenu(
        enabled = true,
        onExport = { exporting = true },
        onCopy = null,
        onShare = null,
        target = null,
        tags = SubtitleMenuTags("reader-actions", "export", "share")
    ) { dismiss ->
        DropdownMenuItem(text = { Text("模型设置") }, modifier = Modifier.testTag("reader-models"), onClick = {
            dismiss()
            onModels()
        })
    }
    if (exporting) {
        var format by remember { mutableStateOf("srt") }
        SubtitleExportDialog(
            formats = formats,
            selected = format,
            onSelect = { format = it },
            onShare = {
                onShare(format)
                exporting = false
            },
            onDismiss = { exporting = false }
        )
    }
}

@OptIn(ExperimentalTestApi::class)
class SubtitleOptionsRenderingTest {
    @Test fun switchingLanguageWithSearchKeepsTheQueryAndSharingRequiresConfirmation() {
        runDesktopComposeUiTest(width = 390, height = 844) {
            var translated by mutableStateOf(false)
            var available by mutableStateOf(false)
            val tracks = mapOf(
                false to listOf(Cue(0.0, 2.0, "什么是人工智能？")),
                true to listOf(Cue(0.0, 2.0, "What is AI?"))
            )
            var exported = ""
            var opened = false
            setContent {
                SampleTheme(ReaderThemeMode.DARK) {
                    BilingualReader(
                        clipKey = "test",
                        title = "人工智能入门",
                        language = "zh",
                        cues = tracks.getValue(translated),
                        canSwitch = false,
                        onSwitch = {},
                        translated = translated,
                        actions = {
                            SubtitleLanguageSwitch(available, translated, enabled = true) {
                                available = true
                                translated = !translated
                            }
                            ShareOptions(onShare = { exported = it }, onModels = { opened = true })
                        },
                        companionContent = {}
                    )
                }
            }
            onNodeWithTag("subtitle_translation_toggle").performClick()
            onNodeWithTag("translated").assertIsSelected()
            onNodeWithTag("reader_subtitle_search").performTextInput("AI")
            onNodeWithTag("subtitle_search_match_count").assertTextEquals("1/1")
            onNodeWithTag("original").performClick()
            onNodeWithTag("subtitle_search_no_match").assertExists()
            onNodeWithTag("translated").performClick()
            onNodeWithTag("subtitle_search_match_count").assertTextEquals("1/1")
            onNodeWithTag("reader-actions").performClick()
            onNodeWithTag("subtitle_target_lang_picker").assertDoesNotExist()
            onNodeWithTag("reader-models").performClick()
            runOnIdle { assertTrue(opened) }
            onNodeWithTag("reader-actions").performClick()
            onNodeWithTag("export").performClick()
            onNodeWithTag("export-srt").assertIsSelected()
            onNodeWithTag("export-vtt").assertIsDisplayed()
            onNodeWithTag("export-txt").performClick().assertIsSelected()
            onNodeWithTag("subtitle_export_downloads_button").assertDoesNotExist()
            onNodeWithTag("subtitle_export_save_as_button").assertDoesNotExist()
            runOnIdle { assertEquals("", exported) }
            captureExport("share-390-flyme-dark")
            onNodeWithTag("subtitle_export_share_button").performClick()
            onNodeWithTag("subtitle_export_dialog").assertDoesNotExist()
            onNodeWithTag("subtitle_search_match_count").assertTextEquals("1/1")
            runOnIdle { assertEquals("txt", exported) }
        }
    }

    @Test fun menuKeepsTrackAndTranslationTargetsSeparateAndRespectsTaskLocks() {
        runDesktopComposeUiTest(width = 320, height = 640) {
            var track by mutableStateOf("zh")
            var target by mutableStateOf("ja")
            var locked by mutableStateOf(false)
            var shared = ""
            val options = listOf(SettingsOption("zh", "中文"), SettingsOption("en", "英语", "自动生成 / 语音转写"))
            val targets = listOf(SettingsOption("ja", "日语"), SettingsOption("en", "英语"))
            setContent {
                SampleTheme(ReaderThemeMode.LIGHT, ReaderPalette.EDITORIAL, 130) {
                    SubtitleOptionsMenu(
                        enabled = !locked,
                        onExport = null,
                        onCopy = { shared = "copy" },
                        onShare = { shared = "share" },
                        target = SubtitlePicker(targets, target, true) { target = it },
                        tracks = SubtitlePicker(options, track, true) { track = it }
                    )
                }
            }
            onNodeWithTag("subtitle_options_menu_button").performClick()
            onNodeWithTag("subtitle_track_picker").performClick()
            onNodeWithTag("track-zh").assertIsSelected()
            onNodeWithText("自动生成 / 语音转写").assertIsDisplayed()
            onNodeWithTag("track-en").performClick()
            onNodeWithTag("subtitle_options_menu_button").performClick()
            onNodeWithTag("subtitle_track_picker").assertTextContains("字幕轨 · 英语")
            onNodeWithTag("subtitle_target_lang_picker").assertTextContains("译至 日语").performClick()
            onNodeWithTag("translate-ja").assertIsSelected()
            onNodeWithTag("translate-en").performClick()
            onNodeWithTag("subtitle_options_menu_button").performClick()
            onNodeWithTag("subtitle_target_lang_picker").assertTextContains("译至 英语")
            onNodeWithTag("subtitle_copy_summary").performClick()
            runOnIdle { assertEquals("copy", shared) }
            onNodeWithTag("subtitle_options_menu_button").performClick()
            onNodeWithTag("subtitle_share_summary").performClick()
            runOnIdle {
                assertEquals("share", shared)
                locked = true
            }
            onNodeWithTag("subtitle_options_menu_button").assertIsNotEnabled()
        }
    }

    @Test fun fileCreationAndFailuresGateTheThreeExportDestinations() {
        runDesktopComposeUiTest(width = 320, height = 640) {
            var selected by mutableStateOf("srt")
            var name by mutableStateOf<String?>("示例.zh.srt")
            var error by mutableStateOf<String?>(null)
            var busy by mutableStateOf(false)
            var saved = ""
            setContent {
                SampleTheme(ReaderThemeMode.LIGHT, ReaderPalette.EDITORIAL, 130) {
                    SubtitleExportDialog(
                        formats = formats,
                        selected = selected,
                        onSelect = {
                            selected = it
                            name = null
                        },
                        fileName = name,
                        ready = name != null,
                        busy = busy,
                        error = error,
                        onShare = { saved = "share" },
                        onDownload = { error = "无法写入下载目录" },
                        onSaveAs = {
                            saved = name.orEmpty()
                            busy = true
                        },
                        onDismiss = {}
                    )
                }
            }
            onNodeWithTag("subtitle_export_filename").assertTextEquals("示例.zh.srt")
            onNodeWithTag("export-vtt").performClick()
            onNodeWithTag("subtitle_export_filename").assertDoesNotExist()
            onNodeWithTag("subtitle_export_share_button").assertIsNotEnabled()
            onNodeWithTag("subtitle_export_downloads_button").assertIsNotEnabled()
            onNodeWithTag("subtitle_export_save_as_button").assertIsNotEnabled()
            runOnIdle { name = "示例.zh.vtt" }
            onNodeWithTag("subtitle_export_downloads_button").performClick()
            onNodeWithText("无法写入下载目录").assertIsDisplayed()
            captureExport("save-320-editorial-light")
            onNodeWithTag("subtitle_export_save_as_button").performClick()
            onNodeWithTag("export-txt").assertIsNotEnabled()
            onNodeWithTag("subtitle_export_share_button").assertIsNotEnabled()
            onNodeWithTag("subtitle_export_downloads_button").assertIsNotEnabled()
            runOnIdle { assertEquals("示例.zh.vtt", saved) }
        }
    }

    private fun ComposeUiTest.captureExport(name: String) {
        val file = File("build/reports/reader-screenshots/$name.png")
        file.parentFile.mkdirs()
        val bitmap = onNodeWithTag("subtitle_export_dialog").captureToImage().toAwtImage()
        assertTrue(ImageIO.write(bitmap, "png", file))
    }
}
