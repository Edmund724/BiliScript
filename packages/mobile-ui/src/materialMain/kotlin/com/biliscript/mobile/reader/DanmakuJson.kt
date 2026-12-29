package com.biliscript.mobile.reader

import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import kotlinx.serialization.json.JsonObject

@Composable
internal fun DanmakuOriginals(digest: JsonObject, onJumpToBilibili: (Double) -> Unit) {
    val groups = remember(digest) { digest.mergedDanmaku() }
    DanmakuOriginals(groups, onJumpToBilibili)
}
