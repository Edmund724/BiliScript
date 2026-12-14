package com.biliscript.android.export

import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import androidx.compose.runtime.Immutable
import com.biliscript.android.model.HighlightItem
import com.biliscript.android.model.MobileSettings
import com.biliscript.android.model.OverviewAnalysisModel
import com.biliscript.android.model.OverviewChapter
import com.biliscript.android.model.OverviewQuote
import com.biliscript.android.model.SubtitleCue
import com.biliscript.android.model.VideoClip
import com.biliscript.android.ui.navigation.formatTimestampSeconds
import org.json.JSONArray
import java.io.ByteArrayOutputStream
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import kotlin.math.abs
import kotlin.math.floor

internal const val DEFAULT_OBSIDIAN_MAX_URI_LENGTH: Int = 6000
internal const val OBSIDIAN_PACKAGE_NAME: String = "md.obsidian"

@Immutable
internal data class NoteTemplateVariables(
    val title: String,
    val bvid: String,
    val videoId: String,
    val site: String,
    val author: String,
    val url: String,
    val date: String,
    val summary: String,
    val aiNote: String,
    val chapters: String,
    val quotes: String,
    val notes: String,
    val subtitles: String
) {
    fun toMap(): Map<String, String> = mapOf(
        "title" to title,
        "bvid" to bvid,
        "videoId" to videoId,
        "site" to site,
        "author" to author,
        "url" to url,
        "date" to date,
        "summary" to summary,
        "ai_note" to aiNote,
        "chapters" to chapters,
        "quotes" to quotes,
        "notes" to notes,
        "subtitles" to subtitles
    )
}

@Immutable
internal data class ObsidianUriResult(
    val uri: String,
    val usedClipboardFallback: Boolean
)

@Immutable
internal data class RenderedNoteExport(
    val fileName: String,
    val markdown: String,
    val variables: NoteTemplateVariables
)

internal object NoteTemplateRenderer {
    private const val BILI_ORIGIN = "https://www.bilibili.com"
    private const val HOUR_SECONDS = 3600.0

    val DEFAULT_NOTE_TEMPLATE: String = """---
title: "{{title}}"
site: "{{site}}"
video_id: "{{videoId}}"
bvid: "{{bvid}}"
author: "{{author}}"
source: "{{url}}"
date: "{{date}}"
---

# {{title}}

- UP主：{{author}}
- 链接：{{url}}

{{#if summary}}
## 摘要

{{summary}}
{{/if}}

{{#if ai_note}}
## 视频笔记

{{ai_note}}
{{/if}}

{{#if chapters}}
## 章节

{{chapters}}
{{/if}}

{{#if quotes}}
## 金句

{{quotes}}
{{/if}}

{{#if notes}}
## 划词笔记

{{notes}}
{{/if}}"""

    val LEGACY_DEFAULT_NOTE_TEMPLATE: String = DEFAULT_NOTE_TEMPLATE
        .replace("\nsite: \"{{site}}\"\nvideo_id: \"{{videoId}}\"", "")
        .replace("\n\n{{#if ai_note}}\n## 视频笔记\n\n{{ai_note}}\n{{/if}}", "")

    val DEFAULT_YOUTUBE_NOTE_TEMPLATE: String = DEFAULT_NOTE_TEMPLATE
        .replace("\nvideo_id: \"{{videoId}}\"\nbvid: \"{{bvid}}\"", "\nvideoId: \"{{videoId}}\"")
        .replace("- UP主：{{author}}", "- 作者：{{author}}")

