package com.biliscript.android

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import org.json.JSONObject
import kotlin.math.roundToLong

private val sharedLink = Regex(
    """(?<![A-Za-z0-9./@:_-])(?:https?://)?((?:(?:www\.|m\.)?bilibili\.com|b23\.tv|bili2233\.cn)/[A-Za-z0-9_~%+/?=&.-]+)""",
    RegexOption.IGNORE_CASE
)
private val sharedId = Regex(
    """(?<![A-Za-z0-9./@=_-])(BV[A-Za-z0-9]{10}|[aA][vV][1-9]\d*)(?![A-Za-z0-9])(?:\?p=([1-9]\d*))?"""
)

internal fun sharedVideo(intent: Intent): String? {
    if (intent.type != "text/plain") return null
    val extra = when (intent.action) {
        Intent.ACTION_SEND -> Intent.EXTRA_TEXT
        Intent.ACTION_PROCESS_TEXT -> Intent.EXTRA_PROCESS_TEXT
        else -> return null
    }
    val text = intent.getCharSequenceExtra(extra)?.toString() ?: return null
    sharedLink.find(text)?.let { return "https://" + it.groupValues[1].trimEnd('.') }
    val match = sharedId.find(text) ?: return null
    val (id, page) = match.destructured
    return if (page.isEmpty()) id else "https://www.bilibili.com/video/$id?p=$page"
}

private val episode = Regex("""/(bangumi|cheese)/play/ep[1-9]\d*""")
private val clients = listOf("tv.danmaku.bili", "com.bilibili.app.in", "tv.danmaku.bilibilihd")

internal fun playbackUri(clip: JSONObject, seconds: Double?): Uri? {
    val path = Uri.parse(clip.optString("url")).path.orEmpty()
    val builder = if (episode.matches(path)) {
        Uri.parse("bilibili:/$path").buildUpon()
    } else {
        val aid = clip.optLong("aid")
        val page = clip.optInt("pageIndex")
        if (aid <= 0 || page <= 0) return null
        Uri.parse("bilibili://video/$aid").buildUpon().appendQueryParameter("page", (page - 1).toString())
    }
    if (seconds != null) {
        if (!seconds.isFinite() || seconds < 0) return null
        builder.appendQueryParameter("start_progress", (seconds * 1000).roundToLong().toString())
    }
    return builder.build()
}

internal fun Activity.openPlayer(uri: Uri): Boolean {
    for (client in clients) {
        val intent = Intent(Intent.ACTION_VIEW, uri).setPackage(client).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        if (intent.resolveActivity(packageManager) == null) continue
        try {
            startActivity(intent)
            return true
        } catch (_: ActivityNotFoundException) {
            continue
        } catch (_: SecurityException) {
            continue
        }
    }
    return false
}
