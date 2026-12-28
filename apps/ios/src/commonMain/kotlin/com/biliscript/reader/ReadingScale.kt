package com.biliscript.reader

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import com.biliscript.mobile.theme.*

internal class ReadingScale(initial: Int, private val save: (Int) -> Unit) {
    var percent by mutableIntStateOf(validScale(initial))
        private set

    private fun validScale(value: Int) = value.takeIf { it in ReaderFontScale.range } ?: ReaderFontScale.DEFAULT

    fun restore(value: Int) {
        percent = validScale(value)
    }

    fun change(value: Int) {
        restore(value.coerceIn(ReaderFontScale.range))
        save(percent)
    }
}

internal val LocalReadingScale = staticCompositionLocalOf<ReadingScale?> { null }

@Composable
internal fun ReadingScaleMenu() {
    val scale = LocalReadingScale.current ?: return
    var expanded by remember { mutableStateOf(false) }
    Box {
        TextButton(onClick = { expanded = true }, modifier = Modifier.testTag("font-menu")) { Text("字号") }
        DropdownMenu(expanded, onDismissRequest = { expanded = false }) {
            Column(Modifier.padding(horizontal = BiliScriptSpacing.item), horizontalAlignment = Alignment.CenterHorizontally) {
                Text("阅读字号", style = MaterialTheme.typography.bodyLarge)
                Row(verticalAlignment = Alignment.CenterVertically) {
                    TextButton(onClick = { scale.change(scale.percent - 10) }, enabled = scale.percent > ReaderFontScale.range.first,
                        modifier = Modifier.testTag("font-smaller")) { Text("缩小") }
                    Text("${scale.percent}%", Modifier.testTag("font-value"))
                    TextButton(onClick = { scale.change(scale.percent + 10) }, enabled = scale.percent < ReaderFontScale.range.last,
                        modifier = Modifier.testTag("font-larger")) { Text("放大") }
                }
                TextButton(onClick = { scale.change(ReaderFontScale.DEFAULT) }, enabled = scale.percent != ReaderFontScale.DEFAULT,
                    modifier = Modifier.testTag("font-reset")) { Text("恢复默认") }
            }
        }
    }
}