    private val IF_BLOCK_REGEX = Regex("""\{\{#if\s+([a-zA-Z0-9_]+)\s*\}\}([\s\S]*?)\{\{/if\}\}""")
    private val VAR_TOKEN_REGEX = Regex("""\{\{\s*([a-zA-Z0-9_]+)\s*\}\}""")
    private val MULTIPLE_BLANK_LINES_REGEX = Regex("""\n{3,}""")
    private val THINK_BLOCK_REGEX = Regex("""<think>[\s\S]*?</think>""", RegexOption.IGNORE_CASE)
    private val FENCE_OPEN_REGEX = Regex("""^[ ]{0,3}(`{3,}|~{3,})""")
    private val CLOCK_TOKEN_REGEX = Regex("""^\d{1,2}:\d{2}(?::\d{2})?$""")
    private val LINE_PREFIX_CLOCK_CODE_REGEX = Regex(
        """^(\s*(?:(?:[-*+]|\d+\.)\s+|>\s+)*)`(\d{1,2}:\d{2}(?::\d{2})?)`(?=\s|$)"""
    )
    private val BILI_PLAY_EP_PATH_REGEX = Regex("""^/(bangumi|cheese)/play/ep([1-9]\d*)/?$""", RegexOption.IGNORE_CASE)
    private val BILI_VIDEO_BV_REGEX = Regex("""/video/(BV[0-9A-Za-z]+)""")
    private val BILI_PREFIXED_EP_REGEX = Regex("""^(bangumi|pgc|cheese|pugv):ep([1-9]\d*)$""", RegexOption.IGNORE_CASE)
    private val BILI_PAGE_PARAM_REGEX = Regex("""[?&]p=(\d+)""")
    private val MD_EXTENSION_REGEX = Regex("""\.md$""", RegexOption.IGNORE_CASE)

    fun isDefaultNoteTemplate(template: String?): Boolean {
        val trimmed = normalizeLineEndings(template.orEmpty()).trim()
        return trimmed.isEmpty() ||
            trimmed == DEFAULT_NOTE_TEMPLATE.trim() ||
            trimmed == LEGACY_DEFAULT_NOTE_TEMPLATE.trim()
    }

    fun getDefaultNoteTemplate(site: String = "bilibili"): String =
        if (site.trim().lowercase(Locale.ROOT) == "youtube") {
            DEFAULT_YOUTUBE_NOTE_TEMPLATE
        } else {
            DEFAULT_NOTE_TEMPLATE
        }

    fun stripThinkBlocks(markdown: String): String =
        THINK_BLOCK_REGEX.replace(normalizeLineEndings(markdown), "").trim()

    fun buildVariables(
        clip: VideoClip,
        overview: OverviewAnalysisModel? = null,
        noteDraft: String = "",
        highlights: List<HighlightItem> = emptyList(),
        cues: List<SubtitleCue> = clip.subtitleBody,
        secondaryCues: List<SubtitleCue> = emptyList(),
        bilingualDisplayOrder: String = "original-first",
        aiNote: String = "",
        nowMillis: Long = System.currentTimeMillis(),
        timeZone: TimeZone = TimeZone.getDefault()
    ): NoteTemplateVariables {
        val site = if (clip.site.trim().lowercase(Locale.ROOT) == "youtube") "youtube" else "bilibili"
        val cleanUrl = cleanVideoPageUrl(clip.url)
        val externalId = resolveExternalVideoId(clip, cleanUrl)
        val title = clip.title.trim().ifBlank { externalId }.ifBlank { "未命名视频" }
        val author = clip.author.trim()
        val date = clip.uploadDate.trim().ifBlank { formatLocalDate(nowMillis, timeZone) }

        val withHours = shouldShowHours(clip, overview, cues)
        val cleanedAiNote = stripThinkBlocks(aiNote)
        val overviewSummary = overview?.summary?.trim().orEmpty()
        val description = clip.rawClipJson.optString("description", "").trim()
        val summary = overviewSummary.ifBlank { if (cleanedAiNote.isEmpty()) description else "" }

        val nativeChapters = parseNativeChapters(clip.rawClipJson.optJSONArray("chapters"))
        val chapters = formatChaptersMarkdown(overview?.chapters.orEmpty(), nativeChapters, withHours)
        val quotes = formatQuotesMarkdown(overview?.quotes.orEmpty(), withHours)
        val notes = formatCombinedNotesMarkdown(noteDraft, highlights, withHours)
        val subtitles = formatSubtitlesMarkdown(cues, secondaryCues, bilingualDisplayOrder, withHours)

        return NoteTemplateVariables(
            title = title,
            bvid = externalId,
            videoId = externalId,
            site = site,
            author = author,
            url = cleanUrl,
            date = date,
            summary = summary,
            aiNote = cleanedAiNote,
            chapters = chapters,
            quotes = quotes,
            notes = notes,
            subtitles = subtitles
        )
    }

