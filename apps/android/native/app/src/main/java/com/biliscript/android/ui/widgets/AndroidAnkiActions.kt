package com.biliscript.android.ui.widgets

import android.content.Intent
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import com.biliscript.android.ReaderApplication
import com.biliscript.android.export.ArtifactExporter
import com.biliscript.mobile.widgets.AnkiAction
import com.biliscript.mobile.widgets.AnkiActions
import com.biliscript.mobile.widgets.NativeCardsData
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import java.io.File

@Composable
internal fun rememberAndroidAnkiActions(
    data: NativeCardsData,
    videoTitle: String,
    onShareTsvFile: ((File, Intent) -> Unit)? = null
): AnkiActions {
    val context = LocalContext.current
    val haptic = LocalHapticFeedback.current
    val scope = rememberCoroutineScope()
    var exportNotice by remember(data) { mutableStateOf<String?>(null) }
    var exportError by remember(data) { mutableStateOf(false) }
    var exportingAction by remember(data) { mutableStateOf<AnkiAction?>(null) }

    val reader = (context.applicationContext as ReaderApplication).reader
    var pendingSave by remember(data) { mutableStateOf<AnkiExport?>(null) }

    fun export(action: AnkiAction, write: suspend (AnkiExport) -> Unit) {
        if (exportingAction != null) return
        exportingAction = action
        exportNotice = null
        scope.launch {
            try {
                val file = pendingSave ?: reader.buildAnkiExport(data, videoTitle)
                pendingSave = null
                write(file)
                exportError = false
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                pendingSave = null
                exportError = true
                exportNotice = "无法导出 Anki 文件，请重试。"
            } finally {
                exportingAction = null
            }
        }
    }

    val safLauncher = rememberLauncherForActivityResult(
        contract = ArtifactExporter.CreateDocumentWithMimeContract
    ) { uri ->
        if (uri == null) {
            pendingSave = null
            return@rememberLauncherForActivityResult
        }
        export(AnkiAction.SAVE) { file ->
            ArtifactExporter.writeToSafUri(context, uri) {
                file.content.toByteArray(Charsets.UTF_8)
            }.getOrThrow()
            exportNotice = "已保存 ${file.filename}"
            haptic.performHapticFeedback(HapticFeedbackType.Confirm)
        }
    }

    return AnkiActions(
        busy = exportingAction,
        notice = exportNotice,
        error = exportError,
        share = {
            export(AnkiAction.SHARE) { file ->
                val shared = ArtifactExporter.shareTempFile(
                    context = context,
                    fileName = file.filename,
                    mimeType = ANKI_TSV_MIME_TYPE,
                    chooserTitle = "分享 Anki 闪卡",
                    bytesProvider = { file.content.toByteArray(Charsets.UTF_8) },
                    onDispatchIntent = onShareTsvFile
                ).getOrThrow()
                exportNotice = "已准备分享 ${shared.name}"
            }
        },
        save = {
            export(AnkiAction.SAVE) { file ->
                ArtifactExporter.launchSafCreateDocument(
                    launcher = safLauncher,
                    fileName = file.filename,
                    mimeType = ANKI_TSV_MIME_TYPE
                ).getOrThrow()
                pendingSave = file
            }
        }
    )
}
