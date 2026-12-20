package com.biliscript.android.export

import com.biliscript.android.ReaderHost
import com.biliscript.android.model.SubtitleCue
import com.biliscript.android.model.VideoClip
import com.biliscript.android.model.readerJson
import java.io.OutputStream
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import org.json.JSONArray
import org.json.JSONObject

internal enum class SubtitleExportFormat(
    val extension: String,
    val mimeType: String
) {
    SRT("srt", "application/x-subrip"),
    VTT("vtt", "text/vtt"),
    TXT("txt", "text/plain");

    companion object {
        fun fromWire(value: String?): SubtitleExportFormat = when {
            value == "vtt" || value?.startsWith("vtt", ignoreCase = true) == true -> VTT
            value == "txt" || value?.startsWith("txt", ignoreCase = true) == true -> TXT
            else -> SRT
        }
    }
}

internal class SubtitleExportPayload(
    val fileName: String,
    val mimeType: String,
    val writeTo: suspend (OutputStream) -> Unit
)

@Serializable
private data class SubtitleBatch(
    val extension: String,
    val includeTimestampInBody: Boolean,
    val maxTime: Double,
    val offset: Int,
    val body: List<SubtitleCue>
)

internal class SubtitleExporter(
    private val host: ReaderHost,
    private val includeDateInFilename: Boolean,
    private val includeTimestampInBody: Boolean
) {
    suspend fun prepare(
        clip: VideoClip,
        cues: List<SubtitleCue>,
        format: SubtitleExportFormat,
        language: String? = clip.selectedSubtitleLang
    ): SubtitleExportPayload = withContext(Dispatchers.Default) {
        val input = JSONObject()
            .put("site", clip.site)
            .put("title", clip.title)
            .put("bvid", clip.bvid)
            .put("uploadDate", clip.uploadDate)
            .put("language", language.orEmpty())
            .put("extension", format.extension)
            .put("includeDateInFilename", includeDateInFilename)
        val fileName = host.dispatch("subtitleFileName", JSONArray().put(input))
        SubtitleExportPayload(fileName, format.mimeType) { output -> write(cues, format, output) }
    }

    private suspend fun write(cues: List<SubtitleCue>, format: SubtitleExportFormat, output: OutputStream) {
        val maxTime = if (format == SubtitleExportFormat.TXT && includeTimestampInBody) {
            cues.maxOfOrNull { maxOf(it.from, it.to) } ?: 0.0
        } else 0.0
        var start = 0
        var wrote = false
        while (start < cues.size) {
            currentCoroutineContext().ensureActive()
            var end = start
            var chars = 0
            while (end < cues.size && end - start < MAX_CUES_PER_BATCH) {
                val length = cues[end].content.length
                if (end > start && chars + length > MAX_CHARS_PER_BATCH) break
                chars += length
                end++
            }
            val batch = SubtitleBatch(
                format.extension, includeTimestampInBody, maxTime, if (wrote) start else 0, cues.subList(start, end)
            )
            val text = host.dispatch("renderSubtitleBatch", JSONArray().put(readerJson.encodeToString(batch)))
            if (text.isNotEmpty()) {
                currentCoroutineContext().ensureActive()
                output.write(text.toByteArray(Charsets.UTF_8))
                wrote = true
            }
            start = end
        }
        check(wrote) { "当前字幕没有可导出的正文，请选择其他轨道。" }
    }

    private companion object {
        const val MAX_CUES_PER_BATCH = 500
        const val MAX_CHARS_PER_BATCH = 64 * 1024
    }
}
