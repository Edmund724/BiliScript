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

internal fun Transcript.indexAt(seconds: Double) =
    cues.indexOfLast { it.start <= seconds }.coerceAtLeast(0)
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
    suspend fun ask(
        question: String, track: Transcript, index: Int, history: List<Turn> = emptyList(), emit: (String) -> Unit
    ): Boolean
    fun stop()
}
