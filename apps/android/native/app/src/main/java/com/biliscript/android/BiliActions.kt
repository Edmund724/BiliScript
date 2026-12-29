package com.biliscript.android

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.util.Log
import androidx.core.content.IntentSanitizer
import org.json.JSONObject
import kotlin.math.roundToLong

private val sharedLink = Regex(
    """(?<![A-Za-z0-9./@:_-])(?:https?://)?((?:(?:www\.|m\.|t\.)?bilibili\.com|b23\.tv|bili2233\.cn)/[A-Za-z0-9_~%+/?=&.-]+)""",
    RegexOption.IGNORE_CASE
)
private val sharedId = Regex(
    """(?<![A-Za-z0-9./@=_-])(BV[A-Za-z0-9]{10}|[aA][vV][1-9]\d*)(?![A-Za-z0-9])(?:\?p=([1-9]\d*))?"""
)

private val shareInput = IntentSanitizer.Builder()
    .allowComponent(ComponentName("com.biliscript.android", ShareActivity::class.java.name))
    .allowAction(Intent.ACTION_SEND)
    .allowAction(Intent.ACTION_PROCESS_TEXT)
    .allowType("text/plain")
    .allowExtra(Intent.EXTRA_TEXT, String::class.java)
    .allowExtra(Intent.EXTRA_PROCESS_TEXT, String::class.java)
    .build()

internal fun sharedReadingInput(intent: Intent): String? {
    if (intent.type != "text/plain") return null
    val extra = when (intent.action) {
        Intent.ACTION_SEND -> Intent.EXTRA_TEXT
        Intent.ACTION_PROCESS_TEXT -> Intent.EXTRA_PROCESS_TEXT
        else -> return null
    }
    val text = try {
        // AndroidX Core 1.16 的 IntentSanitizer 无法复制划词传入的 SpannableString。
        val plainText = intent.getCharSequenceExtra(extra)?.toString() ?: return null
        val input = intent.cloneFilter().putExtra(extra, plainText)
        shareInput.sanitizeByFiltering(input).getStringExtra(extra)
    } catch (_: RuntimeException) {
        Log.w("VideoShare", "Rejected malformed shared text")
        null
    } ?: return null
    return sharedReadingTarget(text)
}

internal fun sharedReadingTarget(text: String): String? {
    sharedLink.find(text)?.let { return "https://" + it.groupValues[1].trimEnd('.') }
    val match = sharedId.find(text) ?: return null
    val (id, page) = match.destructured
    return if (page.isEmpty()) id else "https://www.bilibili.com/video/$id?p=$page"
}

private val episode = Regex("""/(bangumi|cheese)/play/ep[1-9]\d*""")
internal val biliClientPackages = listOf("tv.danmaku.bili", "com.bilibili.app.in", "tv.danmaku.bilibilihd")

// 官网手机端与 HD 客户端的签名证书。系统同时核对签名轮换链。
private val biliCertificate = "93ba270f5521139ecafe4bb638ac5b1198bc548f62d9fd8f8580a079faf5910e"
    .chunked(2).map { it.toInt(16).toByte() }.toByteArray()

internal fun isTrustedBiliClient(context: Context, packageName: String): Boolean =
    packageName in biliClientPackages && context.packageManager.hasSigningCertificate(
        packageName, biliCertificate, PackageManager.CERT_INPUT_SHA256
    )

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
    for (client in biliClientPackages) {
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
