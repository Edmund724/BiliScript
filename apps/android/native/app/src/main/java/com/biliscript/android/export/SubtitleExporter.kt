package com.biliscript.android.export

import androidx.compose.runtime.Immutable
import com.biliscript.android.model.SubtitleCue
import com.biliscript.android.model.VideoClip
import com.biliscript.android.ReaderHost
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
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

@Immutable
internal data class SubtitleExportPayload(
    val fileName: String,
    val mimeType: String,
    val text: String
)

internal class SubtitleExporter(
    private val host: ReaderHost,
    private val includeDateInFilename: Boolean,
    private val includeTimestampInBody: Boolean
) {
    suspend fun buildExportPayload(
        clip: VideoClip,
        cues: List<SubtitleCue>,
        format: SubtitleExportFormat,
        language: String? = clip.selectedSubtitleLang
    ): SubtitleExportPayload? = withContext(Dispatchers.Default) {
        val input = JSONObject()
            .put("site", clip.site)
            .put("title", clip.title)
            .put("bvid", clip.bvid)
            .put("uploadDate", clip.uploadDate)
            .put("language", language.orEmpty())
            .put("extension", format.extension)
            .put("includeDateInFilename", includeDateInFilename)
            .put("includeTimestampInBody", includeTimestampInBody)
            .put("body", JSONArray().apply { cues.forEach { put(it.toJson()) } })
        val result = host.dispatch("buildSubtitleExport", JSONArray().put(input))
        if (result == "null") return@withContext null
        val file = JSONObject(result)
        SubtitleExportPayload(file.getString("fileName"), format.mimeType, file.getString("text"))
    }
}
