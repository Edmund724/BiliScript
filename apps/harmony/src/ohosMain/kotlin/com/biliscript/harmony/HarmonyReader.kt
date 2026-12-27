package com.biliscript.harmony

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import com.biliscript.mobile.reader.formatTimestampSeconds
import com.biliscript.mobile.reader.readerTabs
import com.biliscript.mobile.sample.BilingualReader
import com.biliscript.mobile.sample.SampleTheme
import com.biliscript.mobile.theme.*

private val tabs = readerTabs("摘录")

@Composable
internal fun HarmonyReader() {
    var language by rememberSaveable { mutableStateOf("zh") }
    val cues = if (language == "zh") chinese else english
    SampleTheme {
        BilingualReader(
            clipKey = sampleClip,
            title = "AI 与幻觉的讨论",
            language = language,
            cues = cues,
            canSwitch = true,
            onSwitch = { language = it },
            tabs = tabs
        ) { index ->
            val cue = cues[index]
            val colors = BiliScriptTheme.colors
            key(language, index) {
                Column(
                    Modifier.fillMaxSize().verticalScroll(rememberScrollState())
                        .padding(BiliScriptTheme.pageGutter),
                    verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)
                ) {
                    BiliStatusDot("已选 ${formatTimestampSeconds(cue.from)}", tone = BiliStatusTone.ACCENT)
                    SelectionContainer {
                        Text(
                            cue.content,
                            style = MaterialTheme.typography.bodyLarge,
                            color = colors.textPrimary
                        )
                    }
                }
            }
        }
    }
}
