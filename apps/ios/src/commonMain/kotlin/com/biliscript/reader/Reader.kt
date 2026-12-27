package com.biliscript.reader

import com.biliscript.mobile.reader.ReaderCue
import kotlinx.serialization.json.*

internal data class Cue(override val from: Double, val end: Double, override val content: String) : ReaderCue
internal data class Transcript(val code: String, val cues: List<Cue>)
internal data class Video(
    val clipKey: String,
    val title: String,
    val author: String,
    val url: String,
    val tracks: List<Transcript>,
    val duration: Double
)
internal data class Turn(val question: String, val index: Int, val answer: String = "", val stopped: Boolean = false)

internal fun List<Cue>.matching(query: String): List<IndexedValue<Cue>> {
    val term = query.trim()
    return withIndex().filter { it.value.content.contains(term, ignoreCase = true) }
}

internal fun String.asObject() = Json.parseToJsonElement(this).jsonObject
internal fun JsonObject.string(key: String) = getValue(key).jsonPrimitive.content
internal fun JsonElement.cues() = jsonArray.map { element ->
    val s = element.jsonObject
    Cue(s.getValue("from").jsonPrimitive.double, s.getValue("to").jsonPrimitive.double, s.string("content"))
}

internal interface Reader {
    suspend fun open(): Video
    suspend fun ask(
        question: String, track: Transcript, index: Int, history: List<Turn> = emptyList(), emit: (String) -> Unit
    ): Boolean
    fun stop()
}
