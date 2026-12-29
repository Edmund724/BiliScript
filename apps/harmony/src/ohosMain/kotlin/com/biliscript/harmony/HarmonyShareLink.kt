package com.biliscript.harmony

internal enum class SharedLinkKind { VIDEO, SHORT_LINK, ARTICLE }

internal data class SharedBiliLink(
    val url: String,
    val pageIndex: Int?,
    val kind: SharedLinkKind
)

private val SPLIT_CHARS = setOf('，', '。', '！', '？', '、', '【', '】', '《', '》', '）', '(', ')', '「', '」')
private val PREFIX_FORBIDDEN_URL = setOf('.', '/', '\\', '@', '?', '#', '&', '=', '%', ':')
private val PREFIX_FORBIDDEN_ID = setOf('\\', '@', '?', '#', '&', '=', '%')
private val URL_CANDIDATE = Regex("""([A-Za-z][A-Za-z0-9+.-]*://|[A-Za-z0-9][A-Za-z0-9._-]*/).+""")
private val SHORT_HOSTS = setOf("b23.tv", "bili2233.cn")
private val BILI_HOSTS = setOf("www.bilibili.com", "m.bilibili.com", "bilibili.com")
private val SHORT_PATH = Regex("""/[A-Za-z0-9_-]+/?""")
private val AV_PATH = Regex("""/video/[aA][vV][1-9][0-9]*/?""")
private val VIDEO_OR_PLAY_PATH = Regex("""/(video/BV[A-Za-z0-9]{10}|(bangumi|cheese)/play/(ep|ss)[1-9][0-9]*)/?""")
private val LIST_PATH = Regex("""/(list/(watchlater|ml[0-9]+|[0-9]+)|medialist/play/[^/]+(/[^/]+)?|festival/[^/]+)/?""")
private val MEDIALIST_ITEM = Regex("""/medialist/play/[^/]+/([^/]+)/?""")
private val BVID_EXACT = Regex("""BV[A-Za-z0-9]{10}""")
private val AV_EXACT = Regex("""[aA][vV][1-9][0-9]*""")
private val DIGITS_POSITIVE = Regex("""[1-9][0-9]*""")
private val T_ARTICLE_PATH = Regex("""/[1-9][0-9]*/?""")
private val WWW_ARTICLE_PATH = Regex("""/(opus/|read/cv)[1-9][0-9]*/?""")
private val STANDALONE_ID = Regex("""(?:^|[^A-Za-z0-9.@=_-])(BV[A-Za-z0-9]{10}|[aA][vV][1-9][0-9]*)(?:\?p=([1-9][0-9]*))?(?![A-Za-z0-9?@])""")
private val TRAILING_PUNCT = charArrayOf('.', ',', ';', ')', ']', '>', '"', '\'')

private data class ParsedUrl(
    val scheme: String,
    val host: String,
    val path: String,
    val queryItems: List<Pair<String, String>>
)

private fun parseCleanHttpUrl(raw: String): ParsedUrl? {
    val schemeSep = raw.indexOf("://")
    if (schemeSep <= 0) return null
    val scheme = raw.substring(0, schemeSep).lowercase()
    if (scheme != "http" && scheme != "https") return null
    val rest = raw.substring(schemeSep + 3)
    val noFrag = rest.substringBefore('#')
    val querySep = noFrag.indexOf('?')
    val authorityAndPath = if (querySep >= 0) noFrag.substring(0, querySep) else noFrag
    val queryRaw = if (querySep >= 0) noFrag.substring(querySep + 1) else ""
    val slashIdx = authorityAndPath.indexOf('/')
    if (slashIdx <= 0) return null
    val authority = authorityAndPath.substring(0, slashIdx)
    if (authority.isEmpty() || '@' in authority || ':' in authority) return null
    if (authority.any { it.isWhitespace() || it.isISOControl() }) return null
    val host = authority.lowercase()
    if (host.startsWith('.') || host.endsWith('.')) return null
    val path = authorityAndPath.substring(slashIdx)
    if (path.any { it.isWhitespace() || it.isISOControl() }) return null
    val queryItems = if (queryRaw.isEmpty()) {
        emptyList()
    } else {
        queryRaw.split('&').mapNotNull { pair ->
            if (pair.isEmpty()) null
            else {
                val eq = pair.indexOf('=')
                if (eq < 0) pair to "" else pair.substring(0, eq) to pair.substring(eq + 1)
            }
        }
    }
    return ParsedUrl(scheme, host, path, queryItems)
}

