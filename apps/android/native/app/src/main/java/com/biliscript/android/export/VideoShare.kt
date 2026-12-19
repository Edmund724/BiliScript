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
import com.biliscript.android.ui.widgets.formatPlayerClock
import java.security.MessageDigest

private const val SUMMARY_PROMPT = """请根据以上视频字幕，用中文总结视频内容。

1. 用一句话概括视频的核心内容。
2. 提炼主要观点及其关键论据，标注对应时间戳。
3. 保留重要的数据、方法、步骤与结论。

仅依据字幕，不编造信息。
根据视频内容灵活组织结构，避免重复和空泛表述。"""

internal fun summaryText(clip: VideoClip, cues: List<SubtitleCue>): String {
    val hours = cues.any { it.from >= 3600 }
    if (cues.none { it.content.isNotBlank() }) return ""
    return buildString {
        if (clip.title.isNotBlank()) appendLine("视频标题：${clip.title}")
        if (clip.totalPages > 1) {
            appendLine("分 P：${clip.pageIndex} ${clip.rawClipJson.optString("pageTitle")}".trimEnd())
        }
        if (clip.author.isNotBlank()) appendLine("UP 主：${clip.author}")
        if (clip.url.isNotBlank()) appendLine("视频链接：${clip.url}")
        appendLine()
        appendLine("字幕：")
        for (cue in cues) {
            if (cue.content.isBlank()) continue
            val time = formatPlayerClock(cue.from, hours).padStart(if (hours) 8 else 5, '0')
            appendLine("[$time] ${cue.content.trim()}")
        }
        appendLine()
        append(SUMMARY_PROMPT)
    }
}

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
    val outgoing = if (target == null) Intent.createChooser(intent, "分享到 AI App").excludeReader(this) else intent
    ArtifactExporter.launchIntentSafely(this, outgoing)
    return true
}

private fun Context.copySummary(text: String) {
    val clipboard = checkNotNull(getSystemService(ClipboardManager::class.java))
    clipboard.setPrimaryClip(ClipData.newPlainText("字幕和提示词", text))
}
