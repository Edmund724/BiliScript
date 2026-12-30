package com.biliscript.mobile.core

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

internal const val GITHUB_RELEASES_LIST_API_URL =
    "https://api.github.com/repos/Edmund724/BiliScript/releases?per_page=30"
internal const val GITHUB_RELEASES_PAGE_URL =
    "https://github.com/Edmund724/BiliScript/releases"
internal const val GITHUB_RELEASE_ACCEPT_HEADER = "application/vnd.github+json"
internal const val CNB_RELEASES_URL = "https://cnb.cool/Edmund724/BiliScript/-/releases"

internal data class ParsedSemver(
    val major: Long,
    val minor: Long,
    val patch: Long,
    val prerelease: String
)

internal data class ReleaseCheckCandidate(
    val version: String,
    val tagName: String,
    val title: String,
    val summary: String,
    val publishedDate: String,
    val htmlUrl: String
)

internal sealed class ReleaseCheckResult {
    abstract val retryCode: String?

    data class UpdateStatus(
        val status: String,
        val currentVersion: String,
        val latest: ReleaseCheckCandidate,
        override val retryCode: String? = null
    ) : ReleaseCheckResult()

    data class NoMatchingRelease(
        val currentVersion: String,
        val releasesUrl: String,
        val message: String,
        override val retryCode: String? = null
    ) : ReleaseCheckResult()

    data class Failure(
        val reason: String,
        val statusCode: Int? = null,
        val message: String,
        val releasesUrl: String = GITHUB_RELEASES_PAGE_URL,
        override val retryCode: String? = null
    ) : ReleaseCheckResult()

    fun withRetryCode(code: String?, overrideMessage: String? = null): ReleaseCheckResult = when (this) {
        is UpdateStatus -> copy(retryCode = code)
        is NoMatchingRelease -> copy(retryCode = code, message = overrideMessage ?: message)
        is Failure -> copy(retryCode = code, message = overrideMessage ?: message)
    }

    fun toJson(): String = buildJsonObject {
        when (val result = this@ReleaseCheckResult) {
            is UpdateStatus -> {
                put("ok", true)
                put("status", result.status)
                put("currentVersion", result.currentVersion)
                put("latest", buildJsonObject {
                    put("version", result.latest.version)
                    put("tagName", result.latest.tagName)
                    put("title", result.latest.title)
                    put("summary", result.latest.summary)
                    put("publishedDate", result.latest.publishedDate)
                    put("htmlUrl", result.latest.htmlUrl)
                })
            }
            is NoMatchingRelease -> {
                put("ok", true)
                put("status", "no-matching-release")
                put("currentVersion", result.currentVersion)
                put("releasesUrl", result.releasesUrl)
                put("message", result.message)
            }
            is Failure -> {
                put("ok", false)
                put("reason", result.reason)
                if (result.statusCode != null) put("statusCode", result.statusCode)
                put("message", result.message)
                put("releasesUrl", result.releasesUrl)
            }
        }
        if (retryCode != null) put("retryCode", retryCode)
    }.toString()
}

private val semverRegex = Regex("""^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$""", RegexOption.IGNORE_CASE)
private val digitsOnlyRegex = Regex("""^\d+$""")
private val isoDatePrefixRegex = Regex("""^(\d{4}-\d{2}-\d{2})""")
private val upgradeSectionRegex = Regex("""(?:^|\n)(?:[-*_]{3,}\s*\n+)?#{1,6}\s*(?:升级方式|安装与升级|如何升级)\b[\s\S]*$""", RegexOption.IGNORE_CASE)
private val hrRegex = Regex("""^(?:[-*_]\s*){3,}$""")
private val h1Regex = Regex("""^#\s+""")
private val h2To6Regex = Regex("""^#{2,6}\s+""")
private val listItemRegex = Regex("""^[-*+]\s+(.+)$""")
private val blockquotePrefixRegex = Regex("""^>\s*""")
private val mdImageRegex = Regex("""!\[([^\]]*)\]\([^)]*\)""")
private val mdLinkRegex = Regex("""\[([^\]]+)\]\([^)]*\)""")
private val mdCodeRegex = Regex("""`([^`]+)`""")
private val mdBoldStarRegex = Regex("""\*\*([^*]+)\*\*""")
private val mdBoldUnderRegex = Regex("""__([^_]+)__""")
private val mdStrikeRegex = Regex("""~~([^~]+)~~""")
private val mdItalicRegex = Regex("""\*([^*]+)\*""")
private val spacesRegex = Regex("""\s+""")
private val cnbTagRegex = Regex("""^v\d+\.\d+\.\d+$""")
private const val MAX_RELEASE_SUMMARY_CHARS = 220

