package com.biliscript.android.ui.widgets

import androidx.compose.runtime.Immutable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull
import kotlin.math.floor

internal enum class NativeWidgetKind {
    CLIPS,
    QUIZ,
    CARDS;

    fun wireName(): String = when (this) {
        CLIPS -> "clips"
        QUIZ -> "quiz"
        CARDS -> "cards"
    }

    fun fenceName(): String = when (this) {
        CLIPS -> "biliscript-clips"
        QUIZ -> "biliscript-quiz"
        CARDS -> "biliscript-cards"
    }

    fun displayLabel(): String = when (this) {
        CLIPS -> "精选片段"
        QUIZ -> "互动测验"
        CARDS -> "知识闪卡"
    }

    companion object {
        fun fromFenceLanguage(language: String): NativeWidgetKind? = when (language.trim().lowercase()) {
            "biliscript-clips" -> CLIPS
            "biliscript-quiz" -> QUIZ
            "biliscript-cards" -> CARDS
            else -> null
        }
    }
}

internal const val MIN_AB_LOOP_SPAN_SECONDS: Double = 1.0
internal const val MAX_CLIPS: Int = 30
internal const val MAX_QUIZ_QUESTIONS: Int = 20
internal const val MAX_QUIZ_OPTIONS: Int = 8
internal const val MAX_CARDS: Int = 50
internal const val MAX_FALLBACK_LINES: Int = 24
internal const val ANKI_TSV_MIME_TYPE: String = "text/tab-separated-values"

@Immutable
internal data class NativeClipItem(
    val id: String,
    val title: String,
    val summary: String,
    val from: Double,
    val to: Double
)

@Immutable
internal data class NativeClipsData(
    val title: String? = null,
    val highlight: String? = null,
    val clips: List<NativeClipItem>
)

@Immutable
internal data class NativeQuizQuestion(
    val id: String,
    val type: String,
    val question: String,
    val options: List<String>,
    val answer: List<Int>,
    val explanation: String,
    val timestamp: Double? = null
)

@Immutable
internal data class NativeQuizData(
    val title: String? = null,
    val questions: List<NativeQuizQuestion>
)

@Immutable
internal data class NativeFlashCard(
    val id: String,
    val front: String,
    val back: String,
    val timestamp: Double? = null,
    val tags: List<String> = emptyList()
)

@Immutable
internal data class NativeCardsData(
    val title: String? = null,
    val deck: String? = null,
    val cards: List<NativeFlashCard>
)

@Immutable
internal sealed interface NativeWidgetPayload {
    @Immutable
    data class Clips(val data: NativeClipsData) : NativeWidgetPayload

    @Immutable
    data class Quiz(val data: NativeQuizData) : NativeWidgetPayload

    @Immutable
    data class Cards(val data: NativeCardsData) : NativeWidgetPayload
}

@Immutable
internal sealed interface NativeWidgetParseResult {
    @Immutable
    data class Ready(
        val kind: NativeWidgetKind,
        val payload: NativeWidgetPayload,
        val repaired: Boolean
    ) : NativeWidgetParseResult

    @Immutable
    data class Streaming(
        val kind: NativeWidgetKind,
        val rawText: String,
        val partialPayload: NativeWidgetPayload? = null
    ) : NativeWidgetParseResult

    @Immutable
    data class Invalid(
        val kind: NativeWidgetKind,
        val rawText: String,
        val fallbackLines: List<String>
    ) : NativeWidgetParseResult
}

internal data class TolerantJsonResult(
    val ok: Boolean,
    val value: JsonElement? = null,
    val repaired: Boolean = false
)

private val STRICT_JSON = Json {
    isLenient = false
}

