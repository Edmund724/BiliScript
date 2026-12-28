package com.biliscript.reader

import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import com.biliscript.mobile.settings.ProviderFamily
import com.biliscript.mobile.settings.SettingsDivider
import com.biliscript.mobile.settings.SettingsSecretField
import com.biliscript.mobile.settings.SettingsToggleRow
import com.biliscript.mobile.theme.BiliStatusDot
import com.biliscript.mobile.theme.BiliStatusTone
import com.biliscript.mobile.theme.BiliScriptSpacing
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

// 只在当前编辑页持有新输入。终点或协议变化会创建新的输入状态。
internal class ProviderCredentials(private val tencent: Boolean) {
    val secret = TextFieldState()
    val id = TextFieldState()
    val app = TextFieldState()
    var clearing by mutableStateOf(false)
        private set
    val empty get() = secret.text.isEmpty() && id.text.isEmpty() && app.text.isEmpty()

    fun markForRemoval(clear: Boolean) {
        clearing = clear
        if (clear) {
            secret.edit { replace(0, length, "") }
            id.edit { replace(0, length, "") }
            app.edit { replace(0, length, "") }
        }
    }

    fun complete(mayReuse: Boolean) = if (empty) mayReuse else secret.text.isNotBlank() &&
        (!tencent || id.text.isNotBlank() && app.text.all { it in '0'..'9' })

    fun value(): String {
        if (!tencent || empty) return secret.text.toString()
        return buildJsonObject {
            put("secretId", id.text.trim().toString())
            put("secretKey", secret.text.trim().toString())
            if (app.text.isNotEmpty()) put("appId", app.text.toString())
        }.toString()
    }

    @Composable
    fun Fields(mayReuse: Boolean, needsReplacement: Boolean, enabled: Boolean, requiresKey: Boolean) {
        val editable = enabled && !clearing
        val hint = if (mayReuse && !clearing) "留空保留原密钥" else ""
        if (mayReuse) {
            BiliStatusDot(
                label = if (clearing) "保存后将清除已保存密钥" else "已保存密钥",
                tone = if (clearing) BiliStatusTone.WARN else BiliStatusTone.SUCCESS
            )
            Spacer(Modifier.height(BiliScriptSpacing.related))
        }
        if (tencent) {
            SettingsSecretField(
                label = "SecretId", state = id, enabled = editable, monospace = true,
                placeholder = hint, fieldTestTag = "model-tencent-id"
            )
            Spacer(Modifier.height(BiliScriptSpacing.item))
        }
        SettingsSecretField(
            label = if (tencent) "SecretKey" else if (requiresKey) "API Key" else "API Key（可选）",
            state = secret, enabled = editable, monospace = true,
            placeholder = if (mayReuse || tencent) hint else "输入 API Key",
            supportingText = "接口地址或协议已修改，请重新填写密钥。".takeIf { needsReplacement },
            fieldTestTag = "model-key"
        )
        if (tencent) {
            Spacer(Modifier.height(BiliScriptSpacing.item))
            SettingsSecretField(
                label = "AppID（可选）", state = app, enabled = editable, monospace = true,
                supportingText = "填写数字 AppID 可使用极速版。更换凭据请同时填写 SecretId 和 SecretKey。",
                errorText = "AppID 只能包含数字。".takeIf { app.text.any { it !in '0'..'9' } },
                fieldTestTag = "model-tencent-app"
            )
        }
        if (mayReuse) {
            SettingsDivider()
            SettingsToggleRow(
                title = "清除已保存密钥", checked = clearing, onCheckedChange = ::markForRemoval,
                enabled = enabled, testTag = "provider_clear_saved_key"
            )
        }
    }
}

internal fun SavedModels.removalNotice(family: ProviderFamily, service: ChatModel, enabled: Boolean): String = buildString {
    val label = when (family) {
        ProviderFamily.AI -> "此 AI 平台"
        ProviderFamily.ASR -> "此语音识别平台"
        ProviderFamily.SEARCH -> "此联网搜索平台"
    }
    val fields = if (service.protocol == "tencent-asr") "SecretId、SecretKey 和 AppID" else "API Key"
    append("只清除" + label + "的 $fields。")
    if (service.requiresKey || !enabled) {
        append("保存后将停用此平台。")
        when (family) {
            ProviderFamily.AI -> {
                append("使用此平台的对话、总结和翻译将不可用。")
                if (service.presetId == "deepseek" && service.officialDeepSeek()) append("转写和听写也无法再复用此密钥。")
                if (service.presetId == "gemini" || service.presetId == "qwen") append("云端朗读也无法再复用此密钥。")
            }
            ProviderFamily.ASR -> {
                append("转写和听写将无法使用此平台。")
                if (service.presetId == "bailian-paraformer") append("百炼朗读也无法再复用此密钥。")
                if (automaticRecognition) append("自动选择只会使用其他已启用的平台。")
            }
            ProviderFamily.SEARCH -> if (search?.activeId == service.providerId) {
                append("将同时关闭联网搜索和付费搜索授权。")
            }
        }
        append(if (service.requiresKey) "如需恢复，请重新填写凭据并启用平台。" else "如需恢复，请重新启用平台。")
    } else append("此平台仍可免密钥使用。如需使用个人账号，请重新填写密钥。")
}
