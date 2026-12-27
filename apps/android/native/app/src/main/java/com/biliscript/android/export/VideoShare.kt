package com.biliscript.android.export

import android.content.ClipData
import android.content.ClipboardManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.util.Base64
import com.biliscript.android.ShareActivity
import com.biliscript.android.VideoDelivery
import com.biliscript.android.VideoOpenMode
import com.biliscript.android.VideoOpening
import com.biliscript.android.VideoTarget
import com.biliscript.android.model.SubtitleCue
import com.biliscript.android.model.VideoClip
import com.biliscript.mobile.reader.summaryText
import java.security.MessageDigest

internal fun summaryText(clip: VideoClip, cues: List<SubtitleCue>): String = summaryText(
    title = clip.title,
    author = clip.author,
    url = clip.url,
    cues = cues,
    part = if (clip.totalPages > 1) "${clip.pageIndex} ${clip.rawClipJson.optString("pageTitle")}" else null
)

// Binder's transaction buffer is shared. Leave space for the chooser and other in-flight requests.
internal const val MAX_SHARE_CHARS = 100_000

internal data class TargetApp(val component: ComponentName, val label: String)

private fun targetIntent(delivery: VideoDelivery): Intent = when (delivery) {
    VideoDelivery.SEND -> Intent(Intent.ACTION_SEND).setType("text/plain")
    VideoDelivery.PASTE -> Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
}

internal fun Context.videoTargets(delivery: VideoDelivery, packageFilter: String? = null): List<TargetApp> {
    val intent = targetIntent(delivery).setPackage(packageFilter)
    val flags = if (delivery == VideoDelivery.SEND) PackageManager.MATCH_DEFAULT_ONLY else 0
    return packageManager.queryIntentActivities(intent, flags).mapNotNull { info ->
        val activity = info.activityInfo ?: return@mapNotNull null
        if (!activity.exported || !activity.enabled || activity.packageName == packageName ||
            (activity.permission != null && checkSelfPermission(activity.permission) != PackageManager.PERMISSION_GRANTED)
        ) return@mapNotNull null
        TargetApp(ComponentName(activity.packageName, activity.name), info.loadLabel(packageManager).toString())
    }.distinctBy { it.component }.sortedBy { it.label }
}

internal fun Context.pinVideoTarget(component: ComponentName): VideoTarget? {
    val info = try {
        packageManager.getPackageInfo(component.packageName, PackageManager.GET_SIGNING_CERTIFICATES)
    } catch (_: PackageManager.NameNotFoundException) {
        return null
    }
    val signatures = info.signingInfo?.apkContentsSigners?.takeIf { it.isNotEmpty() } ?: return null
    val digest = MessageDigest.getInstance("SHA-256")
    val certificate = signatures.map {
        Base64.encodeToString(digest.digest(it.toByteArray()), Base64.NO_WRAP)
    }.sorted().joinToString(",")
    return VideoTarget(component, certificate)
}

internal fun Intent.excludeReader(context: Context): Intent =
    putExtra(Intent.EXTRA_EXCLUDE_COMPONENTS, arrayOf(ComponentName(context, ShareActivity::class.java)))

internal fun Context.dispatchSummary(text: String, opening: VideoOpening): Boolean {
    require(text.isNotBlank() && text.length <= MAX_SHARE_CHARS)
    if (opening.mode == VideoOpenMode.COPY) {
        copySummary(text)
        return true
    }
    require(opening.mode == VideoOpenMode.SHARE)
    val intent = targetIntent(opening.delivery)
    val target = opening.target
    if (target != null) {
        val component = target.component
        if (videoTargets(opening.delivery, component.packageName).none { it.component == component } ||
            pinVideoTarget(component) != target
        ) return false
        intent.component = component
    }
    when (opening.delivery) {
        VideoDelivery.SEND -> intent.putExtra(Intent.EXTRA_TEXT, text)
        VideoDelivery.PASTE -> {
            require(target != null)
            copySummary(text)
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED)
        }
    }
    val outgoing = if (target == null) Intent.createChooser(intent, "发给 AI").excludeReader(this) else intent
    ArtifactExporter.launchIntentSafely(this, outgoing)
    return true
}

private fun Context.copySummary(text: String) {
    val clipboard = checkNotNull(getSystemService(ClipboardManager::class.java))
    clipboard.setPrimaryClip(ClipData.newPlainText("字幕和提示词", text))
}