private val WHITESPACE_REGEX = Regex("\\s+")
private val FENCE_PREFIX_REGEX = Regex("^```[a-z0-9_-]*\\s*", RegexOption.IGNORE_CASE)
private val FENCE_SUFFIX_REGEX = Regex("```\\s*$", RegexOption.IGNORE_CASE)
private val TRAILING_COMMA_BEFORE_CLOSE_REGEX = Regex(",(\\s*[}\\]])")
private val TRAILING_COMMA_END_REGEX = Regex(",\\s*$")
private val TRAILING_DANGLING_KEY_COLON_REGEX = Regex(",\\s*\"[^\"]*\"\\s*:\\s*$")
private val TRAILING_DANGLING_KEY_REGEX = Regex(",\\s*\"[^\"]*$")
private val TRAILING_COLON_END_REGEX = Regex(":\\s*$")
private val RANGE_SPLIT_REGEX = Regex("\\s*(?:-|–|—|~|～|至|到)\\s*")
private val PURE_NUMBER_REGEX = Regex("^\\d+(?:\\.\\d+)?$")
private val CLOCK_TIMESTAMP_REGEX = Regex("^(\\d{1,3}:\\d{2}(?::\\d{2})?)(\\.\\d+)?$")
private val DIGITS_ONLY_REGEX = Regex("^\\d+$")
private val LETTER_LIST_REGEX = Regex("^[A-Ha-h](?:[\\s,，、/|&]+[A-Ha-h])*$")
private val PACKED_LETTERS_REGEX = Regex("^[A-Ha-h]{2,8}$")
private val SINGLE_LETTER_REGEX = Regex("[A-Ha-h]")
private val OPTION_PREFIX_REGEX = Regex("^[A-Ha-h][.、:：\\s]+")
private val TAG_SPLIT_REGEX = Regex("[,，\\s]+")
private val FALLBACK_EDGE_PUNCT_REGEX = Regex("^[{}\\[\\],]+|[{}\\[\\],]+$")
private val FALLBACK_KEY_VALUE_REGEX = Regex("^\"([^\"]+)\"\\s*:\\s*")
private val FALLBACK_QUOTED_REGEX = Regex("^\"(.*)\"$")
private val FALLBACK_PUNCT_ONLY_REGEX = Regex("^[\\{\\}\\[\\],:\"]+$")
private val TAB_RUN_REGEX = Regex("\t+")
private val CRLF_REGEX = Regex("\r\n?")
private val ANKI_TAG_SPACE_REGEX = Regex("[\\s\\t\\r\\n]+")
private val ANKI_INVALID_FILE_CHARS_REGEX = Regex("[\\\\/:*?\"<>|\\u0000-\\u001F]+")
private val ANKI_DASH_RUN_REGEX = Regex("-+")
private val ANKI_EDGE_DASH_REGEX = Regex("^-|-$")

internal fun formatPlayerClock(seconds: Double, withHours: Boolean? = null): String {
    val safe = if (seconds.isFinite() && seconds > 0.0) seconds else 0.0
    val total = floor(safe).toLong().coerceAtLeast(0L)
    val useHours = withHours ?: (total >= 3600L)
    val sec = (total % 60L).toString().padStart(2, '0')
    if (!useHours) {
        val min = (total / 60L).toString().padStart(2, '0')
        return "$min:$sec"
    }
    val hour = total / 3600L
    val min = ((total % 3600L) / 60L).toString().padStart(2, '0')
    return "$hour:$min:$sec"
}

internal fun formatClipRangeLabel(from: Double, to: Double): String {
    val safeFrom = if (from.isFinite() && from > 0.0) from else 0.0
    val safeTo = if (to.isFinite() && to > safeFrom) to else safeFrom
    val withHours = safeFrom >= 3600.0 || safeTo >= 3600.0
    return "${formatPlayerClock(safeFrom, withHours)} – ${formatPlayerClock(safeTo, withHours)}"
}

internal fun parseClockSeconds(text: String): Double? {
    val parts = text.trim().split(":")
    if (parts.size != 2 && parts.size != 3) return null
    val nums = parts.map { it.toLongOrNull() ?: return null }
    if (nums.any { it < 0L }) return null
    val three = nums.size == 3
    val hh = if (three) nums[0] else 0L
    val mm = if (three) nums[1] else nums[0]
    val ss = if (three) nums[2] else nums[1]
    if (ss >= 60L) return null
    if (three && (hh >= 24L || mm >= 60L)) return null
    return (hh * 3600L + mm * 60L + ss).toDouble()
}

