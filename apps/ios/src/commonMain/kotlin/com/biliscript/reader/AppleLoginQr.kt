package com.biliscript.reader

import androidx.compose.runtime.*
import com.biliscript.mobile.me.AuthAccountState
import com.biliscript.mobile.me.QrGenerateResult
import com.biliscript.mobile.me.QrLoginUiState
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive

@Composable
internal fun rememberAppleLoginQr(
    revision: Int, account: AuthAccountState, paused: Boolean, active: Boolean, manual: Boolean,
    request: suspend () -> QrLoginUiState.Ready, poll: suspend (QrGenerateResult) -> BiliScanResult,
    login: suspend (BiliCredentials) -> String?, onBack: () -> Unit
): QrLoginUiState {
    val eligible = account == AuthAccountState.Anonymous && !paused
    var qr by remember(revision, eligible) { mutableStateOf<QrLoginUiState>(QrLoginUiState.Loading) }
    LaunchedEffect(revision, active, manual, eligible) {
        if (!active || manual || !eligible) return@LaunchedEffect
        try {
            val ready = when (val status = qr) {
                QrLoginUiState.Loading -> request().also { qr = it }
                is QrLoginUiState.Ready -> status
                else -> return@LaunchedEffect
            }
            while (isActive) {
                delay(2500)
                when (val result = poll(ready.session)) {
                    BiliScanResult.Waiting -> Unit
                    BiliScanResult.Scanned -> qr = ready.copy(scanned = true)
                    BiliScanResult.Expired -> {
                        qr = QrLoginUiState.Expired
                        break
                    }
                    BiliScanResult.Verification -> {
                        qr = QrLoginUiState.RiskVerification(null, "请通过 B 站官方网页登录完成安全验证。")
                        break
                    }
                    is BiliScanResult.Approved -> {
                        val issue = login(result.credentials)
                        if (issue == null) onBack() else qr = QrLoginUiState.Error(issue)
                        break
                    }
                }
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            qr = QrLoginUiState.Error("无法确认二维码状态，请检查网络，或使用官方网页登录。")
        }
    }
    return when {
        !active -> QrLoginUiState.Loading
        paused -> QrLoginUiState.Error("账号访问已暂停，重试时会先恢复账号状态。")
        else -> qr
    }
}