internal fun parseSemver(raw: String?): ParsedSemver? {
    val trimmed = raw?.trim() ?: return null
    val match = semverRegex.matchEntire(trimmed) ?: return null
    val major = match.groupValues[1].toLongOrNull() ?: return null
    val minor = match.groupValues[2].toLongOrNull() ?: return null
    val patch = match.groupValues[3].toLongOrNull() ?: return null
    return ParsedSemver(major, minor, patch, match.groupValues[4])
}

private fun comparePrerelease(a: String, b: String): Int {
    if (a == b) return 0
    if (a.isEmpty()) return 1
    if (b.isEmpty()) return -1
    val aParts = a.split('.')
    val bParts = b.split('.')
    val len = maxOf(aParts.size, bParts.size)
    for (i in 0 until len) {
        val left = aParts.getOrNull(i) ?: return -1
        val right = bParts.getOrNull(i) ?: return 1
        if (left == right) continue
        val leftNum = if (digitsOnlyRegex.matches(left)) left.toLongOrNull() else null
        val rightNum = if (digitsOnlyRegex.matches(right)) right.toLongOrNull() else null
        if (leftNum != null && rightNum != null) return if (leftNum > rightNum) 1 else -1
        if (leftNum != null) return -1
        if (rightNum != null) return 1
        return if (left > right) 1 else -1
    }
    return 0
}

internal fun compareSemver(a: String, b: String): Int? {
    val left = parseSemver(a) ?: return null
    val right = parseSemver(b) ?: return null
    if (left.major != right.major) return if (left.major > right.major) 1 else -1
    if (left.minor != right.minor) return if (left.minor > right.minor) 1 else -1
    if (left.patch != right.patch) return if (left.patch > right.patch) 1 else -1
    return comparePrerelease(left.prerelease, right.prerelease)
}

private fun normalizeVersionText(raw: String): String {
    val parsed = parseSemver(raw) ?: return raw.trim().removePrefix("v").removePrefix("V")
    val base = "${parsed.major}.${parsed.minor}.${parsed.patch}"
    return if (parsed.prerelease.isNotEmpty()) "$base-${parsed.prerelease}" else base
}

private fun sanitizeReleaseTitle(rawName: String?, tagName: String, version: String): String {
    val trimmed = rawName?.trim().orEmpty()
    if (trimmed.isEmpty()) return ""
    val prefixRegex = Regex(
        """^(?:${Regex.escape(tagName)}|v?${Regex.escape(version)})\s*(?:[—–:-]|\|)\s*""",
        RegexOption.IGNORE_CASE
    )
    val withoutPrefix = trimmed.replaceFirst(prefixRegex, "").trim()
    if (withoutPrefix.equals(tagName, ignoreCase = true) ||
        withoutPrefix.equals("v$version", ignoreCase = true) ||
        withoutPrefix == version
    ) {
        return ""
    }
    return withoutPrefix
}

private fun stripInlineMarkdown(line: String): String =
    line.replace(mdImageRegex, "$1")
        .replace(mdLinkRegex, "$1")
        .replace(mdCodeRegex, "$1")
        .replace(mdBoldStarRegex, "$1")
        .replace(mdBoldUnderRegex, "$1")
        .replace(mdStrikeRegex, "$1")
        .replace(mdItalicRegex, "$1")
        .replace(spacesRegex, " ")
        .trim()

