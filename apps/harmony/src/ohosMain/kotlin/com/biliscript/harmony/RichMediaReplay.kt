@file:OptIn(androidx.compose.ui.ExperimentalComposeUiApi::class)

package com.biliscript.harmony

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.UriHandler
import androidx.compose.ui.res.internal.OhosAssetReader
import com.biliscript.mobile.chat.ChatFrame
import com.biliscript.mobile.chat.ChatComposerDraft
import com.biliscript.mobile.chat.MobileChat
import com.biliscript.mobile.chat.MobileChatTurn
import com.biliscript.mobile.chat.VideoChatContext
import com.biliscript.mobile.reader.OverviewPanel
import com.biliscript.mobile.sample.SampleTheme
import com.biliscript.mobile.theme.*
import kotlinx.serialization.json.*

private const val fence = "```"
private const val formula = "\$\$a+b=c\$\$"
private const val openFlow = "flowchart LR\n  A[读入] --> B[处理]"
private const val linkedSvg = """<svg viewBox="0 0 8 8"><a href="http://127.0.0.1:19287/go"><image href="http://127.0.0.1:19287/image"/></a></svg>"""
private const val bar = """<svg viewBox="0 0 240 40"><rect x="8" y="4" width="188" height="32" fill="currentColor"/></svg>"""
private const val uiSample =
    """{"title":"预算分配","state":{"total":{"type":"number","value":5000,"min":1000,"max":10000,"step":500},"plan":{"type":"string","value":"annual","options":["annual","quarter"]}},"body":[{"type":"slider","id":"total","bind":"total","label":"月预算","min":1000,"max":10000,"step":500,"unit":"元"},{"type":"select","id":"plan","bind":"plan","label":"周期","options":[{"value":"annual","label":"按年"},{"value":"quarter","label":"按季"}]},{"type":"metric","label":"汇总预算","expr":"plan == 'annual' ? total * 12 : total * 3","unit":"元"},{"type":"timestamp","seconds":12,"label":"说明预算"}]}"""

private class MediaCase(val kind: String, val source: String, val closed: Boolean = true) {
    val markdown = "$fence$kind\n$source" + if (closed) "\n$fence" else ""
}

private fun mediaCases() = listOf(
    MediaCase("mermaid", openFlow),
    MediaCase("svg", bar),
    MediaCase("mermaid", openFlow, closed = false),
    MediaCase("mermaid", "$openFlow --> C[完成]"),
    MediaCase("svg", linkedSvg),
    MediaCase("mermaid", "flowchart LR\n" + "a".repeat(12001)),
    MediaCase("biliscript-clips", """{"clips":[{"title":"回看片段","from":9,"to":15}]}"""),
    MediaCase("biliscript-quiz", """[{"question":"二加三","options":["四","五"],"answer":1}]"""),
    MediaCase("biliscript-cards", """{"cards":[{"front":"等比数列","back":"公比恒定"}]}"""),
    MediaCase("mermaid", "unsupportedDiagram\n  A ---> B"),
    MediaCase("svg", "<svg><rect></svg>"),
    MediaCase("biliscript-ui", uiSample)
)

