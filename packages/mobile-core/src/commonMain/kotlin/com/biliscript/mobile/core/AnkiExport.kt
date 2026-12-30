package com.biliscript.mobile.core

import com.biliscript.mobile.widgets.NativeCardsData
import kotlin.math.floor
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

private val ankiTabRegex = Regex("""\t+""")
private val ankiCrlfRegex = Regex("""\r\n?""")
private val ankiTagSpaceRegex = Regex("""[\s\t\r\n]+""")
private val ankiInvalidBaseRegex = Regex("""[\\/:*?"<>|\u0000-\u001f]+""")
private val ankiSpaceRegex = Regex("""\s+""")
private val ankiMultiDashRegex = Regex("""-+""")
private val ankiEdgeDashRegex = Regex("""^-|-$""")

private fun escapeHtml(value: String): String =
    value.replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
        .replace("\"", "&quot;")
        .replace("'", "&#39;")

private fun escapeAnkiHtmlField(text: String): String =
    escapeHtml(text)
        .replace(ankiTabRegex, " ")
        .replace(ankiCrlfRegex, "\n")
        .replace("\n", "<br>")

private fun sanitizeAnkiTag(tag: String): String =
    tag.trim().replace(ankiTagSpaceRegex, "_")

private fun formatAnkiClock(seconds: Double): String {
    val safe = if (seconds.isFinite() && seconds > 0.0) seconds else 0.0
    val total = maxOf(0L, floor(safe).toLong())
    val second = total % 60L
    return if (total >= 3600L) {
        val minute = (total % 3600L) / 60L
        "${total / 3600L}:${minute.toString().padStart(2, '0')}:${second.toString().padStart(2, '0')}"
    } else {
        "${(total / 60L).toString().padStart(2, '0')}:${second.toString().padStart(2, '0')}"
    }
}

internal fun buildAnkiExportNative(data: NativeCardsData, videoTitle: String? = null): AnkiExportPayload {
    val deckTag = data.deck?.let(::sanitizeAnkiTag).orEmpty()
    val lines = buildList {
        add("#separator:tab")
        add("#html:true")
        add("#tags column:3")
        for (card in data.cards) {
            val frontHtml = escapeAnkiHtmlField(card.front)
            val baseBackHtml = escapeAnkiHtmlField(card.back)
            val backHtml = if (card.timestamp != null) {
                "$baseBackHtml<br><small>[${formatAnkiClock(card.timestamp)}]</small>"
            } else {
                baseBackHtml
            }
            val tagSet = linkedSetOf("BiliScript")
            if (deckTag.isNotEmpty()) tagSet.add(deckTag)
            for (tag in card.tags) {
                val cleaned = sanitizeAnkiTag(tag)
                if (cleaned.isNotEmpty()) tagSet.add(cleaned)
            }
            add("$frontHtml\t$backHtml\t${tagSet.joinToString(" ")}")
        }
    }
    val rawBase = (data.deck?.takeIf { it.isNotEmpty() }
        ?: data.title?.takeIf { it.isNotEmpty() }
        ?: videoTitle?.takeIf { it.isNotEmpty() }
        ?: "biliscript-cards").trim()
    val safeBase = rawBase
        .replace(ankiInvalidBaseRegex, "-")
        .replace(ankiSpaceRegex, "-")
        .replace(ankiMultiDashRegex, "-")
        .replace(ankiEdgeDashRegex, "")
        .take(60)
        .ifEmpty { "biliscript-cards" }
    return AnkiExportPayload(
        filename = "$safeBase-anki.tsv",
        content = lines.joinToString("\n") + "\n"
    )
}

internal fun buildAnkiExportJson(dataJson: String, videoTitle: String? = null): String {
    val data = MobileWidgetJson.decodeFromString<NativeCardsData>(dataJson)
    val payload = buildAnkiExportNative(data, videoTitle)
    return buildJsonObject {
        put("filename", payload.filename)
        put("content", payload.content)
    }.toString()
}
