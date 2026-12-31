package com.biliscript.android

import com.biliscript.android.model.AsrRecovery
import java.util.concurrent.TimeUnit
import org.json.JSONObject

private val retentionMs = TimeUnit.DAYS.toMillis(30)
private val recoveryFamilies = setOf("asr-chunk", "asr-pending", "asr-preview")

internal fun NativeStorage.asrRecoveries(nowMs: Long = System.currentTimeMillis()): Map<String, AsrRecovery> = serialized {
    val expired = mutableListOf<String>()
    val groups = metadata().filter { it.family in recoveryFamilies }.groupBy { it.clipKey }
    val pending = buildMap {
        for ((clip, rows) in groups) {
            val updated = rows.maxOf { it.updatedAtMs }
            if (updated <= nowMs - retentionMs) {
                expired.addAll(rows.map { it.key })
                continue
            }
            val completed = rows.count { it.family == "asr-chunk" }
            if (completed > 0 || rows.any { it.family == "asr-pending" }) {
                put(clip, AsrRecovery(completed, updated))
            }
        }
    }
    if (expired.isNotEmpty()) remove("cache", expired)
    pending
}

internal fun NativeStorage.discardAsrRecovery(clip: String, updatedAt: Long) = serialized {
    val rows = metadata().filter { it.clipKey == clip && it.family in recoveryFamilies }
    require(rows.isEmpty() || rows.maxOf { it.updatedAtMs } == updatedAt) { "转写进度已更新，请重新打开视频确认。" }
    remove("cache", rows.map { it.key })
}

internal fun JSONObject.setAsrRecovery(recovery: AsrRecovery?) {
    put("asrRecovery", recovery?.let {
        JSONObject().put("completed", it.completed).put("updatedAt", it.updatedAt)
    })
}
