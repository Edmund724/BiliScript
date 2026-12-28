package com.biliscript.mobile.me

import androidx.compose.ui.graphics.ImageBitmap

internal class QrGenerateResult private constructor(val url: String, val qrcodeKey: String) {
    companion object {
        fun parse(url: String, key: String): QrGenerateResult? {
            if (url.substringBefore('?') !in setOf(
                    "https://account.bilibili.com/h5/account-h5/auth/scan-web",
                    "https://passport.bilibili.com/h5-app/passport/login/scan"
                )
            ) return null
            if (!key.matches(Regex("[a-zA-Z0-9_-]+"))) return null
            val parameters = url.substringAfter('?', "").split('&')
            val names = mutableSetOf<String>()
            for (parameter in parameters) {
                val name = parameter.substringBefore('=')
                if ('=' !in parameter || !names.add(name)) return null
                val value = parameter.substringAfter('=')
                when (name) {
                    "qrcode_key" -> if (value != key) return null
                    "callback" -> if (value != "close") return null
                    "navhide" -> if (value != "1") return null
                    "from" -> if (!value.matches(Regex("[a-zA-Z0-9_-]*"))) return null
                    else -> return null
                }
            }
            if ("qrcode_key" !in names) return null
            return QrGenerateResult(url, key)
        }
    }
}

internal sealed interface QrLoginUiState {
    data object Loading : QrLoginUiState
    data class Ready(
        val session: QrGenerateResult,
        val bitmap: ImageBitmap,
        val scanned: Boolean = false
    ) : QrLoginUiState
    data object Expired : QrLoginUiState
    data class RiskVerification(
        val verifyUrl: String?,
        val message: String
    ) : QrLoginUiState
    data class Error(val message: String) : QrLoginUiState
}
