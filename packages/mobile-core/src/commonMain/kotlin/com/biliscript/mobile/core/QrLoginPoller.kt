package com.biliscript.mobile.core

import kotlinx.coroutines.channels.ReceiveChannel
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.withTimeoutOrNull
import kotlin.coroutines.coroutineContext

internal const val QR_LOGIN_POLL_INTERVAL_MS = 2500L

internal sealed interface QrPollStep<out T> {
    data object Waiting : QrPollStep<Nothing>
    data object Scanned : QrPollStep<Nothing>
    data object Expired : QrPollStep<Nothing>
    data class RiskVerification(val verifyUrl: String?, val message: String) : QrPollStep<Nothing>
    data class Approved<T>(val payload: T) : QrPollStep<T>
    data class TransientFailure(val message: String) : QrPollStep<Nothing>
    data class FatalFailure(val message: String) : QrPollStep<Nothing>
}

internal suspend fun <T> runQrLoginPolling(
    intervalMs: Long = QR_LOGIN_POLL_INTERVAL_MS,
    wakeSignal: ReceiveChannel<Unit>? = null,
    shouldContinue: () -> Boolean = { true },
    pollOnce: suspend () -> QrPollStep<T>,
    onScanned: () -> Unit,
    onExpired: () -> Unit,
    onRiskVerification: (verifyUrl: String?, message: String) -> Unit,
    onApproved: suspend (T) -> Unit,
    onTransientFailure: (String) -> Unit = {},
    onFatalFailure: (String) -> Unit = {}
) {
    while (coroutineContext.isActive && shouldContinue()) {
        if (wakeSignal != null) {
            withTimeoutOrNull(intervalMs) { wakeSignal.receive() }
        } else {
            delay(intervalMs)
        }
        if (!coroutineContext.isActive || !shouldContinue()) break
        val step = pollOnce()
        if (!coroutineContext.isActive || !shouldContinue()) break
        when (step) {
            QrPollStep.Waiting -> Unit
            QrPollStep.Scanned -> onScanned()
            QrPollStep.Expired -> {
                onExpired()
                break
            }
            is QrPollStep.RiskVerification -> {
                onRiskVerification(step.verifyUrl, step.message)
                break
            }
            is QrPollStep.Approved -> {
                onApproved(step.payload)
                break
            }
            is QrPollStep.TransientFailure -> onTransientFailure(step.message)
            is QrPollStep.FatalFailure -> {
                onFatalFailure(step.message)
                break
            }
        }
    }
}