internal fun parsePlayerTimestamp(value: JsonElement?): Double? {
    val prim = value as? JsonPrimitive ?: return null
    if (prim is JsonNull) return null
    if (!prim.isString) {
        val num = prim.doubleOrNull ?: return null
        return if (num.isFinite() && num >= 0.0) num else null
    }
    return parsePlayerTimestampString(prim.content)
}

internal fun parsePlayerTimestampString(raw: String): Double? {
    val trimmed = raw.trim()
    if (trimmed.isEmpty()) return null
    if (PURE_NUMBER_REGEX.matches(trimmed)) {
        val parsed = trimmed.toDoubleOrNull() ?: return null
        return if (parsed.isFinite() && parsed >= 0.0) parsed else null
    }
    val match = CLOCK_TIMESTAMP_REGEX.matchEntire(trimmed) ?: return null
    val base = parseClockSeconds(match.groupValues[1]) ?: return null
    val fracStr = match.groupValues[2]
    val frac = if (fracStr.isNotEmpty()) ("0$fracStr").toDoubleOrNull() ?: return null else 0.0
    return if (frac.isFinite()) base + frac else null
}

private fun JsonObject.firstNonNull(vararg keys: String): JsonElement? {
    for (key in keys) {
        val value = this[key]
        if (value != null && value !is JsonNull) return value
    }
    return null
}

private fun cleanSingleLine(element: JsonElement?, maxChars: Int): String {
    val prim = element as? JsonPrimitive ?: return ""
    if (prim is JsonNull) return ""
    if (!prim.isString && prim.booleanOrNull != null) return ""
    return prim.content.replace(WHITESPACE_REGEX, " ").trim().take(maxChars)
}

private fun cleanMultiline(element: JsonElement?, maxChars: Int): String {
    val prim = element as? JsonPrimitive ?: return ""
    if (prim is JsonNull) return ""
    if (!prim.isString && prim.booleanOrNull != null) return ""
    return prim.content.replace(CRLF_REGEX, "\n").trim().take(maxChars)
}

private fun escapeNewlinesInsideJsonStrings(source: String): String {
    val out = StringBuilder(source.length)
    var inString = false
    var i = 0
    while (i < source.length) {
        val ch = source[i]
        if (inString) {
            if (ch == '\\') {
                if (i + 1 < source.length) {
                    out.append(ch).append(source[i + 1])
                    i += 2
                    continue
                }
            }
            if (ch == '"') {
                inString = false
                out.append(ch)
                i += 1
                continue
            }
            if (ch == '\n') {
                out.append("\\n")
                i += 1
                continue
            }
            if (ch == '\r') {
                i += 1
                continue
            }
            if (ch == '\t') {
                out.append("\\t")
                i += 1
                continue
            }
            out.append(ch)
            i += 1
            continue
        }
        if (ch == '"') {
            inString = true
        }
        out.append(ch)
        i += 1
    }
    return out.toString()
}

private fun stripTrailingIncompleteFragment(text: String): String {
    var working = text.trimEnd()
    working = working.replace(TRAILING_COMMA_END_REGEX, "")
    working = working.replace(TRAILING_DANGLING_KEY_COLON_REGEX, "")
    working = working.replace(TRAILING_DANGLING_KEY_REGEX, "")
    working = working.replace(TRAILING_COLON_END_REGEX, ": null")
    return working
}

private fun normalizeSmartQuotes(text: String): String = text
    .replace('\u201c', '"')
    .replace('\u201d', '"')
    .replace('\u2018', '\'')
    .replace('\u2019', '\'')