    fun renderTemplate(
        template: String?,
        variables: NoteTemplateVariables
    ): String = renderTemplate(template, variables.toMap())

    fun renderTemplate(
        template: String?,
        variables: Map<String, String>
    ): String {
        val trimmed = normalizeLineEndings(template.orEmpty()).trim()
        val site = variables["site"].orEmpty().ifBlank { "bilibili" }
        val source = if (isDefaultNoteTemplate(trimmed)) getDefaultNoteTemplate(site) else trimmed

        val afterIf = IF_BLOCK_REGEX.replace(source) { match ->
            val key = match.groupValues[1]
            val inner = match.groupValues[2]
            if (variables[key].orEmpty().trim().isNotEmpty()) {
                inner.removePrefix("\r\n").removePrefix("\n").removeSuffix("\r\n").removeSuffix("\n")
            } else {
                ""
            }
        }

        val replaced = VAR_TOKEN_REGEX.replace(afterIf) { match ->
            val key = match.groupValues[1]
            variables[key].orEmpty()
        }

        return MULTIPLE_BLANK_LINES_REGEX
            .replace(normalizeLineEndings(replaced), "\n\n")
            .trim()
    }

    fun renderVideoNote(
        clip: VideoClip,
        overview: OverviewAnalysisModel? = null,
        noteDraft: String = "",
        highlights: List<HighlightItem> = emptyList(),
        cues: List<SubtitleCue> = clip.subtitleBody,
        secondaryCues: List<SubtitleCue> = emptyList(),
        settings: MobileSettings = MobileSettings(),
        aiNote: String = "",
        nowMillis: Long = System.currentTimeMillis(),
        timeZone: TimeZone = TimeZone.getDefault()
    ): RenderedNoteExport {
        val variables = buildVariables(
            clip = clip,
            overview = overview,
            noteDraft = noteDraft,
            highlights = highlights,
            cues = cues,
            secondaryCues = secondaryCues,
            bilingualDisplayOrder = settings.bilingualDisplayOrder,
            aiNote = aiNote,
            nowMillis = nowMillis,
            timeZone = timeZone
        )
        val rendered = renderTemplate(settings.noteExportTemplate, variables)
        val linkified = linkifyNoteTimestamps(rendered, clip)
        val fileName = buildNoteFileName(
            clip = clip,
            includeDate = settings.noteIncludeDateInFilename,
            nowMillis = nowMillis,
            timeZone = timeZone
        )
        return RenderedNoteExport(
            fileName = fileName,
            markdown = linkified,
            variables = variables
        )
    }

    fun buildNoteFileName(
        clip: VideoClip,
        includeDate: Boolean,
        nowMillis: Long = System.currentTimeMillis(),
        timeZone: TimeZone = TimeZone.getDefault()
    ): String {
        val externalId = resolveExternalVideoId(clip, clip.url)
        val safeTitle = ArtifactExporter.sanitizeExportFileName(
            raw = clip.title.trim().ifBlank { externalId },
            fallback = "video-note"
        )
        val datePrefix = if (includeDate) {
            val localDate = formatLocalDate(nowMillis, timeZone)
            val dateRaw = clip.uploadDate.trim().ifBlank { localDate }
            "${ArtifactExporter.sanitizeExportFileName(dateRaw, fallback = localDate)}-"
        } else {
            ""
        }
        return ArtifactExporter.sanitizeExportFileName(
            raw = "$datePrefix$safeTitle.md",
            fallback = "video-note.md"
        )
    }

    fun buildNoteTimestampDeepLink(seconds: Double, clip: VideoClip): String {
        if (!seconds.isFinite() || seconds < 0.0) return ""
        val sec = floor(seconds).toLong().coerceAtLeast(0L)
        val cleanUrl = cleanVideoPageUrl(clip.url)
        val episodeTarget = extractBiliEpisode(clip.bvid, cleanUrl)
        if (episodeTarget != null) {
            return "$BILI_ORIGIN/${episodeTarget.first}/play/ep${episodeTarget.second}?t=$sec"
        }
        val bvid = extractBvid(clip.bvid, cleanUrl)
        if (bvid.isNotEmpty()) {
            val page = resolvePageIndex(clip, cleanUrl)
            val query = buildString {
                if (page > 1) append("p=").append(page).append('&')
                append("t=").append(sec)
            }
            return "$BILI_ORIGIN/video/$bvid/?$query"
        }
        if (clip.aid > 0L) {
            val page = resolvePageIndex(clip, cleanUrl)
            val query = buildString {
                if (page > 1) append("p=").append(page).append('&')
                append("t=").append(sec)
            }
            return "$BILI_ORIGIN/video/av${clip.aid}/?$query"
        }
        return ""
    }

