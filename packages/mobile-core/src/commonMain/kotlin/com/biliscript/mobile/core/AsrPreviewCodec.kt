package com.biliscript.mobile.core

import com.biliscript.mobile.reader.ReaderCue
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.intOrNull

internal data class AsrPreviewCueItem(
    override val from: Double,
    val to: Double,
    override val content: String
) : ReaderCue

internal data class AsrPreviewIslandData(
    val startChunkIndex: Int,
    val endChunkIndex: Int,
    val startSec: Double,
    val endSec: Double,
    val items: List<AsrPreviewCueItem>,
    val itemStartOffset: Int = 0,
    val itemEndOffset: Int = items.size
)

internal data class AsrPreviewData(
    val islands: List<AsrPreviewIslandData> = emptyList(),
    val coveredDurationSec: Double = 0.0,
    val completedChunkIndices: List<Int> = emptyList(),
    val totalChunks: Int? = null
) {
    val flattenedCues: List<AsrPreviewCueItem>
        get() = islands
            .sortedWith(compareBy<AsrPreviewIslandData> { it.startSec }.thenBy { it.startChunkIndex })
            .flatMap { it.items }
            .filter { it.from.isFinite() && it.from >= 0.0 && it.content.isNotBlank() }
}

internal data class AsrProgressFrame(
    val message: String,
    val fraction: Double?,
    val completed: Int,
    val total: Int?,
    val preview: AsrPreviewData?
)

internal fun decodeAsrPreview(obj: JsonObject?): AsrPreviewData? {
    if (obj == null) return null
    val islands = (obj["islands"] as? JsonArray).orEmpty().mapNotNull { item ->
        (item as? JsonObject)?.let(::decodeAsrPreviewIsland)
    }
    val completed = (obj["completedChunkIndices"] as? JsonArray).orEmpty().mapNotNull { item ->
        (item as? JsonPrimitive)?.intOrNull?.takeIf { it >= 0 }
    }
    val covered = obj.optFiniteDouble("coveredDurationSec") ?: 0.0
    val total = obj.optIntFlexible("totalChunks")?.takeIf { it > 0 }
    if (islands.isEmpty() && completed.isEmpty() && covered <= 0.0 && total == null) {
        return null
    }
    return AsrPreviewData(
        islands = islands,
        coveredDurationSec = covered,
        completedChunkIndices = completed,
        totalChunks = total
    )
}

private fun decodeAsrPreviewIsland(obj: JsonObject): AsrPreviewIslandData {
    val cues = (obj["items"] as? JsonArray).orEmpty().mapNotNull { item ->
        val cue = item as? JsonObject ?: return@mapNotNull null
        val from = cue.optFiniteDouble("from") ?: return@mapNotNull null
        val to = cue.optFiniteDouble("to") ?: from
        val content = cue.optRawString("content") ?: return@mapNotNull null
        AsrPreviewCueItem(from = from, to = to, content = content)
    }
    return AsrPreviewIslandData(
        startChunkIndex = obj.optIntFlexible("startChunkIndex") ?: 0,
        endChunkIndex = obj.optIntFlexible("endChunkIndex") ?: 0,
        startSec = obj.optFiniteDouble("startSec") ?: 0.0,
        endSec = obj.optFiniteDouble("endSec") ?: 0.0,
        items = cues,
        itemStartOffset = obj.optIntFlexible("itemStartOffset") ?: 0,
        itemEndOffset = obj.optIntFlexible("itemEndOffset") ?: cues.size
    )
}

internal class AsrPreviewProgressGuard {
    private var completed = 0
    private var totalKnown = false

    fun accept(status: JsonObject): AsrProgressFrame? {
        val previewObj = status["preview"] as? JsonObject
        val preview = decodeAsrPreview(previewObj)
        val count = (previewObj?.get("completedChunkIndices") as? JsonArray)?.size ?: 0
        val total = preview?.totalChunks
        // 缓存回调可能晚于下一片或总片数通知，不能让已知进度倒退。
        if (count < completed || (count == completed && totalKnown && total == null)) return null
        completed = count
        totalKnown = total != null
        return AsrProgressFrame(
            message = status.optRawString("message").orEmpty(),
            fraction = status.optFiniteDouble("fraction"),
            completed = count,
            total = total,
            preview = preview
        )
    }
}