private fun repairTruncatedJson(source: String): String {
    var inString = false
    var danglingEscape = false
    val stack = ArrayDeque<Char>()
    var i = 0
    while (i < source.length) {
        val ch = source[i]
        if (inString) {
            if (ch == '\\') {
                if (i + 1 >= source.length) {
                    danglingEscape = true
                    break
                }
                i += 2
                continue
            } else if (ch == '"') {
                inString = false
            }
        } else if (ch == '"') {
            inString = true
        } else if (ch == '[' || ch == '{') {
            stack.addLast(ch)
        } else if (ch == ']' || ch == '}') {
            if (stack.isNotEmpty()) stack.removeLast()
        }
        i += 1
    }
    var repaired = source
    if (danglingEscape && repaired.isNotEmpty()) {
        repaired = repaired.dropLast(1)
    }
    if (inString) {
        repaired += '"'
    }
    repaired = repaired.replace(TRAILING_COMMA_END_REGEX, "")
    val sb = StringBuilder(repaired)
    while (stack.isNotEmpty()) {
        sb.append(if (stack.removeLast() == '[') ']' else '}')
    }
    return sb.toString()
}

private fun extractBalancedSlices(cleaned: String): List<String> {
    val candidates = mutableListOf<String>()
    val firstObj = cleaned.indexOf('{')
    val firstArr = cleaned.indexOf('[')
    val start: Int
    val closeChar: Char
    if (firstObj != -1 && (firstArr == -1 || firstObj < firstArr)) {
        start = firstObj
        closeChar = '}'
    } else if (firstArr != -1) {
        start = firstArr
        closeChar = ']'
    } else {
        start = -1
        closeChar = '}'
    }
    if (start == 0) {
        candidates.add(cleaned)
    }
    if (start != -1) {
        val slicedFromStart = cleaned.substring(start)
        val lastClose = slicedFromStart.lastIndexOf(closeChar)
        if (lastClose > 0) {
            val closedSlice = slicedFromStart.substring(0, lastClose + 1)
            if (closedSlice !in candidates) candidates.add(closedSlice)
        }
        if (slicedFromStart !in candidates) {
            candidates.add(slicedFromStart)
        }
    } else if (cleaned.isNotEmpty()) {
        candidates.add(cleaned)
    }
    return candidates
}

internal fun parseTolerantNativeJson(raw: String): TolerantJsonResult {
    var cleaned = raw.removePrefix("\uFEFF").trim()
    if (cleaned.isEmpty()) {
        return TolerantJsonResult(ok = false)
    }
    if (cleaned.startsWith("```")) {
        cleaned = cleaned
            .replace(FENCE_PREFIX_REGEX, "")
            .replace(FENCE_SUFFIX_REGEX, "")
            .trim()
    }
    runCatching { STRICT_JSON.parseToJsonElement(cleaned) }.getOrNull()?.let { parsed ->
        return TolerantJsonResult(ok = true, value = parsed, repaired = false)
    }

    val candidates = extractBalancedSlices(cleaned)
    for (candidate in candidates) {
        val escaped = escapeNewlinesInsideJsonStrings(candidate)
        val variants = listOf(
            candidate,
            escaped,
            normalizeSmartQuotes(escaped)
        )
        for (variant in variants) {
            val noTrailingComma = variant.replace(TRAILING_COMMA_BEFORE_CLOSE_REGEX, "$1")
            runCatching { STRICT_JSON.parseToJsonElement(noTrailingComma) }.getOrNull()?.let { parsed ->
                return TolerantJsonResult(ok = true, value = parsed, repaired = true)
            }
            val trimmedTail = stripTrailingIncompleteFragment(noTrailingComma)
            val repaired = repairTruncatedJson(trimmedTail).replace(TRAILING_COMMA_BEFORE_CLOSE_REGEX, "$1")
            runCatching { STRICT_JSON.parseToJsonElement(repaired) }.getOrNull()?.let { parsed ->
                return TolerantJsonResult(ok = true, value = parsed, repaired = true)
            }
        }
    }
    return TolerantJsonResult(ok = false)
}

private fun parseClipRangeField(raw: JsonElement?): Pair<Double, Double>? {
    if (raw is JsonArray && raw.size >= 2) {
        val from = parsePlayerTimestamp(raw[0])
        val to = parsePlayerTimestamp(raw[1])
        if (from != null && to != null) return from to to
        return null
    }
    if (raw is JsonPrimitive && raw.isString) {
        val parts = raw.content.split(RANGE_SPLIT_REGEX)
        if (parts.size == 2) {
            val from = parsePlayerTimestampString(parts[0])
            val to = parsePlayerTimestampString(parts[1])
            if (from != null && to != null) return from to to
        }
    }
    return null
}

