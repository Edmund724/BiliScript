package com.biliscript.android.ui.settings

import android.content.ClipData
import android.content.ClipboardManager
import android.widget.Toast
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CheckboxDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.biliscript.android.model.TransferEntry
import com.biliscript.android.model.TransferPreview
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.transfer.TransferScanner
import com.biliscript.android.transfer.TransferSession
import com.biliscript.android.ui.theme.BiliConfirmDialog
import com.biliscript.android.ui.theme.BiliPrimaryButton
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliScriptTouchMin
import com.biliscript.android.ui.theme.BiliSecondaryButton
import com.biliscript.android.ui.theme.codeTextStyle
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private sealed interface TransferStep {
    class Idle(val message: String = "") : TransferStep
    class Busy(val label: String) : TransferStep
    class Code(val text: String, val fingerprint: String, val scanned: CompletableDeferred<String>) : TransferStep
    class Review(val entries: List<TransferEntry>, val confirmed: CompletableDeferred<Set<Int>>) : TransferStep
}

private const val EXPIRED = "接收码已过期，请重新接收并在电脑上生成新二维码。"

private class TransferReceiver(private val store: ReaderStore) {
    var step by mutableStateOf<TransferStep>(TransferStep.Idle())
        private set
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

    fun start(scope: CoroutineScope, onImported: () -> Unit) {
        if (step !is TransferStep.Idle) return
        step = TransferStep.Busy("正在生成接收码")
        operation = scope.launch {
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
                step = TransferStep.Code(receiver.code, receiver.fingerprint, scan)
                val qr = scan.await()
                step = TransferStep.Busy("正在读取凭据")
                val result = store.previewTransfer(
                    withContext(Dispatchers.Default) { receiver.open(qr) },
                    receiver.expiresAtMillis
                ).getOrThrow()
                preview = result
                val confirmation = CompletableDeferred<Set<Int>>()
                step = TransferStep.Review(result.entries, confirmation)
                val selected = confirmation.await()
                expiry.cancel()
                if (!receiver.isActive()) {
                    step = TransferStep.Idle(EXPIRED)
                    return@launch
                }
                val replacements = result.entries.filter { it.status == "conflict" && it.index in selected }
                    .map { it.index }.toSet()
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
            onImported()
        }
    }
}

@Composable
internal fun TransferSettingsPanel(
    store: ReaderStore,
    onImported: () -> Unit,
    scanner: @Composable ((String) -> Unit, () -> Unit) -> Unit = { scan, cancel -> TransferScanner(scan, cancel) }
) {
    val receiver = remember(store) { TransferReceiver(store) }
    val scope = rememberCoroutineScope()
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    DisposableEffect(receiver, lifecycle) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) receiver.checkExpiry()
        }
        lifecycle.addObserver(observer)
        onDispose {
            lifecycle.removeObserver(observer)
            receiver.cancel()
        }
    }
    val colors = BiliScriptTheme.colors
    Column(
        modifier = Modifier.fillMaxWidth().testTag("settings_panel_transfer"),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.group)
    ) {
        when (val step = receiver.step) {
            is TransferStep.Idle -> {
                Text(
                    step.message.ifEmpty { "从电脑扩展的「凭据迁移」页离线接收平台配置和 API Key。" },
                    style = MaterialTheme.typography.bodyMedium,
                    color = colors.textSecondary
                )
                BiliPrimaryButton("接收 API Key", { receiver.start(scope, onImported) }, Modifier.fillMaxWidth())
            }
            is TransferStep.Busy -> BiliPrimaryButton(step.label, {}, Modifier.fillMaxWidth(), busy = true)
            is TransferStep.Code -> {
                var scanning by remember(step) { mutableStateOf(false) }
                if (scanning) {
                    scanner({ step.scanned.complete(it) }, { receiver.cancel() })
                } else {
                    ReceiverCode(step, onScan = { scanning = true })
                    BiliSecondaryButton("取消接收", { receiver.cancel() }, Modifier.fillMaxWidth())
                }
            }
            is TransferStep.Review -> {
                ReviewEntries(step)
                BiliSecondaryButton("取消导入", { receiver.cancel() }, Modifier.fillMaxWidth())
            }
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
        "在电脑上输入完整接收码，核对两端指纹一致后生成二维码。",
        style = MaterialTheme.typography.bodyMedium,
        color = colors.textSecondary
    )
    BiliPrimaryButton("扫描迁移二维码", onScan, Modifier.fillMaxWidth())
}

