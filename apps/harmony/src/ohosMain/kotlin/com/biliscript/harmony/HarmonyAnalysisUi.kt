package com.biliscript.harmony

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import com.biliscript.mobile.chat.ChatQuickPromptsColumn
import com.biliscript.mobile.reader.*
import com.biliscript.mobile.theme.*

internal class HarmonyAnalysisUi(
    val cues: List<ReaderCue>,
    val translated: Boolean = false,
    val translationAvailable: Boolean = false,
    val target: SubtitlePicker? = null,
    val actions: @Composable () -> Unit = {},
    val menu: @Composable (() -> Unit) -> Unit = {}
) {
    @Composable
    fun Actions() = actions()

    @Composable
    fun Menu(dismiss: () -> Unit) = menu(dismiss)
}

@Composable
internal fun rememberHarmonyAnalysis(
    analysis: HarmonyAnalysis?,
    key: String,
    track: VideoTrack,
    modelSnapshot: HarmonyModelSnapshot,
    onOpenAiSettings: () -> Unit,
    onAsk: (String) -> Unit,
    onJump: (ReaderJump) -> Unit
): HarmonyAnalysisUi {
    if (analysis == null) return HarmonyAnalysisUi(track.cues)
    val state by analysis.state.collectAsState()
    val page = state.page?.takeIf { it.clip.clipKey == key && it.track === track }
        ?: return HarmonyAnalysisUi(track.cues)
    LaunchedEffect(page, modelSnapshot) { analysis.updateModel(page) }
    var showOverview by rememberSaveable(key, track.id) { mutableStateOf(false) }
    val configured = modelSnapshot.selected != null
    val matches = configured && state.provider == modelSnapshot.selected
    val translation = state.translation?.takeIf { matches }
    val translated = translation != null && state.translated
    val busy = state.running != null
    val languages = state.languages
    val target = languages?.let {
        SubtitlePicker(it.options, it.target, enabled = !busy) { value -> analysis.selectTarget(page, value) }
    }
    if (showOverview) {
        AnalysisDialog(analysis, state, page, modelSnapshot, { showOverview = false }, onOpenAiSettings, onAsk, onJump)
    }
    state.cost?.let { prompt ->
        BiliConfirmDialog(
            title = if (state.running == AnalysisTask.TRANSLATE) "翻译费用确认" else "概览费用确认",
            message = prompt.message,
            confirmLabel = "确认本次生成",
            onConfirm = { prompt.decision.complete(true) },
            onDismiss = { prompt.decision.complete(false) }
        )
    }
    state.translationError?.let { message ->
        var dismissed by remember(message) { mutableStateOf(false) }
        if (!dismissed) {
            BiliConfirmDialog(
                title = "字幕翻译",
                message = message,
                confirmLabel = if (translation == null) "重试" else "知道了",
                onConfirm = { if (translation == null) analysis.translate(page) else dismissed = true },
                onDismiss = { dismissed = true }
            )
        }
    }

    return HarmonyAnalysisUi(
        cues = if (translated) checkNotNull(translation) else track.cues,
        translated = translated,
        translationAvailable = translation != null,
        target = target,
        actions = {
            if (state.running == AnalysisTask.TRANSLATE) {
                TextButton(
                    onClick = { analysis.stop(page) },
                    modifier = Modifier.testTag("harmony_stop_translation")
                ) { Text("停止 ${state.completed}/${track.cues.size}", maxLines = 1) }
            } else {
                SubtitleLanguageSwitch(translation != null, translated, !busy) {
                    if (configured) analysis.translate(page) else onOpenAiSettings()
                }
            }
        },
        menu = { dismiss ->
            DropdownMenuItem(
                text = { Text(if (state.running == AnalysisTask.OVERVIEW) "正在生成概览…" else "视频概览") },
                modifier = Modifier.testTag("harmony_open_overview"),
                onClick = { dismiss(); showOverview = true }
            )
        }
    )
}

@Composable
private fun AnalysisDialog(
    analysis: HarmonyAnalysis,
    state: AnalysisState,
    page: ReaderPage,
    modelSnapshot: HarmonyModelSnapshot,
    dismiss: () -> Unit,
    onOpenAiSettings: () -> Unit,
    onAsk: (String) -> Unit,
    onJump: (ReaderJump) -> Unit
) {
    fun jump(chapter: OverviewChapter) {
        dismiss()
        onJump(page.track.analysisJump(chapter))
    }
    val task by analysis.stream.state.collectAsState()
    val configured = modelSnapshot.selected != null
    val generating = state.running == AnalysisTask.OVERVIEW
    val officialSummary = page.loadOfficialSummary?.takeIf { state.overview == null && !generating }?.let {
        rememberOfficialSummary(page.clip.clipKey, it)
    }
    val allowed = state.running == null || generating
    val colors = BiliScriptTheme.colors
    AlertDialog(
        onDismissRequest = dismiss,
        containerColor = colors.elevated,
        title = { Text("视频概览") },
        text = {
            Column(
                Modifier.fillMaxWidth().verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.group)
            ) {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text("打开视频时自动生成概览", modifier = Modifier.weight(1f))
                    BiliSwitch(
                        state.automatic, { analysis.setAutomatic(page, it) },
                        modifier = Modifier.testTag("harmony_auto_overview"), enabled = configured
                    )
                }
                if (!allowed) Text("字幕准备完成后可生成概览。", color = colors.textSecondary)
                OverviewPanel(
                    overview = state.overview,
                    sourceChapters = page.sourceChapters,
                    officialSummary = officialSummary,
                    summaryIncludeComments = modelSnapshot.includeComments,
                    activeOverviewTask = if (generating) task else null,
                    errorMessage = state.overviewError,
                    onGenerateOverview = { analysis.summarize(page) },
                    onCancelTask = { analysis.stop(page) },
                    onJumpToBilibili = { jump(OverviewChapter("", it)) },
                    onJumpToChapter = ::jump,
                    videoDurationSec = page.clip.duration,
                    aiProviderConfigured = configured,
                    onOpenAiSettings = { dismiss(); onOpenAiSettings() },
                    waitingForChat = !allowed,
                    hasSubtitles = allowed
                )
                val questions = state.overview?.questions.orEmpty()
                if (questions.isNotEmpty()) {
                    ChatQuickPromptsColumn(questions) { prompt -> dismiss(); onAsk(prompt) }
                }
            }
        },
        confirmButton = { TextButton(onClick = dismiss) { Text("关闭") } }
    )
}
