package com.biliscript.reader

import androidx.compose.runtime.*
import com.biliscript.mobile.core.QrPollStep
import com.biliscript.mobile.core.runQrLoginPolling
import com.biliscript.mobile.me.AuthAccountState
import com.biliscript.mobile.me.QrGenerateResult
import com.biliscript.mobile.me.QrLoginUiState
import kotlinx.coroutines.CancellationException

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
            runQrLoginPolling(
                pollOnce = {
                    when (val result = poll(ready.session)) {
                        BiliScanResult.Waiting -> QrPollStep.Waiting
                        BiliScanResult.Scanned -> QrPollStep.Scanned
                        BiliScanResult.Expired -> QrPollStep.Expired
                        BiliScanResult.Verification -> QrPollStep.RiskVerification(
                            null, "请通过 B 站官方网页登录完成安全验证。"
                        )
                        is BiliScanResult.Approved -> QrPollStep.Approved(result.credentials)
                    }
                },
                onScanned = { qr = ready.copy(scanned = true) },
                onExpired = { qr = QrLoginUiState.Expired },
                onRiskVerification = { verifyUrl, message ->
                    qr = QrLoginUiState.RiskVerification(verifyUrl, message)
                },
                onApproved = { credentials ->
                    val issue = login(credentials)
                    if (issue == null) onBack() else qr = QrLoginUiState.Error(issue)
                }
            )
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