internal fun extractReleaseSummary(rawBody: String?): String {
    if (rawBody == null) return ""
    val normalized = rawBody.replace("\r\n", "\n").replace(upgradeSectionRegex, "").trim()
    if (normalized.isEmpty()) return ""
    val introParagraphs = mutableListOf<String>()
    val bulletLines = mutableListOf<String>()
    var inIntro = true
    val currentParagraph = mutableListOf<String>()

    fun flushIntro() {
        if (currentParagraph.isEmpty()) return
        val joined = stripInlineMarkdown(currentParagraph.joinToString(" "))
        if (joined.isNotEmpty()) introParagraphs.add(joined)
        currentParagraph.clear()
    }

    for (rawLine in normalized.split('\n')) {
        val trimmed = rawLine.trim()
        if (trimmed.isEmpty()) {
            flushIntro()
            continue
        }
        if (hrRegex.matches(trimmed)) {
            flushIntro()
            if (introParagraphs.isNotEmpty()) inIntro = false
            continue
        }
        if (h1Regex.containsMatchIn(trimmed)) {
            flushIntro()
            continue
        }
        if (h2To6Regex.containsMatchIn(trimmed)) {
            flushIntro()
            inIntro = false
            continue
        }
        val listMatch = listItemRegex.matchEntire(trimmed)
        if (listMatch != null) {
            flushIntro()
            inIntro = false
            val cleaned = stripInlineMarkdown(listMatch.groupValues[1])
            if (cleaned.isNotEmpty() && bulletLines.size < 3) bulletLines.add("• $cleaned")
            continue
        }
        val cleanedLine = stripInlineMarkdown(trimmed.replaceFirst(blockquotePrefixRegex, ""))
        if (cleanedLine.isEmpty()) continue
        if (inIntro && introParagraphs.size < 2) {
            currentParagraph.add(cleanedLine)
        } else if (bulletLines.size < 3 && introParagraphs.isEmpty()) {
            bulletLines.add(cleanedLine)
        }
    }
    flushIntro()

    val combined = (if (introParagraphs.isNotEmpty()) introParagraphs.take(2) else bulletLines)
        .joinToString("\n")
        .trim()
    if (combined.isEmpty()) return ""
    if (combined.length <= MAX_RELEASE_SUMMARY_CHARS) return combined
    return "${combined.substring(0, MAX_RELEASE_SUMMARY_CHARS - 1).trimEnd()}…"
}

private fun JsonObject.strOrNull(key: String): String? =
    (get(key) as? JsonPrimitive)?.takeIf { it.isString }?.content

private fun sanitizeGitHubHtmlUrl(rawUrl: String?): String {
    val trimmed = rawUrl?.trim().orEmpty()
    if (!trimmed.startsWith("https://github.com/")) return GITHUB_RELEASES_PAGE_URL
    return trimmed
}

private fun hasValidApkAsset(record: JsonObject): Boolean {
    val assets = record["assets"] as? JsonArray ?: return false
    return assets.any { item ->
        val obj = item as? JsonObject ?: return@any false
        val name = obj.strOrNull("name")?.trim()?.lowercase().orEmpty()
        val url = obj.strOrNull("browser_download_url")?.trim().orEmpty()
        name.endsWith(".apk") && url.startsWith("https://")
    }
}

private fun extractCandidate(element: JsonElement, requireApkAsset: Boolean): ReleaseCheckCandidate? {
    val raw = element as? JsonObject ?: return null
    if ((raw["draft"] as? JsonPrimitive)?.booleanOrNull == true) return null
    if ((raw["prerelease"] as? JsonPrimitive)?.booleanOrNull == true) return null
    val tagName = raw.strOrNull("tag_name")?.trim().orEmpty()
    val parsed = parseSemver(tagName) ?: return null
    if (parsed.prerelease.isNotEmpty()) return null
    if (requireApkAsset && !hasValidApkAsset(raw)) return null
    val version = "${parsed.major}.${parsed.minor}.${parsed.patch}"
    return ReleaseCheckCandidate(
        version = version,
        tagName = tagName,
        title = sanitizeReleaseTitle(raw.strOrNull("name"), tagName, version),
        summary = extractReleaseSummary(raw.strOrNull("body")),
        publishedDate = raw.strOrNull("published_at")?.trim()?.let { isoDatePrefixRegex.find(it)?.groupValues?.get(1) }.orEmpty(),
        htmlUrl = sanitizeGitHubHtmlUrl(raw.strOrNull("html_url"))
    )
}

