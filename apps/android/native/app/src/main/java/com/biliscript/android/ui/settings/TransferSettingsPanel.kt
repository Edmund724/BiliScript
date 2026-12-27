package com.biliscript.android.ui.settings

import android.content.ClipData
import android.content.ClipboardManager
import android.widget.Toast
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.viewModelScope
import com.biliscript.android.model.TransferEntry
import com.biliscript.android.model.TransferPreview
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.transfer.TransferCamera
import com.biliscript.android.transfer.TransferScanner
import com.biliscript.android.transfer.TransferSession
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.mobile.settings.SettingsGroupCard
import com.biliscript.mobile.settings.TransferReview
import com.biliscript.mobile.settings.settingsSearchAnchor
import com.biliscript.mobile.theme.BiliPrimaryButton
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliSecondaryButton
import com.biliscript.mobile.theme.codeTextStyle
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

internal sealed interface TransferStep {
    class Idle(val message: String = "") : TransferStep
    class Busy(val label: String) : TransferStep
    class Code(val text: String, val fingerprint: String, val scanned: CompletableDeferred<String>) : TransferStep {
        enum class Stage { CODE, SCANNING, RECOGNIZED }
        var stage by mutableStateOf(Stage.CODE)
    }
    class Review(val entries: List<TransferEntry>) : TransferStep {
        data class Confirmation(val selected: Set<Int>, val replacements: Set<Int>)

        private val confirmation = CompletableDeferred<Confirmation>()
        private val conflicts = entries.filter { it.status == "conflict" }.map { it.index }.toSet()
        var selected by mutableStateOf(entries.filter { it.status == "add" }.map { it.index }.toSet())
            private set
        var pendingReplacement by mutableStateOf<TransferEntry?>(null)
            private set

        fun setSelected(entry: TransferEntry, checked: Boolean) {
            when {
                !checked -> selected -= entry.index
                entry.index in conflicts -> pendingReplacement = entry
                else -> selected += entry.index
            }
        }

        fun resolveReplacement(allow: Boolean) {
            val entry = pendingReplacement ?: return
            if (allow) selected += entry.index
            pendingReplacement = null
        }

        fun confirm() {
            confirmation.complete(Confirmation(selected, conflicts intersect selected))
        }

        suspend fun awaitConfirmation() = confirmation.await()
    }
}

private const val EXPIRED = "接收码已过期，请重新接收并在电脑上生成新二维码。"

internal class TransferReceiver(private val store: ReaderStore) : ViewModel() {
    private val imported = MutableSharedFlow<Unit>()
    val imports = imported.asSharedFlow()
    var step by mutableStateOf<TransferStep>(TransferStep.Idle())
        private set
    val scanning: Boolean
        get() = (step as? TransferStep.Code)?.let { it.stage != TransferStep.Code.Stage.CODE } == true
    private var operation: Job? = null
    private var session: TransferSession? = null

    fun cancel(message: String = "") {
        operation?.cancel()
        operation = null
        session?.close()
        session = null
        step = TransferStep.Idle(message)
    }

    fun checkExpiry() {
        if (session?.isActive() == false) cancel(EXPIRED)
    }

    override fun onCleared() = cancel()

    fun start() {
        if (step !is TransferStep.Idle) return
        step = TransferStep.Busy("正在生成接收码")
        operation = viewModelScope.launch {
            var allocated: TransferSession? = null
            var preview: TransferPreview? = null
            var expiry: Job? = null
            try {
                withContext(Dispatchers.Default) { allocated = TransferSession() }
                val receiver = checkNotNull(allocated)
                session = receiver
                expiry = launch {
                    while (receiver.isActive()) delay(1000)
                    this@TransferReceiver.cancel(EXPIRED)
                }
                val scan = CompletableDeferred<String>()
                val code = TransferStep.Code(receiver.code, receiver.fingerprint, scan)
                step = code
                val qr = scan.await()
                code.stage = TransferStep.Code.Stage.RECOGNIZED
                delay(1_000)
                step = TransferStep.Busy("正在读取凭据")
                val result = store.previewTransfer(
                    withContext(Dispatchers.Default) { receiver.open(qr) },
                    receiver.expiresAtMillis
                ).getOrThrow()
                preview = result
                val review = TransferStep.Review(result.entries)
                step = review
                val (selected, replacements) = review.awaitConfirmation()
                expiry.cancel()
                if (!receiver.isActive()) {
                    step = TransferStep.Idle(EXPIRED)
                    return@launch
                }
                step = TransferStep.Busy("正在保存凭据")
                val settingsRefreshed = store.confirmTransfer(result, selected, replacements).getOrThrow()
                val saved = "已保存 ${selected.size} 项凭据。"
                step = TransferStep.Idle(if (settingsRefreshed) saved else "${saved}设置刷新失败，请重新打开设置。")
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                step = TransferStep.Idle(
                    when {
                        allocated == null -> "无法生成接收码，请重新接收。"
                        session?.isActive() == false -> EXPIRED
                        preview == null -> "二维码无效或与本机不匹配，请重新接收并核对指纹。"
                        else -> "无法保存凭据，请检查本机平台配置后重新接收。"
                    }
                )
                return@launch
            } finally {
                expiry?.cancel()
                preview?.let(store::cancelTransfer)
                allocated?.close()
                if (session === allocated) session = null
            }
            imported.emit(Unit)
        }
    }
}

