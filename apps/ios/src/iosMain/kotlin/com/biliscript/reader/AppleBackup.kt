package com.biliscript.reader

import androidx.compose.runtime.*
import androidx.compose.ui.uikit.LocalUIViewController
import com.biliscript.mobile.settings.BackupActions
import com.biliscript.mobile.theme.BiliConfirmDialog
import kotlinx.coroutines.*
import platform.Foundation.NSUserDefaults

internal suspend fun <T> appleConfiguration(block: suspend CoreReader.() -> T) =
    withConfigurationWorker({ sampleBytes("biliscript-core.js").decodeToString() }, ::installAppleBindings, block)

private fun currentAppearance() = with(NSUserDefaults.standardUserDefaults) {
    AppearancePatch(stringForKey("readerTheme"), stringForKey("readerPalette"),
        objectForKey("readerFontSizeScale")?.let { integerForKey("readerFontSizeScale").toInt() })
}

private class PendingBackup(
    val vault: ConfigurationVault, val preview: BackupPreview, val initial: AppearancePatch
)

@Composable
internal fun AppleBackup(
    entry: ConfigurationEntry, write: suspend (ReaderFile, Boolean) -> Unit,
    onApplied: (String?, String?, Int?) -> Unit
) {
    val host = LocalUIViewController.current
    val picker = remember(host) { AppleAttachmentPicker(host) }
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var feedback by remember { mutableStateOf<Pair<String, Boolean>?>(null) }
    var pending by remember { mutableStateOf<PendingBackup?>(null) }

    fun runAction(failure: String, operation: suspend () -> Unit) {
        if (busy || pending != null) return
        feedback = null
        busy = true
        scope.launch {
            try {
                operation()
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                feedback = failure to true
            } finally {
                busy = false
            }
        }
    }

    fun export(save: Boolean) = runAction("无法导出配置，请确认已设置外观或服务，且文件不超过 1 MB。") {
        val saved = entry.configurationVault().readConfiguration()
        if (saved == null) {
            feedback = "无法读取钥匙串，请解锁设备后重试。" to true
            return@runAction
        }
        val appearance = currentAppearance()
        val file = appleConfiguration { exportBackup(saved, appearance) }
        write(file, save)
    }

    fun choose() = runAction("无法读取备份，请选择 1 MB 内且包含可用平台或外观设置的 BiliScript JSON。") {
        val file = picker.files(1, BACKUP_BYTES).singleOrNull()?.getOrThrow() ?: return@runAction
        val text = try {
            require(file.bytes.size in 1..BACKUP_BYTES)
            file.bytes.decodeToString(throwOnInvalidSequence = true)
        } finally {
            file.bytes.fill(0)
        }
        val vault = entry.configurationVault()
        val saved = vault.readConfiguration()
        if (saved == null) {
            feedback = "无法读取钥匙串，请解锁设备后重试。" to true
            return@runAction
        }
        val initial = currentAppearance()
        pending = PendingBackup(vault, appleConfiguration { previewBackup(saved, text) }, initial)
    }

    BackupActions(busy, feedback, { export(false) }, { export(true) }, ::choose)
    pending?.let { review ->
        BiliConfirmDialog(
            title = "导入配置备份？",
            message = review.preview.description,
            confirmLabel = "确认导入",
            onDismiss = { pending = null },
            onConfirm = {
                pending = null
                val error = if (review.initial != currentAppearance()) "本机设置已变化，请重新导入并确认。"
                    else review.vault.saveConfiguration(review.preview.update)
                if (error != null) feedback = error to true
                else {
                    val appearance = review.preview.appearance
                    feedback = "已导入所确认的设置。" to false
                    onApplied(appearance.theme, appearance.palette, appearance.scale)
                }
            }
        )
    }
}
