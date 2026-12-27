package com.biliscript.reader

import kotlinx.serialization.json.*

internal data class Cue(val start: Double, val end: Double, val text: String)
internal data class Transcript(val code: String, val cues: List<Cue>, val label: String = code)
internal data class Video(
    val clipKey: String,
    val title: String,
    val author: String,
    val url: String,
    val tracks: List<Transcript>,
    val duration: Double
)
internal data class Turn(val question: String, val seconds: Double, val answer: String = "", val stopped: Boolean = false)

internal data class Chapter(val seconds: Double, val end: Double, val title: String, val summary: String)

internal class Overview(val analysis: JsonObject) {
    val summary = analysis.string("summary")
    val chapters = analysis.getValue("chapters").jsonArray.map {
        val chapter = it.jsonObject
        Chapter(
            chapter.getValue("from").jsonPrimitive.double,
            chapter["to"]?.jsonPrimitive?.doubleOrNull ?: Double.POSITIVE_INFINITY,
            chapter.string("title"), chapter.string("summary")
        )
    }
    val questions = analysis["questions"]?.jsonArray.orEmpty().map { it.jsonPrimitive.content }
    val incomplete = analysis["summaryFailed"]?.jsonPrimitive?.boolean == true ||
        !analysis["failedRanges"]?.jsonArray.isNullOrEmpty() ||
        analysis.getValue("chapters").jsonArray.any { it.jsonObject["missingSummary"]?.jsonPrimitive?.boolean == true }
}

internal fun Transcript.indexAt(seconds: Double) =
    cues.indexOfLast { it.start <= seconds }.coerceAtLeast(0)

internal fun Transcript.chapterIndex(seconds: Double, end: Double = Double.POSITIVE_INFINITY): Int {
    // 章节时间只有整秒精度，优先匹配这一秒内开始的第一句。
    val next = cues.indexOfFirst { it.start >= seconds }
    if (next < 0) return cues.lastIndex
    if (next == 0) return 0
    val start = cues[next].start
    // 片尾不足一秒时起止可被截成同一秒，仍需匹配这最后一秒。
    val nextSecond = seconds.toInt() + 1.0
    val limit = if (end > seconds) end else nextSecond
    if (start >= limit) return next - 1
    if (start < nextSecond) return next
    return if (seconds - cues[next - 1].end <= start - seconds) next - 1 else next
}

internal class SubtitleUnavailable(message: String) : Exception(message)

internal fun List<Cue>.matching(query: String): List<IndexedValue<Cue>> {
    val term = query.trim()
    return withIndex().filter { it.value.text.contains(term, ignoreCase = true) }
}

internal fun clock(seconds: Double): String {
    val sec = seconds.toInt()
    return (sec / 60).toString() + ":" + (sec % 60).toString().padStart(2, '0')
}

internal fun String.asObject() = Json.parseToJsonElement(this).jsonObject
internal fun JsonObject.string(key: String) = getValue(key).jsonPrimitive.content
internal fun JsonElement.cues() = jsonArray.map { element ->
    val s = element.jsonObject
    Cue(s.getValue("from").jsonPrimitive.double, s.getValue("to").jsonPrimitive.double, s.string("content"))
}

internal interface Reader {
    val sample: Boolean
    val configured: Boolean
    suspend fun open(): Video
    suspend fun loadTrack(id: String): List<Cue>
    suspend fun summarize(track: Transcript, emit: (String) -> Unit): Overview?
    suspend fun ask(
        question: String, track: Transcript, index: Int, history: List<Turn> = emptyList(),
        overview: Overview? = null, emit: (String) -> Unit
    ): Boolean
    fun stop()
}