    fun linkifyNoteTimestamps(markdown: String, clip: VideoClip): String {
        if (markdown.isEmpty() || buildNoteTimestampDeepLink(0.0, clip).isEmpty()) {
            return markdown
        }
        val lineBreak = if (markdown.contains("\r\n")) "\r\n" else "\n"
        val lines = markdown.split(Regex("""\r?\n"""))
        val output = ArrayList<String>(lines.size)
        scanMarkdownBodyLines(lines) { line, _, inBody ->
            output.add(if (inBody) linkifyInlineMarkdownLine(line, clip) else line)
        }
        return output.joinToString(lineBreak)
    }

    fun buildObsidianUri(
        vault: String = "",
        folder: String = "",
        fileName: String,
        content: String,
        maxUriLength: Int = DEFAULT_OBSIDIAN_MAX_URI_LENGTH
    ): ObsidianUriResult {
        val trimmedVault = vault.trim()
        val normalizedFolder = normalizeObsidianFolder(folder)
        val safeBaseName = ArtifactExporter.sanitizeExportFileName(
            raw = fileName.ifBlank { "BiliScript-Note" },
            fallback = "BiliScript-Note"
        ).replace(MD_EXTENSION_REGEX, "").ifBlank { "BiliScript-Note" }

        val baseParams = buildList {
            if (trimmedVault.isNotEmpty()) {
                add("vault=${encodeUriComponent(trimmedVault)}")
            }
            if (normalizedFolder.isNotEmpty()) {
                add("file=${encodeUriComponent("$normalizedFolder/$safeBaseName")}")
            } else {
                add("name=${encodeUriComponent(safeBaseName)}")
            }
        }

        val contentParam = "content=${encodeUriComponent(content)}"
        val directUri = "obsidian://new?${(baseParams + contentParam).joinToString("&")}"
        if (directUri.length <= maxUriLength) {
            return ObsidianUriResult(uri = directUri, usedClipboardFallback = false)
        }

        val clipboardUri = "obsidian://new?${(baseParams + "clipboard=true").joinToString("&")}"
        return ObsidianUriResult(uri = clipboardUri, usedClipboardFallback = true)
    }

