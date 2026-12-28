package com.biliscript.mobile.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import com.biliscript.mobile.theme.BiliPrimaryButton
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliSecondaryButton
import com.biliscript.mobile.theme.codeTextStyle
import kotlinx.coroutines.CompletableDeferred

internal sealed interface TransferStep {
    class Idle(val message: String = "") : TransferStep
    class Busy(val label: String) : TransferStep
    class Code(val text: String, val fingerprint: String, val scanned: CompletableDeferred<String>) : TransferStep {
        enum class Stage { CODE, SCANNING, RECOGNIZED }
        var stage by mutableStateOf(Stage.CODE)
    }
    class Review(val entries: List<TransferEntry>, skippedCount: Int = 0) : TransferStep {
        data class Confirmation(val selected: Set<Int>, val replacements: Set<Int>)

        val skippedNotice = if (skippedCount > 0) "已跳过本机不支持的 $skippedCount 项凭据。" else ""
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

internal fun transferPaneLayout(section: SettingsSection, step: TransferStep?): SettingsPaneLayout = when {
    section != SettingsSection.TRANSFER -> SettingsPaneLayout.SCROLL
    step is TransferStep.Idle -> SettingsPaneLayout.CENTERED
    step is TransferStep.Code && step.stage != TransferStep.Code.Stage.CODE -> SettingsPaneLayout.FIXED
    else -> SettingsPaneLayout.SCROLL
}

@Composable
internal fun TransferContent(
    step: TransferStep, onStart: () -> Unit, onCancel: () -> Unit, onCopy: (String) -> Unit,
    scanner: @Composable (TransferStep.Code) -> Unit
) {
    val colors = BiliScriptTheme.colors
    Column(
        modifier = Modifier.fillMaxWidth().testTag("settings_panel_transfer"),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.group)
    ) {
        when (step) {
            is TransferStep.Idle -> {
                Text(
                    step.message.ifEmpty { "先在电脑扩展中打开「设置 → 发送密钥到手机」。" },
                    style = MaterialTheme.typography.bodyMedium,
                    color = colors.textSecondary
                )
                BiliPrimaryButton(
                    "接收 API Key",
                    onStart,
                    Modifier
                        .fillMaxWidth()
                        .testTag("transfer_receive_button")
                        .settingsSearchAnchor("transfer.receive")
                )
            }
            is TransferStep.Busy -> BiliPrimaryButton(step.label, {}, Modifier.fillMaxWidth(), busy = true)
            is TransferStep.Code -> {
                if (step.stage != TransferStep.Code.Stage.CODE) scanner(step)
                else {
                    ReceiverCode(step, onCopy, onScan = { step.stage = TransferStep.Code.Stage.SCANNING })
                    BiliSecondaryButton("取消接收", onCancel, Modifier.fillMaxWidth())
                }
            }
            is TransferStep.Review -> {
                if (step.skippedNotice.isNotEmpty()) {
                    Text(step.skippedNotice, style = MaterialTheme.typography.bodyMedium, color = colors.textSecondary)
                }
                TransferReview(
                    entries = step.entries,
                    selected = step.selected,
                    pendingReplacement = step.pendingReplacement,
                    onSelect = step::setSelected,
                    onResolveReplacement = step::resolveReplacement,
                    onConfirm = step::confirm,
                    onCancel = onCancel
                )
            }
        }
    }
}

@Composable
private fun ReceiverCode(step: TransferStep.Code, onCopy: (String) -> Unit, onScan: () -> Unit) {
    val colors = BiliScriptTheme.colors
    SettingsGroupCard("一次性接收码 · 10 分钟内有效") {
        Column(verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)) {
            Text(
                step.text,
                modifier = Modifier.testTag("transfer_code"),
                style = codeTextStyle(MaterialTheme.typography.titleMedium),
                color = colors.textPrimary
            )
            BiliSecondaryButton("复制接收码", { onCopy(step.text) }, Modifier.fillMaxWidth())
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
