package com.biliscript.reader

import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import com.biliscript.mobile.settings.SettingsSecretField
import com.biliscript.mobile.theme.BiliScriptSpacing
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

// 只在当前编辑页持有新输入。终点或协议变化会创建新的输入状态。
internal class ProviderCredentials(private val tencent: Boolean) {
    val secret = TextFieldState()
    val id = TextFieldState()
    val app = TextFieldState()
    val empty get() = secret.text.isEmpty() && id.text.isEmpty() && app.text.isEmpty()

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
    fun Fields(mayReuse: Boolean, needsReplacement: Boolean, enabled: Boolean) {
        val hint = if (mayReuse) "留空保留原密钥" else ""
        if (tencent) {
            SettingsSecretField(
                label = "SecretId", state = id, enabled = enabled, monospace = true,
                placeholder = hint, fieldTestTag = "model-tencent-id"
            )
            Spacer(Modifier.height(BiliScriptSpacing.item))
        }
        SettingsSecretField(
            label = if (tencent) "SecretKey" else "API Key", state = secret, enabled = enabled, monospace = true,
            placeholder = if (mayReuse || tencent) hint else "输入 API Key",
            supportingText = "接口地址或协议已修改，请重新填写密钥。".takeIf { needsReplacement },
            fieldTestTag = "model-key"
        )
        if (tencent) {
            Spacer(Modifier.height(BiliScriptSpacing.item))
            SettingsSecretField(
                label = "AppID（可选）", state = app, enabled = enabled, monospace = true,
                supportingText = "填写数字 AppID 可使用极速版。更换凭据请同时填写 SecretId 和 SecretKey。",
                errorText = "AppID 只能包含数字。".takeIf { app.text.any { it !in '0'..'9' } },
                fieldTestTag = "model-tencent-app"
            )
        }
    }
}
