package com.biliscript.mobile.reader

import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.height
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import com.biliscript.mobile.theme.BiliPrimaryButton
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliSecondaryButton
import com.biliscript.mobile.theme.BiliStatusTone

internal fun formatNoSubtitleReason(reason: String?): String = when (reason?.trim()) {
    "bili-login-required" -> "需登录 B 站账号后读取该视频字幕"
    "upower-exclusive" -> "该视频为充电专属内容，无法公开读取字幕"
    "bili-preview-only" -> "当前视频仅可试看"
    null, "", "no-subtitles", "empty" -> "当前视频暂无可用字幕"
    else -> "当前视频暂不可读取字幕"
}

@Immutable
internal class SubtitleAccess(
    private val availability: SubtitleAvailability
) {
    constructor(
        noSubtitleReason: String?,
        subtitleFetchState: String?,
        hasCues: Boolean,
        asrEligible: Boolean,
        loggedIn: Boolean,
        loading: Boolean,
        transcribing: Boolean
    ) : this(
        SubtitleAvailability(
            noSubtitleReason = noSubtitleReason,
            subtitleFetchState = subtitleFetchState,
            hasCues = hasCues,
            asrEligible = asrEligible,
            loggedIn = loggedIn,
            loading = loading,
            transcribing = transcribing
        )
    )

    val loggedIn: Boolean get() = availability.loggedIn
    private val upowerExclusive = availability.noSubtitleReason?.trim() == "upower-exclusive"
    private val previewOnly = availability.noSubtitleReason == "bili-preview-only"
    private val fetchFailed = availability.fetchFailed
    val loginRequired = availability.loginRequired
    val showLoginAction = availability.showLoginAction
    val offerRecognition = availability.offerRecognition
    val retryFetch = availability.retryFetch

    fun status(searchStatus: String?, trackCount: Int): Pair<String, BiliStatusTone>? = when {
        availability.loading -> "正在获取字幕" to BiliStatusTone.ACCENT
        upowerExclusive || previewOnly -> formatNoSubtitleReason(availability.noSubtitleReason) to BiliStatusTone.WARN
        fetchFailed -> "字幕加载失败" to BiliStatusTone.WARN
        loginRequired && (availability.asrEligible || loggedIn) -> "可重新获取 B 站字幕" to BiliStatusTone.NEUTRAL
        loginRequired -> formatNoSubtitleReason("bili-login-required") to BiliStatusTone.WARN
        availability.hasCues && searchStatus != null -> searchStatus to BiliStatusTone.NEUTRAL
        availability.hasCues -> null
        availability.subtitleFetchState != "empty" && trackCount > 0 -> "检测到 $trackCount 条字幕轨" to BiliStatusTone.ACCENT
        else -> formatNoSubtitleReason(availability.noSubtitleReason) to BiliStatusTone.NEUTRAL
    }

    val emptyMessage = when {
        availability.loading -> "正在加载字幕内容..."
        availability.transcribing -> "正在解析音频并等待首个转写片段..."
        upowerExclusive -> "该视频为充电专属内容，请在 B 站确认观看权限后重试。"
        previewOnly -> "试看内容无法转写，请在 B 站取得完整播放权限后重试。"
        fetchFailed -> "字幕请求失败，请检查网络连接后重试。"
        availability.asrEligible -> "未找到公开字幕。转写会将音频发送给所选平台，可能产生费用。"
        loginRequired && loggedIn -> "请重新获取当前视频的字幕。"
        loginRequired -> "请登录 B 站后重新获取该视频的字幕。"
        else -> "该视频暂未提供字幕内容。"
    }
}

@Composable
internal fun SubtitleAccessButton(
    access: SubtitleAccess,
    onOpenAuthLogin: () -> Unit,
    onRetrySubtitles: () -> Unit,
    modifier: Modifier = Modifier
) {
    if (!access.showLoginAction) return
    BiliSecondaryButton(
        text = if (access.loggedIn) "重新获取" else "去登录",
        onClick = if (access.loggedIn) onRetrySubtitles else onOpenAuthLogin,
        modifier = modifier.testTag("reader_subtitle_login_button")
    )
}

@Composable
internal fun RetrySubtitlesButton(onRetrySubtitles: () -> Unit, modifier: Modifier = Modifier) {
    BiliPrimaryButton(text = "重试获取字幕", onClick = onRetrySubtitles, modifier = modifier)
}

@Composable
internal fun SubtitleAccessEmpty(
    access: SubtitleAccess,
    canStartRecognition: Boolean,
    onRetrySubtitles: () -> Unit,
    onStartRecognition: () -> Unit
) {
    Text(
        text = access.emptyMessage,
        style = MaterialTheme.typography.bodyMedium,
        color = BiliScriptTheme.colors.textSecondary
    )
    if (access.retryFetch) {
        Spacer(modifier = Modifier.height(BiliScriptSpacing.item))
        RetrySubtitlesButton(onRetrySubtitles)
    } else if (access.offerRecognition && canStartRecognition) {
        Spacer(modifier = Modifier.height(BiliScriptSpacing.item))
        BiliPrimaryButton(
            text = "语音转写",
            onClick = onStartRecognition,
            modifier = Modifier.testTag("subtitle_asr_start_button")
        )
    }
}