@Composable
private fun ReviewEntries(step: TransferStep.Review) {
    var selected by remember(step) {
        mutableStateOf(step.entries.filter { it.status == "add" }.map { it.index }.toSet())
    }
    var pending by remember(step) { mutableStateOf<TransferEntry?>(null) }
    step.entries.groupBy { it.kind }.forEach { (kind, entries) ->
        val title = when (kind) {
            "ai" -> "AI 模型"
            "asr" -> "语音转写"
            "search" -> "联网搜索"
            "translation" -> "翻译"
            else -> error("未知凭据类别")
        }
        SettingsGroupCard(title) {
            entries.forEachIndexed { index, entry ->
                if (index > 0) SettingsDivider()
                TransferEntryRow(entry, entry.index in selected) { checked ->
                    when {
                        !checked -> selected = selected - entry.index
                        entry.status == "conflict" -> pending = entry
                        else -> selected = selected + entry.index
                    }
                }
            }
        }
    }
    BiliPrimaryButton(
        "确认导入（${selected.size}）",
        { step.confirmed.complete(selected) },
        Modifier.fillMaxWidth(),
        enabled = selected.isNotEmpty()
    )
    pending?.let { entry ->
        BiliConfirmDialog(
            title = "替换「${entry.name}」的凭据？",
            message = "确认导入后，本机平台配置和密钥将被替换。\n本机地址  ${entry.previousBaseUrl}\n导入地址  ${entry.baseUrl}",
            confirmLabel = "允许替换",
            destructive = true,
            onConfirm = {
                selected = selected + entry.index
                pending = null
            },
            onDismiss = { pending = null }
        )
    }
}

@Composable
private fun TransferEntryRow(entry: TransferEntry, selected: Boolean, onChange: (Boolean) -> Unit) {
    val colors = BiliScriptTheme.colors
    val status = when (entry.status) {
        "add" -> if (selected) "新增" else "跳过"
        "conflict" -> if (selected) "将替换" else "冲突，保留本机凭据"
        else -> "保留本机凭据"
    }
    Row(
        modifier = Modifier.fillMaxWidth().heightIn(min = BiliScriptTouchMin)
            .testTag("transfer_entry_${entry.index}")
            .toggleable(selected, enabled = entry.status != "keep", role = Role.Checkbox, onValueChange = onChange),
        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Checkbox(
            checked = selected,
            onCheckedChange = null,
            enabled = entry.status != "keep",
            colors = CheckboxDefaults.colors(
                checkedColor = colors.accent,
                checkmarkColor = colors.onAccent,
                uncheckedColor = colors.textSecondary
            )
        )
        Column(verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)) {
            Text(entry.name, style = MaterialTheme.typography.titleMedium, color = colors.textPrimary)
            val changed = entry.previousBaseUrl.isNotEmpty() && entry.previousBaseUrl != entry.baseUrl
            if (changed) {
                Text("本机地址  ${entry.previousBaseUrl}", style = MaterialTheme.typography.bodyMedium, color = colors.textSecondary)
            }
            Text(
                if (changed) "导入地址  ${entry.baseUrl}" else entry.baseUrl,
                style = MaterialTheme.typography.bodyMedium,
                color = colors.textSecondary
            )
            Text(
                status,
                style = MaterialTheme.typography.labelLarge,
                color = if (entry.status == "conflict") colors.danger else colors.textSecondary
            )
        }
    }
}
