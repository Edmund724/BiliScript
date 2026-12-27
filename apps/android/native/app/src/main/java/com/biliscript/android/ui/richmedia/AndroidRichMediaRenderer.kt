package com.biliscript.android.ui.richmedia

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.window.DialogProperties
import com.biliscript.mobile.richmedia.LatexRichMediaRenderer
import com.biliscript.mobile.richmedia.RichMediaBlockSpec
import com.biliscript.mobile.richmedia.RichMediaRenderState
import com.biliscript.mobile.richmedia.RichMediaThemeSnapshot

internal object AndroidRichMediaRenderer : LatexRichMediaRenderer() {
    override val fullscreenProperties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)

    @Composable
    override fun snapshot(
        spec: RichMediaBlockSpec,
        widthPx: Int,
        theme: RichMediaThemeSnapshot
    ): RichMediaRenderState {
        val context = LocalContext.current
        val width = widthPx.coerceIn(120, RichMediaSandboxEngine.MAX_CAPTURE_WIDTH_PX)
        val cacheKey = remember(spec, width, theme) {
            RichMediaSandboxEngine.cache.buildCacheKey(spec, width, theme)
        }
        var state by remember(cacheKey) {
            val bitmap = RichMediaSandboxEngine.cache.get(cacheKey)
            mutableStateOf<RichMediaRenderState>(
                if (bitmap == null) RichMediaRenderState.Loading else RichMediaRenderState.Ready(bitmap.asImageBitmap())
            )
        }
        LaunchedEffect(cacheKey) {
            if (state is RichMediaRenderState.Ready) return@LaunchedEffect
            state = RichMediaSandboxEngine.renderSnapshot(context, spec, width, theme).fold(
                onSuccess = { RichMediaRenderState.Ready(it.asImageBitmap()) },
                onFailure = { RichMediaRenderState.Failed }
            )
        }
        return state
    }
}
