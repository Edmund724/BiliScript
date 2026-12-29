package com.biliscript.mobile.reader

import kotlinx.serialization.json.*

internal class DanmakuOriginal(val seconds: Double, val text: String)

internal class MergedDanmaku(
    val isUp: Boolean,
    val count: Int,
    val likes: Int?,
    val originals: List<DanmakuOriginal>
)

private fun JsonObject.original(): DanmakuOriginal? {
    val time = (get("timeSec") as? JsonPrimitive)?.doubleOrNull
        ?.takeIf { it.isFinite() && it >= 0 } ?: return null
    val text = (get("content") as? JsonPrimitive)?.takeIf { it.isString }
        ?.content?.trim()?.takeIf { it.isNotEmpty() } ?: return null
    return DanmakuOriginal(time, text)
}

internal fun JsonObject.mergedDanmaku() = buildList {
    for (key in listOf("upItems", "featuredItems")) {
        val items = get(key) as? JsonArray ?: continue
        for (entry in items) {
            val item = entry as? JsonObject ?: continue
            val variants = item["variants"] as? JsonArray ?: continue
            val main = item.original() ?: continue
            val count = (item["count"] as? JsonPrimitive)?.doubleOrNull
                ?.takeIf { it.isFinite() && it >= 2 }?.toInt() ?: continue
            val originals = buildList {
                add(main)
                for (variant in variants.take(minOf(count - 1, 2))) {
                    (variant as? JsonObject)?.original()?.let { add(it) }
                }
            }.distinctBy { it.text }
            if (originals.size < 2) continue
            val likes = (item["likes"] as? JsonPrimitive)?.let {
                if (it.isString) it.content.trim().toIntOrNull() else it.doubleOrNull?.toInt()
            }
            add(MergedDanmaku(key == "upItems", count, likes, originals))
        }
    }
}
