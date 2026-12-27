package com.biliscript.reader

import androidx.compose.foundation.layout.width
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toAwtImage
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.*
import androidx.compose.ui.test.v2.runDesktopComposeUiTest
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.home.CompanionTabContent
import com.biliscript.mobile.home.HomeTags
import com.biliscript.mobile.home.LibraryActions
import com.biliscript.mobile.home.OpeningSource
import com.biliscript.mobile.home.ShelfGroup
import com.biliscript.mobile.home.ShelfItem
import com.biliscript.mobile.sample.SampleTheme
import com.biliscript.mobile.theme.BiliTouchIconButton
import com.biliscript.mobile.theme.ReaderIcons
import com.biliscript.mobile.theme.ReaderPalette
import com.biliscript.mobile.theme.ReaderThemeMode
import java.io.File
import javax.imageio.ImageIO
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

private val sample = ShelfItem(
    clipKey = "first",
    input = "BV1aA1111111",
    title = "城市里的春天",
    author = "自然笔记",
    excerpt = "鸟类迁徙",
    hasChat = true
)
private val other = ShelfItem("second", "ep123456", "双语字幕", "文摘", hasOverview = true)
private val libraryTags = HomeTags(input = "video-link", open = "chat", error = "video-error", search = "shelf-search")

@OptIn(ExperimentalTestApi::class)
class HomeRenderingTest {
    @Test fun switchingBetweenShelfAndListKeepsInputAndHostManagedRemoval() {
        runDesktopComposeUiTest(width = 840, height = 760) {
            var width by mutableStateOf(599.dp)
            var input by mutableStateOf("")
            var pasted = 0
            var submitted = ""
            var open = ""
            var removed = ""
            var bookshelf by mutableStateOf(true)
            setContent {
                SampleTheme(ReaderThemeMode.DARK, ReaderPalette.EDITORIAL, 130) {
                    CompanionTabContent(
                        videoInput = input,
                        onVideoInputChange = { input = it },
                        openingSource = null,
                        errorMessage = null,
                        onSubmitInput = { submitted = it },
                        onPasteClipboard = {
                            pasted++
                            input = sample.input
                        },
                        history = listOf(sample, other),
                        historyKeyword = "",
                        onHistoryKeywordChange = {},
                        onOpenHistoryItem = { item, _ -> open = item.clipKey },
                        onDeleteHistory = { removed = it },
                        isBookshelfView = bookshelf,
                        onToggleBookshelfView = { bookshelf = it },
                        modifier = Modifier.width(width)
                    )
                }
            }
            onNodeWithTag("home_compact_layout").assertIsDisplayed()
            runOnIdle { assertEquals(0, pasted) }
            onNodeWithTag("home_paste_button").performClick()
            onNodeWithTag("home_open_button").performClick()
            onNodeWithTag("home_history_item_first").performClick()
            runOnIdle {
                assertEquals(1, pasted)
                assertEquals(sample.input, submitted)
                assertEquals(sample.clipKey, open)
                width = 600.dp
            }
            onNodeWithTag("home_wide_layout").assertIsDisplayed()
            onNodeWithTag("home_video_input").assertTextContains(sample.input)
            onNodeWithTag("home_view_mode_toggle").performSemanticsAction(SemanticsActions.OnClick)
            onNodeWithTag("home_history_grouped_list").assertIsDisplayed()
            captureHome("home-600-editorial-dark")
            onNodeWithTag("home_history_item_first").performTouchInput { longClick() }
            onNodeWithText("会保留高亮和对话", substring = true).assertIsDisplayed()
            onNodeWithTag("home_history_delete_cancel").performClick()
            runOnIdle { assertEquals("", removed) }
            onNodeWithTag("home_history_item_second").performTouchInput { longClick() }
            onNodeWithTag("home_history_delete_confirm").performClick()
            runOnIdle {
                assertEquals(other.clipKey, removed)
                width = 840.dp
            }
            onNodeWithTag("home_history_grouped_list").assertIsDisplayed()
            onNodeWithTag("home_video_input").assertTextContains(sample.input)
        }
    }

