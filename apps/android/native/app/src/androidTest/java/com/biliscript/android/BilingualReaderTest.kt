package com.biliscript.android

import android.os.Bundle
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.test.DeviceConfigurationOverride
import androidx.compose.ui.test.ForcedSize
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToIndex
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.biliscript.android.export.SubtitleExporter
import com.biliscript.android.model.ReaderPalette
import com.biliscript.android.model.ReaderThemeMode
import com.biliscript.android.ui.chat.ChatPanel
import com.biliscript.android.ui.chat.ChatPanelInput
import com.biliscript.android.ui.reader.READER_TAB_SUBTITLES
import com.biliscript.android.ui.reader.ReaderWorkspaceContent
import com.biliscript.android.ui.reader.SubtitlePanel
import com.biliscript.android.ui.theme.BiliScriptTheme
import java.io.File
import java.net.Proxy
import java.util.UUID
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class BilingualReaderTest {
    @get:Rule val compose = createComposeRule()
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val context = instrumentation.targetContext

    private fun fixture(name: String) =
        instrumentation.context.assets.open(name).bufferedReader().use { JSONObject(it.readText()) }

    private val meta = fixture("meta.json")
    private val video = meta.getString("sampleBvid")
    private val bundle = fixture("bundles.json").getJSONObject(video)
    private val bodies = fixture("bodies.json")
    private val view = """{"code":0,"data":{"bvid":"$video","aid":${meta.getLong("sampleAid")},
        "title":"AI 与幻觉的讨论","owner":{"name":"BiliScript"},"pages":[{
        "cid":${meta.getLong("sampleCid")},"page":1,"part":"双语样本","duration":${meta.getInt("sampleDuration")}}]}}"""

    private val client = OkHttpClient.Builder().proxy(Proxy.NO_PROXY).addInterceptor {
        val request = it.request()
        val path = request.url.encodedPath
        val response = when {
            path == "/x/frontend/finger/spi" -> """{"code":0,"data":{"b_3":"fixture3","b_4":"fixture4"}}"""
            path == "/x/web-interface/view" -> view
            path == "/x/tag/archive/tags" -> """{"code":0,"data":[]}"""
            path.startsWith("/x/player/") -> bundle.toString()
            "/walkthrough-fixture/" in path ->
                bodies.getJSONObject(path.substringAfterLast('/').removeSuffix(".json")).toString()
            else -> """{"code":-404}"""
        }
        request.reply(200, response.toByteArray())
    }.build()

    private fun capture(name: String) {
        if (InstrumentationRegistry.getArguments().getString("readerScreenshots") != "1") return
        val bitmap = compose.onNodeWithTag("reader_screen").captureToImage().asAndroidBitmap()
        File(context.cacheDir, "$name.png").outputStream().use {
            check(bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it))
        }
        instrumentation.sendStatus(2, Bundle().apply { putString("readerScreenshot", name) })
    }

    @Test fun sharedSampleKeepsSearchAcrossThemeAndWindowChanges() {
        val database = "reader-${UUID.randomUUID()}.db"
        val reader = ReaderHost(context, NativeStorage(context, database), NativeHttp(client))
        try {
            val chinese = runBlocking { checkNotNull(reader.open(video).snapshotModel) }
            assertEquals(69, chinese.clip.subtitleBody.size)
            val track = chinese.clip.subtitleTracks.single { it.language == "ai-en" }
            runBlocking { reader.loadSubtitles(chinese.clip.clipKey, track.id) }
            val english = checkNotNull(reader.state.value?.snapshotModel)
            assertEquals(51, english.clip.subtitleBody.size)
            assertTrue(english.clip.subtitleBody[1].content.contains("EN-5"))

            val exporter = SubtitleExporter(reader, includeDateInFilename = true, includeTimestampInBody = true)
            var snapshot by mutableStateOf(chinese)
            var size by mutableStateOf(DpSize(390.dp, 844.dp))
            var mode by mutableStateOf(ReaderThemeMode.LIGHT)
            var palette by mutableStateOf(ReaderPalette.FLYME)
            var scale by mutableStateOf(100)
            var search by mutableStateOf("")
            var tab by mutableStateOf(READER_TAB_SUBTITLES)
            compose.setContent {
                DeviceConfigurationOverride(DeviceConfigurationOverride.ForcedSize(size)) {
                    BiliScriptTheme(mode, palette, scale) {
                        ReaderWorkspaceContent(
                            snapshot = snapshot, loadingVideo = false, loadError = null, playerError = null,
                            activeTab = tab, onSelectTab = { tab = it }, onRetryLoad = {}, onExitVideo = {},
                            onOpenMultiPagePicker = {}, onJumpToBilibili = {}, onOpenConversationHistory = {},
                            applySystemInsets = false,
                            subtitlesContent = {
                                SubtitlePanel(
                                    exporter = exporter, clip = snapshot.clip, cues = snapshot.clip.subtitleBody,
                                    secondaryCues = emptyList(), subtitleLoading = false, activeSubtitleTask = null,
                                    subtitleProgress = "", searchQuery = search, onSearchQueryChange = { search = it },
                                    onSelectTrack = {}, onCancelTask = {}, onJumpToBilibili = {},
                                    onOpenAuthLogin = {}, onRequestFullSheet = {}
                                )
                            },
                            chatContent = { ChatPanel(input = ChatPanelInput(messages = emptyList())) }
                        )
                    }
                }
            }
            compose.onNodeWithTag("subtitle_cue_body_0").assertIsDisplayed()
            capture("flyme-light")
            compose.runOnIdle { mode = ReaderThemeMode.DARK }
            capture("flyme-dark")
            compose.runOnIdle { palette = ReaderPalette.EDITORIAL }
            capture("editorial-dark")
            compose.runOnIdle { mode = ReaderThemeMode.LIGHT }
            capture("editorial-light")
            compose.runOnIdle {
                size = DpSize(320.dp, 640.dp)
                scale = 130
            }
            compose.onNodeWithTag("reader_subtitle_search").assertIsDisplayed()
            capture("narrow-large")
            compose.runOnIdle { size = DpSize(599.dp, 419.dp) }
            compose.onNodeWithTag("reader_compact_content").assertIsDisplayed()
            compose.onNodeWithTag("reader_subtitle_search").performTextInput("AI")
            compose.onNodeWithTag("subtitle_search_match_count").assertTextEquals("1/20")
            compose.onNodeWithTag("subtitle_search_next").performClick()
            compose.runOnIdle {
                size = DpSize(600.dp, 844.dp)
                scale = 100
            }
            compose.onNodeWithTag("reader_pane_divider").assertIsDisplayed()
            compose.onNodeWithTag("subtitle_search_match_count").assertTextEquals("2/20")
            capture("split-search")
            compose.runOnIdle {
                size = DpSize(840.dp, 720.dp)
                snapshot = english
                search = ""
                scale = 70
            }
            compose.onNodeWithTag("reader_wide_right_pane").assertIsDisplayed()
            compose.onNodeWithTag("reader_subtitles_list").performScrollToIndex(0)
            compose.onNodeWithTag("subtitle_cue_timestamp_1").assertTextEquals("0:09")
            capture("tablet-english")
        } finally {
            runBlocking { reader.close() }
            context.deleteDatabase(database)
        }
    }
}
