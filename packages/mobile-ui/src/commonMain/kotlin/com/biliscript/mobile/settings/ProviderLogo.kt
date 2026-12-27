package com.biliscript.mobile.settings

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.ProviderIcons
import com.biliscript.mobile.theme.ReaderIcons

internal val ProviderLogoSize = 32.dp
private val ProviderMarkSize = 26.dp

@Composable
internal fun ProviderLogo(
    presetId: String,
    boxSize: Dp = ProviderLogoSize,
    markSize: Dp = ProviderMarkSize
) {
    val colors = BiliScriptTheme.colors
    val modifier = Modifier
        .size(boxSize)
        .padding((boxSize - markSize) / 2)

    @Composable
    fun Mark(icon: ImageVector, tint: Color = Color.Unspecified) {
        Icon(icon, contentDescription = null, modifier = modifier, tint = tint)
    }

    when (presetId) {
        "modelscope" -> Mark(ProviderIcons.modelscope)
        "sensenova" -> Mark(ProviderIcons.sensenova)
        "amd" -> Mark(ProviderIcons.amdradeoncloud)
        "deepseek", "deepseek-asr" -> Mark(ProviderIcons.deepseek)
        "opencodego", "opencode-go" -> Mark(ProviderIcons.opencode, colors.textPrimary)
        "gemini", "gemini-live" -> Mark(ProviderIcons.gemini)
        "moonshot" -> Box(modifier) {
            Icon(ProviderIcons.kimi, null, Modifier.fillMaxSize(), tint = colors.textPrimary)
            Icon(ProviderIcons.kimiDot, null, Modifier.fillMaxSize(), tint = Color.Unspecified)
        }
        "zhipu" -> Mark(ProviderIcons.zhipu)
        "qwen", "sambert", "builtin-offline-sensevoice" -> Mark(ProviderIcons.qwen)
        "stepfun" -> Mark(ProviderIcons.stepfun)
        "mimo", "xiaomi" -> Mark(ProviderIcons.xiaomimimo, colors.textPrimary)
        "azure" -> Mark(ProviderIcons.azure)
        "minimax" -> Mark(ProviderIcons.minimax)
        "openrouter", "openrouter-asr" -> Mark(ProviderIcons.openrouter)
        "openai", "local-whisper" -> Mark(ProviderIcons.openai, colors.textPrimary)
        "anthropic" -> Mark(ProviderIcons.anthropic, colors.textPrimary)
        "siliconflow-translate", "siliconflow-sensevoice" -> Mark(ProviderIcons.siliconcloud)
        "bilibili-index-translate" -> Mark(ProviderIcons.bilibiliindex, colors.textPrimary)
        "chrome-builtin-translator" -> Mark(ProviderIcons.chrome)
        "bailian-paraformer" -> Mark(ProviderIcons.bailian)
        "tencent-asr" -> Mark(ProviderIcons.tencentcloud)
        "groq-whisper" -> Mark(ProviderIcons.groq, colors.textPrimary)
        "bcut-asr" -> Mark(ProviderIcons.bilibili)
        "moss-live", "moss" -> Mark(ProviderIcons.moss)
        "tavily" -> Mark(ProviderIcons.tavily)
        "exa" -> Mark(ProviderIcons.exa, colors.textPrimary)
        "firecrawl" -> Mark(ProviderIcons.firecrawl)
        else -> Mark(ReaderIcons.language, colors.textSecondary)
    }
}