    fun isObsidianInstalled(context: Context): Boolean {
        val pm = context.packageManager ?: return false
        val hasPackage = runCatching {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                pm.getPackageInfo(OBSIDIAN_PACKAGE_NAME, PackageManager.PackageInfoFlags.of(0))
            } else {
                @Suppress("DEPRECATION")
                pm.getPackageInfo(OBSIDIAN_PACKAGE_NAME, 0)
            }
            true
        }.getOrDefault(false)
        if (hasPackage) return true
        return runCatching {
            val intent = Intent(Intent.ACTION_VIEW, Uri.parse("obsidian://new"))
            intent.resolveActivity(pm) != null
        }.getOrDefault(false)
    }

    /**
     * Reusable Markdown draft appender for Overview quotes and AI chat replies.
     */
    fun appendMarkdownToNoteDraft(
        existingDraft: String,
        addition: String,
        heading: String? = null
    ): String {
        val cleaned = stripThinkBlocks(addition)
        if (cleaned.isEmpty()) return existingDraft
        val block = if (!heading.isNullOrBlank()) {
            "### ${heading.trim()}\n\n$cleaned"
        } else {
            cleaned
        }
        val base = normalizeLineEndings(existingDraft).trimEnd()
        return if (base.isEmpty()) block else "$base\n\n$block"
    }

    fun formatOverviewQuoteAsNoteMarkdown(quote: OverviewQuote): String {
        val text = quote.content.trim()
        if (text.isEmpty()) return ""
        val time = quote.timeSec
        return if (time != null && time.isFinite() && time >= 0.0) {
            "> `${formatTimestampSeconds(time)}` $text"
        } else {
            "> $text"
        }
    }

    fun appendOverviewQuoteToHighlights(
        existing: List<HighlightItem>,
        quote: OverviewQuote,
        nowMillis: Long = System.currentTimeMillis()
    ): Pair<List<HighlightItem>, Boolean> {
        val trimmed = quote.content.trim()
        if (trimmed.isEmpty()) return existing to false
        val alreadyExists = existing.any { item ->
            item.source == "overview" &&
                item.text.trim() == trimmed &&
                ((item.from == null && quote.timeSec == null) ||
                    (item.from != null && quote.timeSec != null && abs(item.from - quote.timeSec) < 0.5))
        }
        if (alreadyExists) return existing to false
        val added = HighlightItem(
            id = "ov-$nowMillis-${existing.size}",
            text = trimmed,
            from = quote.timeSec,
            source = "overview",
            createdAt = nowMillis
        )
        return (existing + added) to true
    }

    internal fun parseClockSeconds(raw: String): Double? {
        val parts = raw.trim().split(':').map { it.toIntOrNull() ?: return null }
        if (parts.size != 2 && parts.size != 3) return null
        if (parts.any { it < 0 }) return null
        val isThree = parts.size == 3
        val hh = if (isThree) parts[0] else 0
        val mm = if (isThree) parts[1] else parts[0]
        val ss = if (isThree) parts[2] else parts[1]
        if (ss >= 60) return null
        if (isThree && (hh >= 24 || mm >= 60)) return null
        return (hh * 3600 + mm * 60 + ss).toDouble()
    }

    internal fun encodeUriComponent(value: String): String {
        val bytes = value.toByteArray(Charsets.UTF_8)
        val out = ByteArrayOutputStream(bytes.size * 2)
        val hex = "0123456789ABCDEF"
        for (raw in bytes) {
            val b = raw.toInt() and 0xFF
            val ch = b.toChar()
            val unreserved = (ch in 'a'..'z') ||
                (ch in 'A'..'Z') ||
                (ch in '0'..'9') ||
                ch == '-' || ch == '_' || ch == '.' || ch == '!' || ch == '~' ||
                ch == '*' || ch == '\'' || ch == '(' || ch == ')'
            if (unreserved) {
                out.write(b)
            } else {
                out.write('%'.code)
                out.write(hex[b ushr 4].code)
                out.write(hex[b and 0x0F].code)
            }
        }
        return out.toString(Charsets.UTF_8.name())
    }

    private fun normalizeLineEndings(text: String): String =
        text.replace("\r\n", "\n").replace("\r", "\n")

    private fun normalizeObsidianFolder(folder: String): String =
        folder.trim().replace('\\', '/').trim('/')

    private fun cleanVideoPageUrl(rawUrl: String): String {
        val trimmed = rawUrl.trim()
        if (trimmed.isEmpty()) return ""
        return runCatching {
            val parsed = Uri.parse(trimmed)
            if (parsed.scheme.isNullOrBlank() || parsed.authority.isNullOrBlank()) return trimmed
            if (parsed.getQueryParameter("biliscript_reader") == null) return trimmed
            val builder = parsed.buildUpon().clearQuery()
            for (name in parsed.queryParameterNames) {
                if (name == "biliscript_reader") continue
                for (value in parsed.getQueryParameters(name)) {
                    builder.appendQueryParameter(name, value)
                }
            }
            builder.build().toString()
        }.getOrDefault(trimmed)
    }

    private fun resolveExternalVideoId(clip: VideoClip, cleanUrl: String): String {
        val episode = extractBiliEpisode(clip.bvid, cleanUrl)
        if (episode != null) return "ep${episode.second}"
        val bvid = extractBvid(clip.bvid, cleanUrl)
        if (bvid.isNotEmpty()) return bvid
        if (clip.bvid.isNotBlank()) return clip.bvid.trim()
        if (clip.aid > 0L) return "av${clip.aid}"
        return ""
    }

    private fun extractBiliEpisode(rawId: String, cleanUrl: String): Pair<String, String>? {
        val prefixed = BILI_PREFIXED_EP_REGEX.matchEntire(rawId.trim())
        if (prefixed != null) {
            val ns = prefixed.groupValues[1].lowercase(Locale.ROOT)
            val kind = if (ns == "bangumi" || ns == "pgc") "bangumi" else "cheese"
            return kind to prefixed.groupValues[2]
        }
        val path = runCatching { Uri.parse(cleanUrl).path.orEmpty() }.getOrDefault("")
        val pathMatch = BILI_PLAY_EP_PATH_REGEX.matchEntire(path)
        if (pathMatch != null) {
            val kind = if (pathMatch.groupValues[1].lowercase(Locale.ROOT) == "bangumi") "bangumi" else "cheese"
            return kind to pathMatch.groupValues[2]
        }
        return null
    }

    private fun extractBvid(rawId: String, cleanUrl: String): String {
        val trimmed = rawId.trim()
        if (trimmed.startsWith("BV") && trimmed.length >= 10) return trimmed
        BILI_VIDEO_BV_REGEX.find(cleanUrl)?.groupValues?.getOrNull(1)?.let { return it }
        return ""
    }

    private fun resolvePageIndex(clip: VideoClip, cleanUrl: String): Int {
        if (clip.pageIndex > 1) return clip.pageIndex
        val fromUrl = BILI_PAGE_PARAM_REGEX.find(cleanUrl)?.groupValues?.getOrNull(1)?.toIntOrNull()
        return if (fromUrl != null && fromUrl > 0) fromUrl else 1
    }

    private fun shouldShowHours(
        clip: VideoClip,
        overview: OverviewAnalysisModel?,
        cues: List<SubtitleCue>
    ): Boolean {
        val maxCue = cues.maxOfOrNull { maxOf(it.from, it.to) } ?: 0.0
        val maxChapter = overview?.chapters?.maxOfOrNull { maxOf(it.timeSec, it.toSec ?: 0.0) } ?: 0.0
        val maxTime = maxOf(clip.durationSec, maxCue, maxChapter)
        return maxTime.isFinite() && maxTime >= HOUR_SECONDS
    }

    private fun formatClock(seconds: Double, withHours: Boolean): String =
        SubtitleExporter.formatTxtClock(seconds, withHours)

    private fun parseNativeChapters(array: JSONArray?): List<OverviewChapter> {
        if (array == null) return emptyList()
        return buildList(array.length()) {
            for (i in 0 until array.length()) {
                val obj = array.optJSONObject(i) ?: continue
                val title = obj.optString("title", "").trim()
                if (title.isNotEmpty()) {
                    add(OverviewChapter.fromJson(obj))
                }
            }
        }
    }

    private fun formatChaptersMarkdown(
        overviewChapters: List<OverviewChapter>,
        nativeChapters: List<OverviewChapter>,
        withHours: Boolean
    ): String {
        val aiItems = overviewChapters.filter { it.title.isNotBlank() }
        if (aiItems.isNotEmpty()) {
            return aiItems.joinToString("\n") { chapter ->
                val stamp = formatClock(chapter.timeSec, withHours)
                val title = chapter.title.trim()
                val summary = chapter.summary.trim()
                if (summary.isNotEmpty()) "- `$stamp` **$title**：$summary" else "- `$stamp` **$title**"
            }
        }
        if (nativeChapters.isEmpty()) return ""
        return nativeChapters.joinToString("\n") { chapter ->
            "- `${formatClock(chapter.timeSec, withHours)}` ${chapter.title.trim()}"
        }
    }

    private fun formatQuotesMarkdown(
        quotes: List<OverviewQuote>,
        withHours: Boolean
    ): String {
        val valid = quotes.filter { it.content.isNotBlank() }
        if (valid.isEmpty()) return ""
        return valid.joinToString("\n\n") { quote ->
            val content = quote.content.trim()
            val time = quote.timeSec
            if (time != null && time.isFinite() && time >= 0.0) {
                "> `${formatClock(time, withHours)}` $content"
            } else {
                "> $content"
            }
        }
    }

    private fun formatHighlightsMarkdown(
        highlights: List<HighlightItem>,
        withHours: Boolean
    ): String {
        if (highlights.isEmpty()) return ""
        return highlights.mapNotNull { item ->
            val text = item.text.trim()
            if (text.isEmpty()) return@mapNotNull null
            val from = item.from
            if (from != null && from.isFinite() && from >= 0.0) {
                "- `${formatClock(from, withHours)}` $text"
            } else {
                "- $text"
            }
        }.joinToString("\n")
    }

    private fun formatCombinedNotesMarkdown(
        noteDraft: String,
        highlights: List<HighlightItem>,
        withHours: Boolean
    ): String {
        val draftPart = normalizeLineEndings(noteDraft).trim()
        val highlightsPart = formatHighlightsMarkdown(highlights, withHours)
        return when {
            draftPart.isNotEmpty() && highlightsPart.isNotEmpty() -> "$draftPart\n\n$highlightsPart"
            draftPart.isNotEmpty() -> draftPart
            else -> highlightsPart
        }
    }

    private fun formatSubtitlesMarkdown(
        cues: List<SubtitleCue>,
        secondaryCues: List<SubtitleCue>,
        bilingualDisplayOrder: String,
        withHours: Boolean
    ): String {
        if (cues.isEmpty()) return ""
        val translationFirst = bilingualDisplayOrder == "translation-first"
        val hasSecondary = secondaryCues.any { it.content.isNotBlank() }
        return cues.mapIndexedNotNull { index, cue ->
            val text = cue.content.trim()
            if (text.isEmpty()) return@mapIndexedNotNull null
            val secondary = if (hasSecondary) {
                SubtitleExporter.resolveSecondaryLine(index, cue, cues, secondaryCues)
            } else {
                ""
            }
            val top = if (secondary.isNotEmpty() && translationFirst) secondary else text
            val bottom = if (secondary.isNotEmpty() && translationFirst) text else secondary
            val firstLine = "`${formatClock(cue.from, withHours)}` $top"
            if (secondary.isNotEmpty()) "$firstLine\n  $bottom" else firstLine
        }.joinToString("\n")
    }

    private fun findFrontmatterEndLine(lines: List<String>): Int {
        if (lines.size < 3 || lines[0].trim() != "---") return -1
        for (i in 1 until lines.size) {
            val trimmed = lines[i].trim()
            if (trimmed == "---" || trimmed == "...") return i
        }
        return -1
    }

    private fun scanMarkdownBodyLines(
        lines: List<String>,
        visitor: (line: String, index: Int, inBody: Boolean) -> Unit
    ) {
        val frontmatterEnd = findFrontmatterEndLine(lines)
        var activeFenceChar = '\u0000'
        var activeFenceLength = 0

        lines.forEachIndexed { index, line ->
            if (frontmatterEnd != -1 && index <= frontmatterEnd) {
                visitor(line, index, false)
                return@forEachIndexed
            }

            if (activeFenceChar != '\u0000') {
                val closeMatch = FENCE_OPEN_REGEX.find(line)
                val closeFence = closeMatch?.groupValues?.getOrNull(1).orEmpty()
                if (closeMatch != null &&
                    closeFence.isNotEmpty() &&
                    closeFence[0] == activeFenceChar &&
                    closeFence.length >= activeFenceLength &&
                    line.substring(closeMatch.range.last + 1).trim().isEmpty()
                ) {
                    activeFenceChar = '\u0000'
                    activeFenceLength = 0
                }
                visitor(line, index, false)
                return@forEachIndexed
            }

            val openMatch = FENCE_OPEN_REGEX.find(line)
            val openFence = openMatch?.groupValues?.getOrNull(1).orEmpty()
            if (openFence.isNotEmpty()) {
                activeFenceChar = openFence[0]
                activeFenceLength = openFence.length
                visitor(line, index, false)
                return@forEachIndexed
            }

            visitor(line, index, true)
        }
    }

    private fun findMatchingDelimiter(
        text: String,
        openIndex: Int,
        openChar: Char,
        closeChar: Char
    ): Int {
        var depth = 0
        var i = openIndex
        while (i < text.length) {
            val ch = text[i]
            if (ch == '\\') {
                i += 2
                continue
            }
            if (ch == openChar) {
                depth += 1
            } else if (ch == closeChar) {
                depth -= 1
                if (depth == 0) return i
            }
            i += 1
        }
        return -1
    }

    private fun findClosingBackticks(text: String, startIndex: Int, tickCount: Int): Int {
        var i = startIndex
        while (i < text.length) {
            if (text[i] != '`') {
                i += 1
                continue
            }
            var runEnd = i
            while (runEnd < text.length && text[runEnd] == '`') {
                runEnd += 1
            }
            if (runEnd - i == tickCount) return runEnd
            i = runEnd
        }
        return -1
    }

    private fun linkifyInlineMarkdownLine(line: String, clip: VideoClip): String {
        val out = StringBuilder(line.length + 32)
        var cursor = 0

        val prefixMatch = LINE_PREFIX_CLOCK_CODE_REGEX.find(line)
        if (prefixMatch != null) {
            val clock = prefixMatch.groupValues[2]
            val seconds = parseClockSeconds(clock)
            if (seconds != null) {
                val deepLink = buildNoteTimestampDeepLink(seconds, clip)
                if (deepLink.isNotEmpty()) {
                    out.append(prefixMatch.groupValues[1])
                    out.append('[').append(clock).append("](").append(deepLink).append(')')
                    cursor = prefixMatch.range.last + 1
                }
            }
        }

        val len = line.length
        var i = cursor
        while (i < len) {
            val ch = line[i]

            if (ch == '`') {
                var tickEnd = i
                while (tickEnd < len && line[tickEnd] == '`') tickEnd += 1
                val tickCount = tickEnd - i
                val closeEnd = findClosingBackticks(line, tickEnd, tickCount)
                if (closeEnd != -1) {
                    out.append(line, i, closeEnd)
                    i = closeEnd
                } else {
                    out.append(line, i, tickEnd)
                    i = tickEnd
                }
                continue
            }

            if (ch == '!' && i + 1 < len && line[i + 1] == '[') {
                val closeBracket = findMatchingDelimiter(line, i + 1, '[', ']')
                if (closeBracket != -1 && closeBracket + 1 < len && line[closeBracket + 1] == '(') {
                    val closeParen = findMatchingDelimiter(line, closeBracket + 1, '(', ')')
                    if (closeParen != -1) {
                        out.append(line, i, closeParen + 1)
                        i = closeParen + 1
                        continue
                    }
                }
                out.append("![")
                i += 2
                continue
            }

            if (ch == '[') {
                val closeBracket = findMatchingDelimiter(line, i, '[', ']')
                if (closeBracket != -1) {
                    val nextChar = if (closeBracket + 1 < len) line[closeBracket + 1] else '\u0000'
                    if (nextChar == '(') {
                        val closeParen = findMatchingDelimiter(line, closeBracket + 1, '(', ')')
                        if (closeParen != -1) {
                            out.append(line, i, closeParen + 1)
                            i = closeParen + 1
                            continue
                        }
                    }
                    if (nextChar == '[') {
                        val closeRef = findMatchingDelimiter(line, closeBracket + 1, '[', ']')
                        if (closeRef != -1) {
                            out.append(line, i, closeRef + 1)
                            i = closeRef + 1
                            continue
                        }
                    }
                    val inner = line.substring(i + 1, closeBracket)
                    if (CLOCK_TOKEN_REGEX.matches(inner)) {
                        val seconds = parseClockSeconds(inner)
                        if (seconds != null) {
                            val deepLink = buildNoteTimestampDeepLink(seconds, clip)
                            if (deepLink.isNotEmpty()) {
                                out.append('[').append(inner).append("](").append(deepLink).append(')')
                                i = closeBracket + 1
                                continue
                            }
                        }
                    }
                }
                out.append('[')
                i += 1
                continue
            }

            out.append(ch)
            i += 1
        }
        return out.toString()
    }

    private fun formatLocalDate(nowMillis: Long, timeZone: TimeZone): String {
        val formatter = SimpleDateFormat("yyyy-MM-dd", Locale.US).apply {
            this.timeZone = timeZone
        }
        return formatter.format(Date(nowMillis))
    }
}
