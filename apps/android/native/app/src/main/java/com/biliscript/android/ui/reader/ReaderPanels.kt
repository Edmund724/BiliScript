package com.biliscript.android.ui.reader

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import com.biliscript.android.model.VideoClip
import com.biliscript.mobile.settings.SettingsSection
import com.biliscript.mobile.theme.BiliPrimaryButton
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme

internal fun formatNoSubtitleReason(reason: String?): String = when (reason?.trim()) {
    "bili-login-required" -> "需登录 B 站账号后读取该视频字幕"
    "upower-exclusive" -> "该视频为充电专属内容，无法公开读取字幕"
    "bili-preview-only" -> "当前视频仅可试看"
    null, "", "no-subtitles", "empty" -> "当前视频暂无可用字幕"
    else -> "当前视频暂不可读取字幕"
}

internal fun isBiliLoginRequiredForSubtitles(clip: VideoClip): Boolean =
    clip.noSubtitleReason?.trim() == "bili-login-required" ||
        clip.subtitleFetchState == "bili-login-required"

@Composable
internal fun AsrSetupPrompt(setup: AsrSetup, onOpenSettings: (SettingsSection) -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)) {
        Text(setup.message, style = MaterialTheme.typography.bodyMedium, color = BiliScriptTheme.colors.textSecondary)
        if (setup != AsrSetup.CHECKING) {
            val deepSeek = setup == AsrSetup.DEEPSEEK
            BiliPrimaryButton(
                text = if (deepSeek) "设置 AI 平台" else "设置语音转写",
                onClick = { onOpenSettings(if (deepSeek) SettingsSection.AI_PROVIDERS else SettingsSection.SUBTITLE_RECOGNITION) }
            )
        }
    }
}

internal enum class AsrSetup(val message: String) {
    CHECKING("正在检查语音转写设置…"),
    UNAVAILABLE("无法读取语音转写配置，请检查平台设置。"),
    PLATFORM("未找到公开字幕。使用语音转写需选择平台，并按要求填写 ASR Key。"),
    KEY("语音转写平台缺少 ASR Key，请在设置中填写后再转写。"),
    DEEPSEEK("DeepSeek 语音转写共用官方 AI 密钥，请先在 AI 模型平台填写并启用。")
}