private fun extractVideoPath(url: ParsedUrl): String? {
    val path = url.path
    if (AV_PATH.matches(path)) return path.lowercase().trimEnd('/')
    if (VIDEO_OR_PLAY_PATH.matches(path)) return path.trimEnd('/')
    if (!LIST_PATH.matches(path)) return null

    fun param(name: String): String? =
        url.queryItems.firstOrNull { it.first == name }?.second?.trim()?.takeIf { it.isNotEmpty() }

    val selected = MEDIALIST_ITEM.matchEntire(path)?.groupValues?.getOrNull(1)
    if (selected != null && BVID_EXACT.matches(selected)) return "/video/$selected"
    val bvid = param("bvid")
    if (bvid != null && BVID_EXACT.matches(bvid)) return "/video/$bvid"
    if (selected != null && AV_EXACT.matches(selected)) return "/video/${selected.lowercase()}"
    for (name in listOf("oid", "aid")) {
        val aid = param(name)
        if (aid != null && DIGITS_POSITIVE.matches(aid)) return "/video/av$aid"
    }
    return null
}

private fun extractStandaloneId(word: String): SharedBiliLink? {
    // 若包含畸形 ?p= 参数（如 ?p=0 或 ?p=abc），整体拒绝，避免丢弃非法分 P 后误识别。
    val querySep = word.indexOf('?')
    if (querySep >= 0) {
        val query = word.substring(querySep + 1)
        if (query.startsWith("p=")) {
            val pageStr = query.removePrefix("p=").substringBefore('&')
            if (!DIGITS_POSITIVE.matches(pageStr) || pageStr.toIntOrNull() == null) return null
        } else {
            return null
        }
    }
    val match = STANDALONE_ID.find(word) ?: return null
    val idStart = match.groups[1]?.range?.first ?: return null
    if (word.substring(0, idStart).any { it in PREFIX_FORBIDDEN_ID }) return null
    val rawId = match.groupValues[1]
    val id = if (rawId.startsWith("BV")) rawId else rawId.lowercase()
    val pageText = match.groupValues[2]
    val page = if (pageText.isEmpty()) {
        null
    } else {
        pageText.toIntOrNull()?.takeIf { it > 0 } ?: return null
    }
    val suffix = if (page != null) "?p=$page" else ""
    return SharedBiliLink(
        url = "https://www.bilibili.com/video/$id$suffix",
        pageIndex = page,
        kind = SharedLinkKind.VIDEO
    )
}

// 链接优先于标题里的视频编号；带路径的词整体校验，不从被拒绝的网址中提取编号。
internal fun extractSharedBiliLink(text: String): SharedBiliLink? {
    if (text.isBlank()) return null
    val words = text.splitToSequence { it.isWhitespace() || it in SPLIT_CHARS }.filter { it.isNotEmpty() }.toList()
    for (word in words) {
        if ('/' !in word) continue
        val match = URL_CANDIDATE.find(word) ?: continue
        if (word.substring(0, match.range.first).any { it in PREFIX_FORBIDDEN_URL }) continue
        val value = match.value.trimEnd(*TRAILING_PUNCT)
        val prefix = match.groupValues[1]
        val address = if (prefix.endsWith("://")) value else "https://$value"
        val parsed = parseCleanHttpUrl(address) ?: continue
        if (parsed.host in SHORT_HOSTS && SHORT_PATH.matches(parsed.path)) {
            return SharedBiliLink(
                url = "https://${parsed.host}${parsed.path.trimEnd('/')}",
                pageIndex = null,
                kind = SharedLinkKind.SHORT_LINK
            )
        }
        val lowerPath = parsed.path.lowercase()
        if ((parsed.host == "t.bilibili.com" && T_ARTICLE_PATH.matches(lowerPath)) ||
            (parsed.host == "www.bilibili.com" && WWW_ARTICLE_PATH.matches(lowerPath))
        ) {
            return SharedBiliLink(
                url = "https://${parsed.host}${lowerPath.trimEnd('/')}",
                pageIndex = null,
                kind = SharedLinkKind.ARTICLE
            )
        }
        if (parsed.host !in BILI_HOSTS) continue
        val videoPath = extractVideoPath(parsed) ?: continue
        val partParam = parsed.queryItems.firstOrNull { it.first == "p" }
        val page = if (partParam != null) {
            val rawPage = partParam.second.trim()
            if (!DIGITS_POSITIVE.matches(rawPage)) continue
            rawPage.toIntOrNull()?.takeIf { it > 0 } ?: continue
        } else {
            null
        }
        val suffix = if (page != null) "?p=$page" else ""
        return SharedBiliLink(
            url = "https://www.bilibili.com$videoPath$suffix",
            pageIndex = page,
            kind = SharedLinkKind.VIDEO
        )
    }
    for (word in text.splitToSequence { it.isWhitespace() }.filter { it.isNotEmpty() }) {
        if ('/' in word) continue
        val cleaned = word.trim(*TRAILING_PUNCT)
        extractStandaloneId(cleaned)?.let { return it }
    }
    return null
}

private fun CharSequence.splitToSequence(predicate: (Char) -> Boolean): Sequence<String> = sequence {
    var start = 0
    for (i in indices) {
        if (predicate(this@splitToSequence[i])) {
            if (i > start) yield(substring(start, i))
            start = i + 1
        }
    }
    if (start < length) yield(substring(start, length))
}