internal fun evaluateGitHubReleasesJson(
    payloadText: String?,
    currentVersion: String,
    requireApkAsset: Boolean = true
): ReleaseCheckResult {
    val normalizedCurrent = normalizeVersionText(currentVersion)
    val parsedElement = payloadText?.let { runCatching { Json.parseToJsonElement(it) }.getOrNull() }
    val items: List<JsonElement> = when (parsedElement) {
        is JsonArray -> parsedElement
        is JsonObject -> listOf(parsedElement)
        else -> return ReleaseCheckResult.Failure(
            reason = "invalid-response",
            message = "未获取到有效的版本数据，请前往 GitHub Releases 查看。"
        )
    }
    var best: ReleaseCheckCandidate? = null
    for (item in items) {
        val candidate = extractCandidate(item, requireApkAsset) ?: continue
        if (best == null) {
            best = candidate
            continue
        }
        val diff = compareSemver(candidate.version, best.version)
        if (diff != null && diff > 0) best = candidate
    }
    if (best == null) {
        return if (requireApkAsset) {
            ReleaseCheckResult.NoMatchingRelease(
                currentVersion = normalizedCurrent,
                releasesUrl = GITHUB_RELEASES_PAGE_URL,
                message = "当前暂无已发布的 Android 正式安装包，可前往 GitHub Releases 查看全部版本。"
            )
        } else {
            ReleaseCheckResult.Failure(
                reason = "invalid-response",
                message = "未获取到有效的正式版本信息，请前往 GitHub Releases 查看。"
            )
        }
    }
    val cmp = compareSemver(best.version, normalizedCurrent)
        ?: return ReleaseCheckResult.Failure(
            reason = "invalid-response",
            message = "无法解析当前版本号，请前往 GitHub Releases 手动核对。"
        )
    return ReleaseCheckResult.UpdateStatus(
        status = if (cmp > 0) "update-available" else "up-to-date",
        currentVersion = normalizedCurrent,
        latest = best
    )
}

internal fun classifyGitHubReleaseHttpFailure(
    status: Int,
    headers: Map<String, String>
): ReleaseCheckResult.Failure {
    val remaining = headers.entries.firstOrNull { it.key.equals("x-ratelimit-remaining", ignoreCase = true) }?.value?.trim().orEmpty()
    if (status == 429 || (status == 403 && (remaining == "0" || remaining.isEmpty()))) {
        return ReleaseCheckResult.Failure(
            reason = "rate-limited",
            statusCode = status,
            message = "GitHub 接口请求受限，请稍后重试或直接前往 Releases 页面查看。"
        )
    }
    if (status == 404) {
        return ReleaseCheckResult.Failure(
            reason = "http-error",
            statusCode = status,
            message = "暂未找到正式发布记录，请前往 GitHub Releases 页面查看。"
        )
    }
    return ReleaseCheckResult.Failure(
        reason = "http-error",
        statusCode = status,
        message = "暂时无法获取最新版本，请稍后重试或前往 Releases 查看。"
    )
}

internal fun classifyGitHubReleaseFetchFailure(isTimeout: Boolean): ReleaseCheckResult.Failure =
    if (isTimeout) {
        ReleaseCheckResult.Failure(
            reason = "timeout",
            message = "连接 GitHub 超时，请检查网络环境或直接前往 Releases 页面查看。"
        )
    } else {
        ReleaseCheckResult.Failure(
            reason = "network",
            message = "无法连接到 GitHub，请检查网络环境或直接前往 Releases 页面查看。"
        )
    }

internal fun parseCnbLatestTag(resolvedHtmlUrl: String): String? {
    val tagName = resolvedHtmlUrl.substringAfterLast('/')
    if (resolvedHtmlUrl != "$CNB_RELEASES_URL/tag/$tagName" || !cnbTagRegex.matches(tagName)) return null
    return tagName
}

internal fun buildCnbReleaseResult(
    tagName: String,
    htmlUrl: String,
    currentVersion: String
): ReleaseCheckResult.UpdateStatus? {
    val version = tagName.removePrefix("v")
    val cmp = compareSemver(version, currentVersion) ?: return null
    return ReleaseCheckResult.UpdateStatus(
        status = if (cmp > 0) "update-available" else "up-to-date",
        currentVersion = currentVersion,
        latest = ReleaseCheckCandidate(
            version = version,
            tagName = tagName,
            title = "",
            summary = "",
            publishedDate = "",
            htmlUrl = htmlUrl
        )
    )
}
