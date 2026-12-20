package com.biliscript.android.ui.widgets

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ChevronLeft
import androidx.compose.material.icons.outlined.ChevronRight
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.OpenInFull
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliTouchIconButton
import com.biliscript.android.ui.theme.biliSurfaceBorder
import com.biliscript.android.ui.theme.biliSurfaceShadow
import com.biliscript.android.ui.theme.cardRadius
import com.biliscript.android.ui.theme.tabularNumberStyle

@Composable
internal fun DiagramCard(title: String, content: @Composable (expanded: Boolean) -> Unit) {
    val colors = BiliScriptTheme.colors
    var expanded by rememberSaveable { mutableStateOf(false) }
    val header: @Composable (Boolean) -> Unit = { fullscreen ->
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Text(title, Modifier.weight(1f), style = MaterialTheme.typography.titleSmall)
            BiliTouchIconButton(
                onClick = { expanded = !fullscreen },
                contentDescription = if (fullscreen) "关闭图解" else "放大图解",
                tint = colors.textSecondary
            ) {
                Icon(if (fullscreen) Icons.Outlined.Close else Icons.Outlined.OpenInFull, null)
            }
        }
    }
    Surface(
        modifier = Modifier.fillMaxWidth()
            .biliSurfaceShadow(cornerRadius = colors.cardRadius)
            .then(if (expanded) Modifier.clearAndSetSemantics {} else Modifier),
        shape = RoundedCornerShape(colors.cardRadius),
        color = colors.card,
        contentColor = colors.textPrimary,
        border = biliSurfaceBorder(colors = colors)
    ) {
        Column(Modifier.padding(horizontal = BiliScriptSpacing.item, vertical = BiliScriptSpacing.related)) {
            header(false)
            content(false)
        }
    }
    if (!expanded) return
    Dialog(
        onDismissRequest = { expanded = false },
        properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)
    ) {
        Surface(Modifier.fillMaxSize(), color = colors.canvas, contentColor = colors.textPrimary) {
            Column(Modifier.safeDrawingPadding().padding(horizontal = BiliScriptSpacing.group)) {
                header(true)
                Column(
                    Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(bottom = BiliScriptSpacing.group),
                    verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
                ) {
                    content(true)
                }
            }
        }
    }
}

@Composable
internal fun DiagramSelection(
    label: String,
    index: Int,
    count: Int,
    timestamp: Double?,
    seekLimit: Double?,
    onJumpToTime: (Double) -> Unit,
    onSelect: (Int) -> Unit
) {
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        if (count > 1) {
            BiliTouchIconButton(onClick = { onSelect(index - 1) }, contentDescription = "上一项", enabled = index > 0) {
                Icon(Icons.Outlined.ChevronLeft, null)
            }
        }
        Text(
            label,
            Modifier.weight(1f),
            textAlign = TextAlign.Center,
            style = tabularNumberStyle(MaterialTheme.typography.titleSmall)
        )
        if (timestamp != null && seekLimit != null && timestamp <= seekLimit) WidgetTimestampPill(timestamp, onJumpToTime)
        if (count > 1) {
            BiliTouchIconButton(onClick = { onSelect(index + 1) }, contentDescription = "下一项", enabled = index < count - 1) {
                Icon(Icons.Outlined.ChevronRight, null)
            }
        }
    }
}
