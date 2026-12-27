package com.biliscript.android.ui.settings

import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import androidx.compose.runtime.Immutable
import com.biliscript.android.model.MobileSettings
import com.biliscript.android.model.ProviderFamily
import org.json.JSONObject
import java.net.URI
import java.util.Locale

@Immutable
internal data class TencentCredentialFields(
    val secretId: String = "",
    val secretKey: String = "",
    val appId: String = ""
)

internal fun formatByteCount(bytes: Long): String {
    val safe = bytes.coerceAtLeast(0L)
    return when {
        safe < 1024L -> "$safe B"
        safe < 1024L * 1024L -> String.format(Locale.US, "%.1f KB", safe / 1024.0)
        safe < 1024L * 1024L * 1024L -> String.format(Locale.US, "%.1f MB", safe / (1024.0 * 1024.0))
        else -> String.format(Locale.US, "%.2f GB", safe / (1024.0 * 1024.0 * 1024.0))
    }
}

internal fun validateHttpsBaseUrl(rawUrl: String): String? {
    val trimmed = rawUrl.trim()
    if (trimmed.isEmpty()) return "请输入 HTTPS 接口地址。"
    val uri = try {
        URI(trimmed)
    } catch (_: Throwable) {
        return "接口地址格式无效，请检查后重试。"
    }
    if (!uri.scheme.equals("https", ignoreCase = true)) {
        return "仅支持 HTTPS 接口地址（需以 https:// 开头）。"
    }
    if (uri.host.isNullOrBlank()) {
        return "接口地址缺少有效主机名。"
    }
    if (!uri.rawUserInfo.isNullOrEmpty()) {
        return "接口地址不可包含用户名或密码。"
    }
    if (!uri.rawQuery.isNullOrEmpty() || !uri.rawFragment.isNullOrEmpty()) {
        return "接口地址不可包含查询参数或锚点。"
    }
    return null
}

internal fun isTencentAsrProvider(
    type: String?,
    id: String?,
    presetId: String?,
    baseUrl: String?
): Boolean {
    val normalizedType = type?.trim()?.lowercase(Locale.ROOT)
    val normalizedId = id?.trim()?.lowercase(Locale.ROOT)
    val normalizedPreset = presetId?.trim()?.lowercase(Locale.ROOT)
    if (normalizedType == "tencent-asr" || normalizedType == "tencent") return true
    if (normalizedId == "tencent-asr" || normalizedPreset == "tencent-asr") return true
    val host = runCatching { URI(baseUrl?.trim().orEmpty()).host?.lowercase(Locale.ROOT) }.getOrNull()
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
    val obj = JSONObject()
        .put("secretId", cleanId)
        .put("secretKey", cleanKey)
    if (cleanAppId.isNotEmpty()) {
        obj.put("appId", cleanAppId)
    }
    return obj.toString()
}

internal fun decodeTencentCredentialsJson(raw: String?): TencentCredentialFields {
    val text = raw?.trim().orEmpty()
    if (text.isEmpty()) return TencentCredentialFields()
    return runCatching {
        val obj = JSONObject(text)
        TencentCredentialFields(
            secretId = obj.optString("secretId", "").trim(),
            secretKey = obj.optString("secretKey", "").trim(),
            appId = obj.optString("appId", "").trim()
        )
    }.getOrDefault(TencentCredentialFields())
}

internal fun isLikelyLocalNetworkError(error: String?): Boolean {
    if (error.isNullOrBlank()) return false
    val lower = error.lowercase(Locale.ROOT)
    return error.contains("局域网") ||
        lower.contains("android 17") ||
        lower.contains(".local") ||
        lower.contains("local network")
}

internal fun formatProviderFailureMessage(
    family: ProviderFamily,
    error: String?,
    isLocalNetworkError: Boolean
): String {
    val service = when (family) {
        ProviderFamily.AI -> "AI 服务"
        ProviderFamily.ASR -> "语音转写服务"
        ProviderFamily.SEARCH -> "联网搜索服务"
    }
    val localFailure = isLocalNetworkError || isLikelyLocalNetworkError(error)
    if (localFailure) {
        return "${service}连接失败：Android 17 及以上系统可能限制应用访问局域网（.local 或内网 IP），请核对服务地址与网络权限，或改用公网 HTTPS 地址。"
    }
    return error?.trim()?.takeIf { it.isNotEmpty() }
        ?: "${service}连接测试失败，请检查 HTTPS 接口地址、密钥与平台额度。"
}

internal fun resolveAppVersionName(context: Context): String = runCatching {
    val pkgInfo = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        context.packageManager.getPackageInfo(
            context.packageName,
            PackageManager.PackageInfoFlags.of(0)
        )
    } else {
        @Suppress("DEPRECATION")
        context.packageManager.getPackageInfo(context.packageName, 0)
    }
    pkgInfo.versionName?.takeIf { it.isNotBlank() } ?: "dev"
}.getOrDefault("dev")

internal fun resolveAppVersionCode(context: Context): Long = runCatching {
    val pkgInfo = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        context.packageManager.getPackageInfo(
            context.packageName,
            PackageManager.PackageInfoFlags.of(0)
        )
    } else {
        @Suppress("DEPRECATION")
        context.packageManager.getPackageInfo(context.packageName, 0)
    }
    pkgInfo.longVersionCode
}.getOrDefault(0L)

internal fun formatAndroidDiagnosticInfo(versionName: String, versionCode: Long): String {
    val codePart = if (versionCode > 0L) " ($versionCode)" else ""
    return "BiliScript v$versionName$codePart · Android ${Build.VERSION.RELEASE} (API ${Build.VERSION.SDK_INT})"
}