private fun normalizeClipsData(value: JsonElement): NativeClipsData? {
    val root = value as? JsonObject
    val rawList = (value as? JsonArray)
        ?: root?.firstNonNull("clips", "items", "segments", "highlights") as? JsonArray
        ?: return null
    val clips = mutableListOf<NativeClipItem>()
    for (entry in rawList) {
        if (clips.size >= MAX_CLIPS) break
        val obj = entry as? JsonObject ?: continue
        val title = cleanSingleLine(obj.firstNonNull("title", "label", "name", "heading"), 120)
        if (title.isEmpty()) continue
        val rangeFallback = parseClipRangeField(obj.firstNonNull("range", "timeRange", "time", "timestamp"))
        val from = parsePlayerTimestamp(obj.firstNonNull("from", "start", "startTime", "startSeconds"))
            ?: rangeFallback?.first
            ?: continue
        val to = parsePlayerTimestamp(obj.firstNonNull("to", "end", "endTime", "endSeconds"))
            ?: rangeFallback?.second
            ?: continue
        if (to - from < MIN_AB_LOOP_SPAN_SECONDS) continue
        val summary = cleanSingleLine(
            obj.firstNonNull("summary", "description", "reason", "note", "desc"),
            400
        )
        val id = cleanSingleLine(obj["id"], 48).ifEmpty { "clip-${clips.size + 1}" }
        clips.add(NativeClipItem(id = id, title = title, summary = summary, from = from, to = to))
    }
    if (clips.isEmpty()) return null
    val title = root?.let { cleanSingleLine(it.firstNonNull("title", "name"), 80) }?.ifEmpty { null }
    val highlight = root?.let { cleanSingleLine(it.firstNonNull("highlight", "recommended", "pick"), 200) }?.ifEmpty { null }
    return NativeClipsData(title = title, highlight = highlight, clips = clips)
}

private fun normalizeOptionText(raw: JsonElement): String {
    if (raw is JsonPrimitive && raw !is JsonNull) {
        return cleanSingleLine(raw, 240)
    }
    if (raw is JsonObject) {
        return cleanSingleLine(raw.firstNonNull("text", "label", "content", "value"), 240)
    }
    return ""
}

private fun parseSingleAnswerToken(token: JsonElement, options: List<String>): List<Int> {
    val prim = token as? JsonPrimitive ?: return emptyList()
    if (prim is JsonNull) return emptyList()
    if (!prim.isString) {
        val idx = prim.intOrNull ?: return emptyList()
        return if (idx in options.indices) listOf(idx) else emptyList()
    }
    val trimmed = prim.content.trim()
    if (trimmed.isEmpty()) return emptyList()
    if (DIGITS_ONLY_REGEX.matches(trimmed)) {
        val idx = trimmed.toIntOrNull() ?: return emptyList()
        return if (idx in options.indices) listOf(idx) else emptyList()
    }
    val exactIdx = options.indexOfFirst { it.equals(trimmed, ignoreCase = true) }
    if (exactIdx >= 0) return listOf(exactIdx)

    val letters: List<String>? = when {
        LETTER_LIST_REGEX.matches(trimmed) -> SINGLE_LETTER_REGEX.findAll(trimmed).map { it.value }.toList()
        PACKED_LETTERS_REGEX.matches(trimmed) -> trimmed.map { it.toString() }
        else -> null
    }
    if (letters != null) {
        val out = mutableListOf<Int>()
        for (ch in letters) {
            val idx = ch.uppercase()[0].code - 'A'.code
            if (idx in options.indices) out.add(idx)
        }
        return out
    }
    val prefixedIdx = options.indexOfFirst { opt ->
        opt.replace(OPTION_PREFIX_REGEX, "").trim().equals(trimmed, ignoreCase = true)
    }
    return if (prefixedIdx >= 0) listOf(prefixedIdx) else emptyList()
}

