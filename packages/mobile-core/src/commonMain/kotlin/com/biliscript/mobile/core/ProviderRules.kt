package com.biliscript.mobile.core

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put

// 授权版本由宿主随凭据保存。停用后重新启用同一地址，也不能继续使用旧任务的授权。
internal data class ServiceAuthority(
    val providerId: String, val baseUrl: String, val presetId: String, val protocol: String,
    val enabled: Boolean, val requiresKey: Boolean, val revision: String?
) {
    fun hasOfficialEndpoint(host: String): Boolean {
        if (!isValidHttpsBaseUrl(baseUrl, requireLowercaseScheme = true)) return false
        val authority = baseUrl.removePrefix("https://").substringBefore('/')
        return authority.all { it.code < 128 } && authority.lowercase().removeSuffix(":443") == host
    }
}

internal data class TencentCredentialFields(
    val secretId: String = "",
    val secretKey: String = "",
    val appId: String = ""
)

internal fun extractHttpsHost(rawUrl: String): String? {
    val trimmed = rawUrl.trim()
    if (!trimmed.startsWith("https://", ignoreCase = true)) return null
    val authority = trimmed.substring(8).substringBefore('/').substringBefore('?').substringBefore('#')
    if (authority.isEmpty() || '@' in authority) return null
    val hostPart = if (authority.startsWith('[')) {
        val close = authority.indexOf(']')
        if (close <= 1) return null
        authority.substring(0, close + 1)
    } else {
        authority.substringBefore(':')
    }
    return hostPart.takeIf { it.isNotBlank() }?.lowercase()
}

internal fun validateHttpsBaseUrl(rawUrl: String): String? {
    val trimmed = rawUrl.trim()
    if (trimmed.isEmpty()) return "请输入 HTTPS 接口地址。"
    if (trimmed.any { it.isWhitespace() || it.isISOControl() || it == '\\' }) {
        return "接口地址格式无效，请检查后重试。"
    }
    val schemeSep = trimmed.indexOf("://")
    if (schemeSep <= 0) {
        return "仅支持 HTTPS 接口地址（需以 https:// 开头）。"
    }
    val scheme = trimmed.substring(0, schemeSep)
    if (!scheme.first().isLetter() || scheme.any { !it.isLetterOrDigit() && it != '+' && it != '-' && it != '.' }) {
        return "接口地址格式无效，请检查后重试。"
    }
    if (!scheme.equals("https", ignoreCase = true)) {
        return "仅支持 HTTPS 接口地址（需以 https:// 开头）。"
    }
    val afterScheme = trimmed.substring(schemeSep + 3)
    val authority = afterScheme.substringBefore('/').substringBefore('?').substringBefore('#')
    if ('@' in authority) {
        return "接口地址不可包含用户名或密码。"
    }
    val host: String
    val portText: String?
    if (authority.startsWith('[')) {
        val close = authority.indexOf(']')
        if (close <= 1) return "接口地址格式无效，请检查后重试。"
        host = authority.substring(1, close)
        val tail = authority.substring(close + 1)
        portText = when {
            tail.isEmpty() -> null
            tail.startsWith(':') -> tail.substring(1)
            else -> return "接口地址格式无效，请检查后重试。"
        }
    } else {
        val colon = authority.indexOf(':')
        if (colon >= 0) {
            host = authority.substring(0, colon)
            portText = authority.substring(colon + 1)
        } else {
            host = authority
            portText = null
        }
    }
    if (host.isBlank()) {
        return "接口地址缺少有效主机名。"
    }
    if (portText != null) {
        val port = portText.toIntOrNull()
        if (port == null || port !in 1..65535) {
            return "接口地址格式无效，请检查后重试。"
        }
    }
    if ('?' in afterScheme || '#' in afterScheme) {
        return "接口地址不可包含查询参数或锚点。"
    }
    return null
}

internal fun isValidHttpsBaseUrl(rawUrl: String, requireLowercaseScheme: Boolean = false): Boolean {
    if (requireLowercaseScheme && (!rawUrl.startsWith("https://") || rawUrl.any { it.isWhitespace() })) {
        return false
    }
    return validateHttpsBaseUrl(rawUrl) == null
}

internal fun isTencentAsrProvider(
    type: String?,
    id: String?,
    presetId: String?,
    baseUrl: String?
): Boolean {
    val normalizedType = type?.trim()?.lowercase()
    val normalizedId = id?.trim()?.lowercase()
    val normalizedPreset = presetId?.trim()?.lowercase()
    if (normalizedType == "tencent-asr" || normalizedType == "tencent") return true
    if (normalizedId == "tencent-asr" || normalizedPreset == "tencent-asr") return true
    val host = extractHttpsHost(baseUrl.orEmpty())
    return host == "asr.tencentcloudapi.com" || host == "asr.cloud.tencent.com"
}

internal fun encodeTencentCredentialsJson(
    secretId: String,
    secretKey: String,
    appId: String = ""
): String {
    val cleanId = secretId.trim()
    val cleanKey = secretKey.trim()
    val cleanAppId = appId.trim()
    if (cleanId.isEmpty() && cleanKey.isEmpty() && cleanAppId.isEmpty()) return ""
    return buildJsonObject {
        put("secretId", cleanId)
        put("secretKey", cleanKey)
        if (cleanAppId.isNotEmpty()) {
            put("appId", cleanAppId)
        }
    }.toString()
}

internal fun decodeTencentCredentialsJson(raw: String?): TencentCredentialFields {
    val text = raw?.trim().orEmpty()
    if (text.isEmpty()) return TencentCredentialFields()
    return runCatching {
        val obj = Json.parseToJsonElement(text).jsonObject
        TencentCredentialFields(
            secretId = (obj["secretId"] as? JsonPrimitive)?.contentOrNull?.trim().orEmpty(),
            secretKey = (obj["secretKey"] as? JsonPrimitive)?.contentOrNull?.trim().orEmpty(),
            appId = (obj["appId"] as? JsonPrimitive)?.contentOrNull?.trim().orEmpty()
        )
    }.getOrDefault(TencentCredentialFields())
}