    @Test fun groupedShelfLoadsOnlyVisibleCoversAndReleasesThemOnScroll() {
        val records = List(80) { index ->
            sample.copy(clipKey = "clip-$index", coverUrl = "https://i0.hdslb.com/bfs/archive/$index.jpg")
        }
        val loading = mutableSetOf<String>()
        runDesktopComposeUiTest(width = 390, height = 844) {
            setContent {
                SampleTheme(ReaderThemeMode.LIGHT) {
                    CompanionTabContent(
                        videoInput = "", onVideoInputChange = {}, openingSource = null, errorMessage = null,
                        onSubmitInput = {}, onPasteClipboard = null, history = records, historyKeyword = "",
                        onHistoryKeywordChange = {}, onOpenHistoryItem = { _, _ -> },
                        isBookshelfView = false, onToggleBookshelfView = {},
                        coverBitmap = { url ->
                            DisposableEffect(url) {
                                loading.add(url)
                                onDispose { loading.remove(url) }
                            }
                            null
                        }
                    )
                }
            }
            val first = records.first().coverUrl
            onNodeWithTag("home_history_item_clip-0").assertIsDisplayed()
            runOnIdle {
                assertTrue(first in loading)
                assertTrue("首屏请求了 ${loading.size} 张封面", records[40].coverUrl !in loading)
                assertTrue(records.last().coverUrl !in loading)
            }
            onNodeWithTag("home_history_list").performSemanticsAction(SemanticsActions.ScrollBy) {
                assertTrue(it(0f, 1_600f))
            }
            onNodeWithTag("home_history_item_clip-0").assertIsNotDisplayed()
            runOnIdle {
                assertTrue(first !in loading)
                assertTrue(loading.isNotEmpty())
                assertTrue(records.last().coverUrl !in loading)
            }
        }
    }

    @Test fun librarySearchIncludesPreviewAndSeparatesRecentRemovalFromFullDeletion() {
        runDesktopComposeUiTest(width = 390, height = 844) {
            var first by mutableStateOf(sample)
            var group by mutableStateOf(ShelfGroup.RECENT)
            var query by mutableStateOf("")
            var opened: Pair<String, ShelfGroup>? = null
            var deleted = ""
            var busy by mutableStateOf<OpeningSource?>(null)
            val actions = LibraryActions(
                onToggleFavorite = { first = first.copy(favorite = !first.favorite) },
                onRemoveRecent = { first = first.copy(recent = false) },
                onDelete = { deleted = it }
            )
            setContent {
                SampleTheme(ReaderThemeMode.LIGHT) {
                    CompanionTabContent(
                        videoInput = sample.input,
                        onVideoInputChange = {},
                        openingSource = busy,
                        errorMessage = null,
                        onSubmitInput = {},
                        onPasteClipboard = {},
                        history = listOf(first, other),
                        historyKeyword = query,
                        onHistoryKeywordChange = { query = it },
                        onOpenHistoryItem = { item, selected -> opened = item.clipKey to selected },
                        isBookshelfView = true,
                        onToggleBookshelfView = {},
                        libraryActions = actions,
                        onOpenSample = {},
                        tags = libraryTags,
                        group = group,
                        onGroupChange = { group = it },
                        availableGroups = ShelfGroup.entries
                    )
                }
            }
            captureHome("shelf-390-flyme-light")
            onNodeWithTag("home_history_search_toggle").performClick()
            onNodeWithTag("shelf-search").performTextInput("迁徙")
            onNodeWithTag("home_history_item_second").assertDoesNotExist()
            onNodeWithTag("home_history_item_first").assertIsDisplayed()
            onNodeWithContentDescription("退出搜索").performClick()
            onNodeWithTag("shelf_more_first").performClick()
            onNodeWithTag("shelf_favorite_first").performClick()
            onNodeWithTag("shelf_more_first").performClick()
            onNodeWithText("从最近移除").performClick()
            onNodeWithTag("home_history_item_first").assertDoesNotExist()
            onNodeWithTag("shelf_group_favorites").performClick()
            onNodeWithTag("home_history_item_first").performClick()
            runOnIdle {
                assertEquals(sample.clipKey to ShelfGroup.FAVORITES, opened)
                assertEquals("", deleted)
                busy = OpeningSource.INPUT
            }
            onNodeWithTag("shelf_more_first").assertIsNotEnabled()
            onNodeWithTag("video-link").assertIsNotEnabled()
            runOnIdle { busy = null }
            onNodeWithTag("shelf_more_first").performClick()
            onNodeWithText("从最近移除").assertDoesNotExist()
            onNodeWithText("删除").performClick()
            onNodeWithText("转写字幕和对话将一起删除", substring = true).assertIsDisplayed()
            runOnIdle { assertEquals("", deleted) }
            onNodeWithTag("shelf_delete_confirm").performClick()
            runOnIdle { assertEquals(sample.clipKey, deleted) }
        }
    }

