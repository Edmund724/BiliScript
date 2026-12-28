package com.biliscript.android.ui.reader

import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import com.biliscript.mobile.reader.DanmakuOriginals as SharedDanmakuOriginals
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.json.JSONObject

@Composable
internal fun DanmakuOriginals(digest: JSONObject, onJumpToBilibili: (Double) -> Unit) {
    val payload = remember(digest) { Json.parseToJsonElement(digest.toString()).jsonObject }
    SharedDanmakuOriginals(payload, onJumpToBilibili)
}