private fun normalizeQuizAnswers(rawAnswer: JsonElement?, options: List<String>): List<Int> {
    if (rawAnswer == null || rawAnswer is JsonNull) return emptyList()
    val list = if (rawAnswer is JsonArray) rawAnswer.toList() else listOf(rawAnswer)
    val unique = LinkedHashSet<Int>()
    for (item in list) {
        for (idx in parseSingleAnswerToken(item, options)) {
            unique.add(idx)
        }
    }
    return unique.sorted()
}

private fun normalizeQuizData(value: JsonElement): NativeQuizData? {
    val root = value as? JsonObject
    val rawList = (value as? JsonArray)
        ?: root?.firstNonNull("questions", "items", "quiz", "quizzes") as? JsonArray
        ?: return null
    val questions = mutableListOf<NativeQuizQuestion>()
    for (entry in rawList) {
        if (questions.size >= MAX_QUIZ_QUESTIONS) break
        val obj = entry as? JsonObject ?: continue
        val question = cleanMultiline(obj.firstNonNull("question", "prompt", "stem", "title"), 400)
        if (question.isEmpty()) continue
        val rawOptions = obj.firstNonNull("options", "choices") as? JsonArray ?: continue
        val options = rawOptions
            .map(::normalizeOptionText)
            .filter { it.isNotEmpty() }
            .take(MAX_QUIZ_OPTIONS)
        if (options.size < 2) continue
        val rawAnswer = obj.firstNonNull(
            "answer",
            "answers",
            "correct",
            "correctIndex",
            "correctIndices",
            "correctAnswer"
        )
        val answer = normalizeQuizAnswers(rawAnswer, options)
        if (answer.isEmpty()) continue
        val rawType = cleanSingleLine(obj["type"], 24).lowercase()
        val type = if (answer.size > 1 || rawType == "multi" || rawType == "multiple" || rawType == "checkbox") {
            "multi"
        } else {
            "single"
        }
        val explanation = cleanMultiline(
            obj.firstNonNull("explanation", "analysis", "reason", "rationale"),
            600
        )
        val timestamp = parsePlayerTimestamp(
            obj.firstNonNull("timestamp", "time", "at", "seconds", "sourceTime", "from")
        )
        val id = cleanSingleLine(obj["id"], 48).ifEmpty { "quiz-${questions.size + 1}" }
        questions.add(
            NativeQuizQuestion(
                id = id,
                type = type,
                question = question,
                options = options,
                answer = answer,
                explanation = explanation,
                timestamp = timestamp
            )
        )
    }
    if (questions.isEmpty()) return null
    val title = root?.let { cleanSingleLine(it.firstNonNull("title", "name"), 80) }?.ifEmpty { null }
    return NativeQuizData(title = title, questions = questions)
}

private fun normalizeCardTags(rawTags: JsonElement?, rawTag: JsonElement?): List<String> {
    val source = mutableListOf<String>()
    when (rawTags) {
        is JsonArray -> {
            for (item in rawTags) {
                val prim = item as? JsonPrimitive
                if (prim != null && prim.isString) {
                    source.addAll(prim.content.split(TAG_SPLIT_REGEX))
                }
            }
        }
        is JsonPrimitive -> {
            if (rawTags.isString) {
                source.addAll(rawTags.content.split(TAG_SPLIT_REGEX))
            }
        }
        else -> Unit
    }
    if (rawTag is JsonPrimitive && rawTag.isString) {
        source.addAll(rawTag.content.split(TAG_SPLIT_REGEX))
    }
    val out = mutableListOf<String>()
    val seen = HashSet<String>()
    for (token in source) {
        val cleaned = token.trim().replace(WHITESPACE_REGEX, "_").take(40)
        if (cleaned.isEmpty()) continue
        val lower = cleaned.lowercase()
        if (!seen.add(lower)) continue
        out.add(cleaned)
        if (out.size >= 8) break
    }
    return out
}

