package com.biliscript.android

import com.biliscript.android.store.ReaderStore
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

internal data class PlaybackChoice(val input: String, val title: String)

internal suspend fun ReaderStore.resolvePlayback(playback: BiliPlayback): List<PlaybackChoice> {
    if (playback.mediaId.length !in 2..17 || playback.title.length !in 1..512) return emptyList()
    return withContext(Dispatchers.Default) {
        val query = JSONObject()
            .put("mediaId", playback.mediaId)
            .put("title", playback.title)
            .put("durationMs", playback.durationMs)
            .put("coverPath", playback.coverPath)
        try {
            val choices = JSONArray(host.dispatch("resolvePlayback", JSONArray().put(query)))
            List(choices.length()) { index ->
                val row = choices.getJSONObject(index)
                PlaybackChoice(row.getString("input"), row.getString("title"))
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            emptyList()
        }
    }
}
