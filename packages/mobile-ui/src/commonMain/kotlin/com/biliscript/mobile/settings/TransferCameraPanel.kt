package com.biliscript.mobile.settings

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliSecondaryButton
import com.biliscript.mobile.theme.ReaderIcons
import com.biliscript.mobile.theme.cardRadius

@Composable
internal fun TransferCameraPanel(
    recognized: Boolean, onCancel: () -> Unit, modifier: Modifier, camera: @Composable () -> Unit
) {
    Column(
        modifier = modifier,
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.section)
    ) {
        Box(Modifier.weight(1f).fillMaxWidth()) {
            ScanPreview(recognized, camera)
        }
        BiliSecondaryButton("取消扫码", onCancel, Modifier.widthIn(min = 168.dp))
    }
}

@Composable
internal fun ScanPreview(recognized: Boolean, camera: @Composable () -> Unit) {
    val colors = BiliScriptTheme.colors
    Box(Modifier.fillMaxSize().padding(BiliScriptSpacing.group), contentAlignment = Alignment.Center) {
        Box(
            modifier = Modifier.sizeIn(maxWidth = 360.dp, maxHeight = 360.dp)
                .aspectRatio(1f)
                .clip(RoundedCornerShape(colors.cardRadius))
                .background(colors.card),
            contentAlignment = Alignment.Center
        ) {
            if (recognized) {
                Column(
                    modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)
                ) {
                    Icon(ReaderIcons.checkCircle, null, Modifier.size(48.dp), tint = colors.success)
                    Text("已识别二维码", style = MaterialTheme.typography.titleMedium, color = colors.textPrimary)
                }
            } else {
                camera()
            }
        }
    }
}
