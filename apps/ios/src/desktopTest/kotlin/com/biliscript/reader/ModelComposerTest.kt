package com.biliscript.reader

import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toAwtImage
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.*
import androidx.compose.ui.test.v2.runDesktopComposeUiTest
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.width
import com.biliscript.mobile.chat.ChatComposerDraft
import com.biliscript.mobile.chat.ChatCompactionActions
import com.biliscript.mobile.chat.ChatModelChoice
import com.biliscript.mobile.chat.ChatModelMenu
import com.biliscript.mobile.chat.ChatModelPicker
import com.biliscript.mobile.chat.ChatQuoteAttachment
import com.biliscript.mobile.chat.MobileChat
import com.biliscript.mobile.chat.ThinkingEntry
import com.biliscript.mobile.chat.ThinkingView
import com.biliscript.mobile.chat.VideoChatContext
import com.biliscript.mobile.sample.SampleTheme
import com.biliscript.mobile.settings.ProviderItem
import com.biliscript.mobile.theme.ReaderPalette
import com.biliscript.mobile.theme.ReaderThemeMode
import java.io.File
import javax.imageio.ImageIO
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

private val chatCases = Json.parseToJsonElement(File("../../tests/fixtures/cross-platform/chat.json").readText()).jsonObject

private fun modelChoice(name: String): ChatModelChoice {
    val item = chatCases.getValue(name).jsonObject
    return ChatModelChoice(
        ProviderItem(item.string("id"), item.string("name"), "https://sample.test/v1"),
        item.string("model")
    )
}

private class ModelPage {
    val first = modelChoice("defaultProvider")
    val other = modelChoice("otherProvider")
    val effort = chatCases.getValue("preference").jsonObject
    var active by mutableStateOf(first)
    var draft by mutableStateOf("")
    var quote by mutableStateOf<ChatQuoteAttachment?>(null)
    var level by mutableStateOf<String?>(null)
    var busy by mutableStateOf(false)
    var compacting by mutableStateOf(false)
    var canCompact = true
    var compactedWith: ChatModelChoice? = null
    var manage = false

    @Composable
    fun Show(video: Boolean) {
        val clip = if (video) VideoChatContext(
            5.0, "中文", "示例", { error("未请求提问") }, { error("跳转") },
            onQuoteContext = { quote = ChatQuoteAttachment("示例字幕", startSec = 5.0) }
        ) else null
        val thinking = ThinkingView(
            label = if (level != null) effort.string("label") else "默认",
            entries = listOf(
                ThinkingEntry("inherit", "继承", false, false),
                ThinkingEntry("default", "默认", level == null, true),
                ThinkingEntry(effort.string("level"), effort.string("label"), level != null, true)
            ),
            hint = null
        )
        val picker = ChatModelPicker(listOf(first, other), active, thinking, level != null)
        MobileChat(
            turns = emptyList(), busy = busy, draft = ChatComposerDraft(draft, quote), error = null, conversationKey = "model",
            onDraft = {
                draft = it.text
                quote = it.quote
            },
            onSubmit = { error("不应发送草稿") }, onEdit = { _, _ -> error("尚无消息") },
            onStop = { busy = false }, onRetry = { error("尚无消息") },
            modifier = Modifier.testTag("model_page"), video = clip,
            composerAction = {
                ChatModelMenu(
                    picker, busy, onModelSelect = { active = it },
                    onThinkingLevelChange = { level = it }, onManageModels = { manage = true }
                )
            },
            compaction = ChatCompactionActions(
                compacting, available = { canCompact }, onCompact = { compactedWith = active; compacting = true }
            )
        )
    }
}

@OptIn(ExperimentalTestApi::class)
class ModelComposerTest {
    @Test fun switchingProvidersPreservesDraftAndResolvesThinkingWithoutWritingInherit() {
        runDesktopComposeUiTest(width = 600, height = 760) {
            val page = ModelPage()
            setContent {
                SampleTheme(ReaderThemeMode.DARK, ReaderPalette.EDITORIAL) { page.Show(video = false) }
            }
            onNodeWithTag("question").performTextInput("保留问题")
            val selector = onNodeWithTag("chat_model_selector")
            selector.assertTextContains(page.first.model).performClick()
            onNodeWithText(page.first.providerName).assertIsDisplayed()
            onNodeWithText(page.other.providerName).assertIsDisplayed()
            onNodeWithTag("chat_model_option_${page.first.model}").assertIsSelected()
            onNodeWithTag("chat_thinking_option_inherit").assertDoesNotExist()
            onNodeWithTag("chat_thinking_option_default").assertIsSelected()
            onNodeWithTag("chat_thinking_option_high").performClick()
            selector.assertTextContains(page.effort.string("label")).performClick()
            onNodeWithTag("chat_thinking_option_high").assertIsSelected()
            onNodeWithTag("chat_model_option_${page.other.model}").performClick()
            selector.assertTextContains(page.other.model).performClick()
            onNodeWithTag("chat_manage_models").performClick()
            onNodeWithTag("question").assertTextContains("保留问题")
            runOnIdle {
                assertEquals(page.other, page.active)
                assertEquals(page.effort.string("level"), page.level)
                assertTrue(page.manage)
                page.busy = true
            }
            selector.assertIsNotEnabled()
            onNodeWithTag("chat_tools_button").assertIsNotEnabled()
        }
    }

    @Test fun compactingOnlyRunsForEligibleHistoryAndKeepsTheDraftAndModelReadable() {
        runDesktopComposeUiTest(width = 320, height = 640) {
            val page = ModelPage().apply { level = effort.string("level") }
            setContent {
                SampleTheme(ReaderThemeMode.LIGHT, ReaderPalette.EDITORIAL, 130) { page.Show(video = true) }
            }
            onNodeWithTag("question").performTextInput("继续提问")
            val capture = File("build/reports/chat-screenshots/model-320-editorial-light.png")
            capture.parentFile.mkdirs()
            val bitmap = onNodeWithTag("model_page").captureToImage().toAwtImage()
            ImageIO.write(bitmap, "png", capture)
            onNodeWithTag("context").assertIsDisplayed()
            val label = onNodeWithText(page.first.model, useUnmergedTree = true).getUnclippedBoundsInRoot()
            assertTrue("高字号和上下文按钮共存时至少留出几个模型字符，实际为 $label", label.width >= 32.dp)
            onNodeWithTag("chat_tools_button").performClick()
            onNodeWithTag("chat_attach_image_button").assertDoesNotExist()
            waitUntil(timeoutMillis = 15000) {
                onAllNodes(hasTestTag("chat_compact_button") and isEnabled()).fetchSemanticsNodes().isNotEmpty()
            }
            onNodeWithTag("chat_compact_button").performClick()
            onNodeWithTag("chat_compacting").assertIsDisplayed()
            onNodeWithTag("question").assertTextContains("继续提问")
            runOnIdle {
                assertEquals(page.first, page.compactedWith)
                page.canCompact = false
                page.compacting = false
            }
            onNodeWithTag("chat_compacting").assertDoesNotExist()
            onNodeWithTag("chat_tools_button").performClick()
            onNodeWithTag("chat_compact_button").assertIsNotEnabled()
        }
    }
}