@Composable
@Suppress("DEPRECATION")
internal fun RichMediaReplay() {
    val worker by produceState<String?>(null) {
        value = OhosAssetReader.read("biliscript-core.js").decodeToString()
    }
    if (worker == null) return
    val examples = remember { mediaCases() }
    var scene by remember { mutableIntStateOf(0) }
    var dark by remember { mutableStateOf(false) }
    var editorial by remember { mutableStateOf(false) }
    var chat by remember { mutableStateOf(false) }
    var selected by remember(scene, chat) { mutableStateOf(0.0) }
    val scope = rememberCoroutineScope()
    val thread = remember {
        HarmonyChatThread(HarmonyThreadId(sampleClip, "zh"), scope, emptyList()).also {
            it.draft.value = ChatComposerDraft("原草稿")
        }
    }
    DisposableEffect(thread) { onDispose { thread.release() } }
    val draft by thread.draft.collectAsState()
    val state by thread.state.collectAsState()
    val frame by thread.stream.state.collectAsState()
    var navigations by remember { mutableIntStateOf(0) }
    val guard = remember { object : UriHandler {
        override fun openUri(uri: String) { navigations++ }
    } }
    val example = examples[scene]
    val text = when (scene) {
        0, 1 -> "$formula\n\n${example.markdown}"
        else -> example.markdown
    }
    LaunchedEffect(scene) {
        val request = "diagram"
        val row = MobileChatTurn("示例")
        if (!example.closed) {
            thread.state.value = HarmonyChatState(listOf(row), request)
            thread.stream.acceptChat(ChatFrame(request, thread.id.conversationId, "token", text)) { name, _ -> name }
        } else if (scene > 0 && !examples[scene - 1].closed) {
            val previous = examples[scene - 1].markdown
            val pending = thread.stream.state.value
            if (pending?.partialText != previous || pending.requestId != request) return@LaunchedEffect
            thread.stream.acceptChat(ChatFrame(request, thread.id.conversationId, "token", text.removePrefix(previous))) { name, _ -> name }
            thread.stream.flush()
            thread.state.value = HarmonyChatState(thread.state.value.displaying(thread.stream.state.value))
            thread.stream.replace(null)
        } else {
            thread.state.value = HarmonyChatState(listOf(row.copy(answer = text)))
        }
    }
    var checked by remember(scene, chat) { mutableStateOf(false) }
    val clipboard = LocalClipboardManager.current
    SampleTheme(
        if (dark) ReaderThemeMode.DARK else ReaderThemeMode.LIGHT,
        if (editorial) ReaderPalette.EDITORIAL else ReaderPalette.FLYME
    ) {
        HarmonyRichMedia(worker) {
            CompositionLocalProvider(LocalUriHandler provides guard) {
                Column(Modifier.fillMaxSize()) {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceEvenly) {
                        TextButton(onClick = { chat = !chat }) { Text(if (chat) "概览" else "对话") }
                        TextButton(onClick = { scene = (scene + 1) % examples.size }) { Text("下一例") }
                        TextButton(onClick = { dark = !dark }) { Text(if (dark) "浅色" else "深色") }
                        TextButton(onClick = { editorial = !editorial }) { Text(if (editorial) "蓝色" else "暖色") }
                        TextButton(onClick = { checked = clipboard.getText()?.text == example.source }) { Text("核对") }
                    }
                    val colors = BiliScriptTheme.colors
                    Text(
                        "${if (chat) "对话" else "概览"} ${scene + 1} · 导航 $navigations" +
                            if (checked) " · 复制一致" else "",
                        color = colors.textPrimary
                    )
                    if (!chat && selected > 0) Text("概览定位 ${selected.toInt()} 秒", color = colors.textPrimary)
                    if (chat) {
                        MobileChat(
                            turns = state.displaying(frame), busy = state.requestId != null,
                            draft = draft, error = null, conversationKey = thread.id.conversationId,
                            onDraft = { thread.draft.value = it }, onSubmit = {}, onEdit = { _, _ -> }, onStop = {}, onRetry = {},
                            video = VideoChatContext(selected, "样本", "图表", {}, { selected = it }, autoQuestions = false),
                            modifier = Modifier.weight(1f).fillMaxWidth()
                        )
                    } else {
                        val overview = remember(text) {
                            HarmonyOverviewPresentation(HarmonyOverview(buildJsonObject {
                                put("summary", text)
                                put("chapters", JsonArray(emptyList()))
                            }))
                        }
                        Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(BiliScriptTheme.pageGutter)) {
                            overview.Intro(60.0) { selected = it }
                            OverviewPanel(
                                overview = overview, activeOverviewTask = null, errorMessage = null,
                                onGenerateOverview = {}, onCancelTask = {}, onJumpToBilibili = { selected = it }
                            )
                        }
                    }
                }
            }
        }
    }
}