private fun normalizeCardsData(value: JsonElement): NativeCardsData? {
    val root = value as? JsonObject
    val rawList = (value as? JsonArray)
        ?: root?.firstNonNull("cards", "items", "flashcards") as? JsonArray
        ?: return null
    val cards = mutableListOf<NativeFlashCard>()
    for (entry in rawList) {
        if (cards.size >= MAX_CARDS) break
        val obj = entry as? JsonObject ?: continue
        val front = cleanMultiline(obj.firstNonNull("front", "question", "q", "term"), 500)
        val back = cleanMultiline(obj.firstNonNull("back", "answer", "a", "definition"), 1200)
        if (front.isEmpty() || back.isEmpty()) continue
        val timestamp = parsePlayerTimestamp(
            obj.firstNonNull("timestamp", "time", "at", "seconds", "from")
        )
        val tags = normalizeCardTags(obj["tags"], obj["tag"])
        val id = cleanSingleLine(obj["id"], 48).ifEmpty { "card-${cards.size + 1}" }
        cards.add(
            NativeFlashCard(
                id = id,
                front = front,
                back = back,
                timestamp = timestamp,
                tags = tags
            )
        )
    }
    if (cards.isEmpty()) return null
    val title = root?.let { cleanSingleLine(it.firstNonNull("title", "name"), 80) }?.ifEmpty { null }
    val deck = root?.let { cleanSingleLine(it["deck"], 80) }?.ifEmpty { null }
    return NativeCardsData(title = title, deck = deck, cards = cards)
}

private fun collectFallbackFromElement(value: JsonElement, out: MutableList<String>) {
    if (out.size >= MAX_FALLBACK_LINES || value is JsonNull) return
    when (value) {
        is JsonPrimitive -> {
            val text = value.content.replace(WHITESPACE_REGEX, " ").trim().take(240)
            if (text.isNotEmpty()) out.add(text)
        }
        is JsonArray -> {
            for (item in value) {
                if (out.size >= MAX_FALLBACK_LINES) break
                if (item is JsonObject) {
                    val parts = mutableListOf<String>()
                    for ((k, v) in item) {
                        if (v is JsonPrimitive && v !is JsonNull && (v.isString || v.booleanOrNull == null)) {
                            val clean = v.content.replace(WHITESPACE_REGEX, " ").trim().take(140)
                            if (clean.isNotEmpty()) parts.add("$k: $clean")
                        }
                    }
                    if (parts.isNotEmpty()) out.add(parts.joinToString(" · "))
                } else {
                    collectFallbackFromElement(item, out)
                }
            }
        }
        is JsonObject -> {
            for ((key, valElem) in value) {
                if (out.size >= MAX_FALLBACK_LINES) break
                if (valElem is JsonArray || valElem is JsonObject) {
                    collectFallbackFromElement(valElem, out)
                } else if (valElem is JsonPrimitive && valElem !is JsonNull && (valElem.isString || valElem.booleanOrNull == null)) {
                    val text = valElem.content.replace(WHITESPACE_REGEX, " ").trim().take(200)
                    if (text.isNotEmpty()) out.add("$key: $text")
                }
            }
        }
    }
}

internal fun extractReadableFallbackLines(raw: String, parsedValue: JsonElement? = null): List<String> {
    val lines = mutableListOf<String>()
    if (parsedValue != null) {
        collectFallbackFromElement(parsedValue, lines)
        if (lines.isNotEmpty()) return lines
    }
    for (rawLine in raw.replace(CRLF_REGEX, "\n").split("\n")) {
        if (lines.size >= MAX_FALLBACK_LINES) break
        val stripped = rawLine
            .trim()
            .replace(FALLBACK_EDGE_PUNCT_REGEX, "")
            .replace(FALLBACK_KEY_VALUE_REGEX, "$1: ")
            .replace(FALLBACK_QUOTED_REGEX, "$1")
            .trim()
        if (stripped.isEmpty() || FALLBACK_PUNCT_ONLY_REGEX.matches(stripped)) continue
        lines.add(stripped.take(240))
    }
    return lines
}

