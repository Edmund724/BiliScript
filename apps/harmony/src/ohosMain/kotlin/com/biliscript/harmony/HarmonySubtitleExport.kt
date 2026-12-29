@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class)

package com.biliscript.harmony

import com.biliscript.mobile.reader.ReaderCue
import com.biliscript.mobile.reader.sanitizeExportFileName
import com.biliscript.mobile.reader.summaryText
import kotlinx.cinterop.*
import kotlinx.serialization.json.*
import platform.posix.*

internal data class HarmonyVideoMeta(
    val clipKey: String,
    val bvid: String,
    val title: String,
    val author: String,
    val url: String,
    val uploadDate: String = "",
    val pageIndex: Int = 1,
    val partTitle: String? = null
) {
    val pageLabel: String?
        get() = when {
            !partTitle.isNullOrBlank() && pageIndex > 1 -> "P$pageIndex $partTitle"
            !partTitle.isNullOrBlank() -> partTitle
            pageIndex > 1 -> "P$pageIndex"
            else -> null
        }

    val urlWithPage: String
        get() {
            val clean = url.substringBefore('#')
            if (pageIndex <= 1 || "p=" in clean) return clean
            val sep = if ('?' in clean) '&' else '?'
            return "$clean${sep}p=$pageIndex"
        }
}

internal data class HarmonyExportFile(
    val name: String,
    val text: String,
    val bytes: ByteArray,
    val mime: String,
    val extension: String
)

internal fun buildHarmonySummaryText(
    meta: HarmonyVideoMeta,
    cues: List<ReaderCue>
): String = summaryText(
    title = meta.title,
    author = meta.author,
    url = meta.urlWithPage,
    cues = cues,
    part = meta.pageLabel
)

// 始终导出当前轨道的完整字幕，与搜索词或局部选段无关。
internal suspend fun exportHarmonySubtitleTrack(
    workerSource: String,
    meta: HarmonyVideoMeta,
    trackLanguage: String,
    cues: List<ReaderCue>,
    extension: String,
    prefs: HarmonySubtitlePrefs
): HarmonyExportFile {
    require(extension in setOf("srt", "vtt", "txt")) { "不支持字幕格式 $extension" }
    require(cues.isNotEmpty()) { "当前轨道暂无可导出字幕" }
    val payload = buildJsonObject {
        put("site", "bilibili")
        put("title", meta.title)
        put("bvid", meta.bvid)
        put("uploadDate", meta.uploadDate)
        put("language", trackLanguage)
        put("extension", extension)
        put("includeDateInFilename", prefs.includeDateInFilename)
        put("includeTimestampInBody", prefs.includeTimestampInBody)
        putJsonArray("body") {
            cues.forEachIndexed { index, cue ->
                addJsonObject {
                    put("from", cue.from)
                    put("to", cue.endTime(cues.getOrNull(index + 1)))
                    put("content", cue.content)
                }
            }
        }
    }
    val raw = withIsolatedJsvm(workerSource, name = "BiliScript-Export") { js ->
        js.evaluateWorkerJson(
            payload,
            """
            const name = biliscriptCore.subtitleFileName({
              site: input.site,
              title: input.title,
              bvid: input.bvid,
              uploadDate: input.uploadDate || "",
              extension: input.extension,
              language: input.language,
              includeDateInFilename: input.includeDateInFilename
            });
            const text = biliscriptCore.renderSubtitleBatch({
              extension: input.extension,
              body: input.body,
              offset: 0,
              includeTimestampInBody: input.includeTimestampInBody
            });
            return JSON.stringify({ name, text });
            """.trimIndent()
        )
    }
    val obj = Json.parseToJsonElement(raw).jsonObject
    val name = obj.getValue("name").jsonPrimitive.content
    val text = obj.getValue("text").jsonPrimitive.content
    check(name.isNotBlank() && text.isNotBlank()) { "字幕导出内容为空" }
    val mime = when (extension) {
        "srt" -> "application/x-subrip"
        "vtt" -> "text/vtt"
        else -> "text/plain"
    }
    return HarmonyExportFile(
        name = name,
        text = text,
        bytes = text.encodeToByteArray(),
        mime = mime,
        extension = extension
    )
}

internal class HarmonyExportTempFiles(cacheDir: String, subDir: String = "biliscript-export") {
    val rootDir: String = "${cacheDir.trimEnd('/')}/$subDir"

    fun ensureDir() {
        mkdir(rootDir, 0x1c0u) // 0700
    }

    fun writeTempFile(fileName: String, bytes: ByteArray): String {
        ensureDir()
        val safeName = sanitizeExportFileName(fileName, fallback = "biliscript-export.txt")
        val path = "$rootDir/$safeName"
        val file = fopen(path, "wb") ?: error("无法创建临时文件")
        try {
            if (bytes.isNotEmpty()) {
                val written = bytes.usePinned { pinned ->
                    fwrite(pinned.addressOf(0), 1u, bytes.size.toULong(), file)
                }
                check(written == bytes.size.toULong()) { "写入临时文件不完整" }
            }
        } catch (error: Throwable) {
            fclose(file)
            unlink(path)
            throw error
        }
        check(fclose(file) == 0) { "关闭临时文件失败" }
        return path
    }

    fun deleteFile(path: String): Boolean = unlink(path) == 0

    fun listFiles(): List<String> {
        val dir = opendir(rootDir) ?: return emptyList()
        return try {
            buildList {
                while (true) {
                    val entry = readdir(dir) ?: break
                    val name = entry.pointed.d_name.toKString()
                    if (name != "." && name != "..") add(name)
                }
            }.sorted()
        } finally {
            closedir(dir)
        }
    }

    fun cleanupAll(): Int {
        var removed = 0
        for (name in listFiles()) {
            if (unlink("$rootDir/$name") == 0) removed++
        }
        return removed
    }
}