    @Test fun readOnlyShareDoesNotExposeLibraryAndCanStopTranscription() {
        runDesktopComposeUiTest(width = 320, height = 640) {
            var progress by mutableStateOf<String?>(null)
            var opening by mutableStateOf<OpeningSource?>(null)
            var error by mutableStateOf<String?>("请提供有效的 B 站链接。")
            var read = ""
            var forwarded = ""
            var completed = 0
            setContent {
                SampleTheme(ReaderThemeMode.LIGHT, ReaderPalette.EDITORIAL, 130) {
                    CompanionTabContent(
                        videoInput = sample.input,
                        onVideoInputChange = {},
                        openingSource = opening,
                        errorMessage = error,
                        onSubmitInput = { read = it },
                        onPasteClipboard = null,
                        history = null,
                        historyKeyword = "",
                        onHistoryKeywordChange = {},
                        onOpenHistoryItem = { _, _ -> },
                        isBookshelfView = true,
                        onToggleBookshelfView = {},
                        readOnly = true,
                        tags = libraryTags,
                        onForward = { forwarded = it },
                        onCancel = {
                            opening = null
                            progress = null
                        },
                        progress = progress,
                        onTranscribe = {
                            error = null
                            opening = OpeningSource.INPUT
                            progress = "正在识别第 2 段"
                        },
                        headerActions = {
                            BiliTouchIconButton({}, "外观与阅读", Modifier.testTag("appearance-settings")) {
                                Icon(ReaderIcons.palette, contentDescription = null)
                            }
                            TextButton(onClick = {}, modifier = Modifier.testTag("model-settings")) { Text("模型") }
                            TextButton(onClick = { completed++ }) { Text("完成") }
                        }
                    )
                }
            }
            onNodeWithTag("home_history_empty").assertDoesNotExist()
            onNodeWithTag("home_history_search_toggle").assertDoesNotExist()
            onNodeWithTag("home_paste_button").assertDoesNotExist()
            onNodeWithContentDescription("清空输入").assertDoesNotExist()
            onNodeWithTag("video-link").assertTextContains(sample.input)
            onNodeWithTag("video-error").assertTextContains("有效的 B 站", substring = true)
            onNodeWithTag("appearance-settings").assertIsDisplayed()
            onNodeWithTag("model-settings").assertIsDisplayed()
            onNodeWithTag("chat").performClick()
            onNodeWithTag("forward").performClick()
            onNodeWithTag("transcribe").performClick()
            onNodeWithText("正在识别第 2 段").assertIsDisplayed()
            captureHome("share-320-editorial-light")
            onNodeWithTag("home_cancel").assertTextContains("停止转写").performClick()
            onNodeWithTag("transcribe").assertIsDisplayed()
            onNodeWithText("完成").performClick()
            runOnIdle {
                assertEquals(sample.input, read)
                assertEquals(sample.input, forwarded)
                assertEquals(1, completed)
            }
        }
    }

    private fun ComposeUiTest.captureHome(name: String) {
        val file = File("build/reports/home-screenshots/$name.png")
        file.parentFile.mkdirs()
        assertTrue(ImageIO.write(onNodeWithTag("home_screen").captureToImage().toAwtImage(), "png", file))
    }
}