@Composable
internal fun TransferSettingsPanel(
    receiver: TransferReceiver,
    camera: @Composable ((String) -> Unit, () -> Unit) -> Unit = { scan, cancel -> TransferCamera(scan, cancel) }
) {
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    DisposableEffect(receiver, lifecycle) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) receiver.checkExpiry()
        }
        lifecycle.addObserver(observer)
        onDispose { lifecycle.removeObserver(observer) }
    }
    val colors = BiliScriptTheme.colors
    Column(
        modifier = Modifier.fillMaxWidth().testTag("settings_panel_transfer"),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.group)
    ) {
        when (val step = receiver.step) {
            is TransferStep.Idle -> {
                Text(
                    step.message.ifEmpty { "先在电脑扩展中打开「设置 → 发送密钥到手机」。" },
                    style = MaterialTheme.typography.bodyMedium,
                    color = colors.textSecondary
                )
                BiliPrimaryButton(
                    "接收 API Key",
                    receiver::start,
                    Modifier
                        .fillMaxWidth()
                        .settingsSearchAnchor("transfer.receive")
                )
            }
            is TransferStep.Busy -> BiliPrimaryButton(step.label, {}, Modifier.fillMaxWidth(), busy = true)
            is TransferStep.Code -> {
                if (receiver.scanning) {
                    TransferScanner(
                        recognized = step.stage == TransferStep.Code.Stage.RECOGNIZED,
                        onCancel = { receiver.cancel() }
                    ) {
                        camera({ step.scanned.complete(it) }, { receiver.cancel() })
                    }
                } else {
                    ReceiverCode(step, onScan = { step.stage = TransferStep.Code.Stage.SCANNING })
                    BiliSecondaryButton("取消接收", { receiver.cancel() }, Modifier.fillMaxWidth())
                }
            }
            is TransferStep.Review -> TransferReview(
                entries = step.entries,
                selected = step.selected,
                pendingReplacement = step.pendingReplacement,
                onSelect = step::setSelected,
                onResolveReplacement = step::resolveReplacement,
                onConfirm = step::confirm,
                onCancel = { receiver.cancel() }
            )
        }
    }
}

@Composable
private fun ReceiverCode(step: TransferStep.Code, onScan: () -> Unit) {
    val context = LocalContext.current
    val colors = BiliScriptTheme.colors
    SettingsGroupCard("一次性接收码 · 10 分钟内有效") {
        Column(verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)) {
            Text(
                step.text,
                modifier = Modifier.testTag("transfer_code"),
                style = codeTextStyle(MaterialTheme.typography.titleMedium),
                color = colors.textPrimary
            )
            BiliSecondaryButton("复制接收码", {
                val clipboard = context.getSystemService(ClipboardManager::class.java)
                val copied = runCatching {
                    checkNotNull(clipboard).setPrimaryClip(ClipData.newPlainText("接收码", step.text))
                }.isSuccess
                val message = if (copied) "已复制接收码" else "复制失败，请在电脑上手动输入接收码。"
                Toast.makeText(context, message, Toast.LENGTH_SHORT).show()
            }, Modifier.fillMaxWidth())
        }
    }
    Text("指纹  ${step.fingerprint}", style = codeTextStyle(MaterialTheme.typography.titleMedium), color = colors.textPrimary)
    Text(
        "在电脑上输入 12 位接收码，核对两端指纹一致后生成二维码。",
        style = MaterialTheme.typography.bodyMedium,
        color = colors.textSecondary
    )
    BiliPrimaryButton("扫描迁移二维码", onScan, Modifier.fillMaxWidth())
}
