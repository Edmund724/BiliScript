package com.biliscript.reader

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

internal class ReadingScale(initial: Int = 100, private val save: (Int) -> Boolean = { true }) {
    var percent by mutableIntStateOf(initial.takeIf { it in 70..130 } ?: 100)
        private set
    var failed by mutableStateOf(false)
        private set

    // 和 Android 一样，正文至少保持 12sp。
    val body: TextStyle
        get() = TextStyle(
            fontSize = (15 * percent / 100f).coerceAtLeast(12f).sp,
            lineHeight = (24 * percent / 100f).coerceAtLeast(19f).sp
        )

    fun change(value: Int) {
        percent = value.coerceIn(70, 130)
        failed = !save(percent)
    }
}

internal val LocalReadingScale = staticCompositionLocalOf<ReadingScale> { error("缺少阅读字号设置") }

@Composable
internal fun ReadingScaleMenu() {
    val scale = LocalReadingScale.current
    var expanded by remember { mutableStateOf(false) }
    Box {
        TextButton(onClick = { expanded = true }, modifier = Modifier.testTag("font-menu")) { Text("字号") }
        DropdownMenu(expanded, onDismissRequest = { expanded = false }) {
            Column(Modifier.padding(horizontal = 12.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                Text("阅读字号", style = scale.body)
                Row(verticalAlignment = Alignment.CenterVertically) {
                    TextButton(onClick = { scale.change(scale.percent - 10) }, enabled = scale.percent > 70,
                        modifier = Modifier.testTag("font-smaller")) { Text("缩小") }
                    Text("${scale.percent}%", Modifier.testTag("font-value"))
                    TextButton(onClick = { scale.change(scale.percent + 10) }, enabled = scale.percent < 130,
                        modifier = Modifier.testTag("font-larger")) { Text("放大") }
                }
                TextButton(onClick = { scale.change(100) }, enabled = scale.percent != 100,
                    modifier = Modifier.testTag("font-reset")) { Text("恢复默认") }
                if (scale.failed) Text("字号仅本次生效", color = MaterialTheme.colorScheme.error)
            }
        }
    }
}
