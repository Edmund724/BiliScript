package com.biliscript.android.ui.settings

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Language
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.biliscript.android.R
import com.biliscript.android.ui.theme.BiliScriptTheme

internal val ProviderLogoSize = 32.dp
private val ProviderMarkSize = 26.dp

@Composable
internal fun ProviderLogo(
    presetId: String,
    boxSize: Dp = ProviderLogoSize,
    markSize: Dp = ProviderMarkSize
) {
    val logo = when (presetId) {
        "modelscope" -> R.drawable.provider_modelscope
        "sensenova" -> R.drawable.provider_sensenova
        "amd" -> R.drawable.provider_amdradeoncloud
        "deepseek", "deepseek-asr" -> R.drawable.provider_deepseek
        "opencodego", "opencode-go" -> R.drawable.provider_opencode
        "gemini", "gemini-live" -> R.drawable.provider_gemini
        "moonshot" -> R.drawable.provider_kimi
        "zhipu" -> R.drawable.provider_zhipu
        "qwen", "sambert", "builtin-offline-sensevoice" -> R.drawable.provider_qwen
        "stepfun" -> R.drawable.provider_stepfun
        "mimo", "xiaomi" -> R.drawable.provider_xiaomimimo
        "azure" -> R.drawable.provider_azure
        "minimax" -> R.drawable.provider_minimax
        "openrouter", "openrouter-asr" -> R.drawable.provider_openrouter
        "openai", "local-whisper" -> R.drawable.provider_openai
        "anthropic" -> R.drawable.provider_anthropic
        "siliconflow-translate", "siliconflow-sensevoice" -> R.drawable.provider_siliconcloud
        "bilibili-index-translate" -> R.drawable.provider_bilibiliindex
        "chrome-builtin-translator" -> R.drawable.provider_chrome
        "bailian-paraformer" -> R.drawable.provider_bailian
        "tencent-asr" -> R.drawable.provider_tencentcloud
        "groq-whisper" -> R.drawable.provider_groq
        "bcut-asr" -> R.drawable.provider_bilibili
        "moss-live", "moss" -> R.drawable.provider_moss
        "tavily" -> R.drawable.provider_tavily
        "exa" -> R.drawable.provider_exa
        "firecrawl" -> R.drawable.provider_firecrawl
        else -> null
    }
    val colors = BiliScriptTheme.colors
    val modifier = Modifier
        .size(boxSize)
        .padding((boxSize - markSize) / 2)
    when (logo) {
        null -> Icon(Icons.Outlined.Language, contentDescription = null, modifier = modifier, tint = colors.textSecondary)
        R.drawable.provider_kimi -> Box(modifier) {
            Icon(painterResource(logo), null, Modifier.fillMaxSize(), tint = colors.textPrimary)
            Icon(painterResource(R.drawable.provider_kimi_dot), null, Modifier.fillMaxSize(), tint = Color.Unspecified)
        }
        R.drawable.provider_opencode,
        R.drawable.provider_xiaomimimo,
        R.drawable.provider_groq,
        R.drawable.provider_bilibiliindex,
        R.drawable.provider_openai,
        R.drawable.provider_anthropic,
        R.drawable.provider_exa -> Icon(painterResource(logo), null, modifier, tint = colors.textPrimary)
        else -> Icon(painterResource(logo), null, modifier, tint = Color.Unspecified)
    }
}