private fun normalizePayload(kind: NativeWidgetKind, value: JsonElement): NativeWidgetPayload? = when (kind) {
    NativeWidgetKind.CLIPS -> normalizeClipsData(value)?.let(NativeWidgetPayload::Clips)
    NativeWidgetKind.QUIZ -> normalizeQuizData(value)?.let(NativeWidgetPayload::Quiz)
    NativeWidgetKind.CARDS -> normalizeCardsData(value)?.let(NativeWidgetPayload::Cards)
}

internal fun parseNativeWidgetBlock(
    kind: NativeWidgetKind,
    rawText: String,
    closed: Boolean = true
): NativeWidgetParseResult {
    val parsed = parseTolerantNativeJson(rawText)
    val payload = if (parsed.ok && parsed.value != null) {
        normalizePayload(kind, parsed.value)
    } else {
        null
    }
    if (!closed) {
        return NativeWidgetParseResult.Streaming(
            kind = kind,
            rawText = rawText,
            partialPayload = payload
        )
    }
    if (payload != null) {
        return NativeWidgetParseResult.Ready(
            kind = kind,
            payload = payload,
            repaired = parsed.repaired
        )
    }
    return NativeWidgetParseResult.Invalid(
        kind = kind,
        rawText = rawText,
        fallbackLines = extractReadableFallbackLines(rawText, parsed.value)
    )
}

private fun escapeHtml(text: String): String = text
    .replace("&", "&amp;")
    .replace("<", "&lt;")
    .replace(">", "&gt;")
    .replace("\"", "&quot;")
    .replace("'", "&#39;")

private fun escapeAnkiHtmlField(text: String): String = escapeHtml(text)
    .replace(TAB_RUN_REGEX, " ")
    .replace(CRLF_REGEX, "\n")
    .replace("\n", "<br>")

private fun sanitizeAnkiTag(tag: String): String =
    tag.trim().replace(ANKI_TAG_SPACE_REGEX, "_")

internal fun formatAnkiTsv(
    data: NativeCardsData,
    videoTitle: String? = null,
    defaultTag: String = "BiliScript"
): String {
    // Kept for signature parity with packages/reader/src/ui/native-widget-schema.ts.
    @Suppress("UNUSED_VARIABLE")
    val ignoredTitle = videoTitle
    val cleanedDefaultTag = sanitizeAnkiTag(defaultTag)
    val deckTag = data.deck?.let(::sanitizeAnkiTag).orEmpty()
    val lines = ArrayList<String>(data.cards.size + 3)
    lines.add("#separator:tab")
    lines.add("#html:true")
    lines.add("#tags column:3")
    for (card in data.cards) {
        val frontHtml = escapeAnkiHtmlField(card.front)
        val baseBackHtml = escapeAnkiHtmlField(card.back)
        val backHtml = if (card.timestamp != null) {
            "$baseBackHtml<br><small>[${formatPlayerClock(card.timestamp)}]</small>"
        } else {
            baseBackHtml
        }
        val tagSet = LinkedHashSet<String>()
        if (cleanedDefaultTag.isNotEmpty()) tagSet.add(cleanedDefaultTag)
        if (deckTag.isNotEmpty()) tagSet.add(deckTag)
        for (tag in card.tags) {
            val cleaned = sanitizeAnkiTag(tag)
            if (cleaned.isNotEmpty()) tagSet.add(cleaned)
        }
        lines.add("$frontHtml\t$backHtml\t${tagSet.joinToString(" ")}")
    }
    return lines.joinToString("\n") + "\n"
}

internal fun buildAnkiTsvFilename(
    data: NativeCardsData,
    videoTitle: String? = null
): String {
    val rawBase = (
        data.deck?.takeIf { it.isNotBlank() }
            ?: data.title?.takeIf { it.isNotBlank() }
            ?: videoTitle?.takeIf { it.isNotBlank() }
            ?: "biliscript-cards"
        ).trim()
    val safeBase = rawBase
        .replace(ANKI_INVALID_FILE_CHARS_REGEX, "-")
        .replace(WHITESPACE_REGEX, "-")
        .replace(ANKI_DASH_RUN_REGEX, "-")
        .replace(ANKI_EDGE_DASH_REGEX, "")
        .take(60)
    return "${safeBase.ifEmpty { "biliscript-cards" }}-anki.tsv"
}
