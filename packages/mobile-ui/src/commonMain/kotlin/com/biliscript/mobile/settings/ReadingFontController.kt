package com.biliscript.mobile.settings

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.text.font.FontFamily
import com.biliscript.mobile.settings.ReadingFontFile.ACTIVE
import com.biliscript.mobile.settings.ReadingFontFile.INACTIVE
import com.biliscript.mobile.settings.ReadingFontFile.PARTIAL
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable

@Serializable
internal data class ReadingFontManifest(
    val url: String,
    val archiveBytes: Long,
    val offset: Long,
    val compressedBytes: Long,
    val bytes: Long,
    val sha256: String,
    val licenseUrl: String,
    val sample: String
) {
    val range get() = "$offset-${offset + compressedBytes - 1}"

    fun accepts(status: Int, contentRange: String?, contentLength: Long): Boolean =
        status == 206 && contentRange == "bytes $range/$archiveBytes" && contentLength == compressedBytes
}

// 同一目录内原子重命名。文件名同时记录选中状态，下载中断不会切换正在使用的字体。
internal enum class ReadingFontFile(val filename: String) {
    ACTIVE("MiSansVF.ttf"), INACTIVE("MiSansVF.ttf.disabled"), PARTIAL("MiSansVF.ttf.part")
}

internal interface ReadingFontFiles {
    val source: ReadingFontManifest
    fun exists(file: ReadingFontFile): Boolean
    fun delete(file: ReadingFontFile)
    fun move(from: ReadingFontFile, to: ReadingFontFile)
    fun load(file: ReadingFontFile): FontFamily
    suspend fun download(file: ReadingFontFile, progress: (Int) -> Unit): FontFamily
}

internal open class ReadingFontController(
    private val files: ReadingFontFiles,
    private val dispatcher: CoroutineDispatcher
) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    val source get() = files.source
    var activeFamily by mutableStateOf<FontFamily?>(null)
        private set
    var installed by mutableStateOf(false)
        private set
    var busy by mutableStateOf(false)
        private set
    var progress by mutableStateOf<Int?>(null)
        private set
    var error by mutableStateOf<String?>(null)
        private set

    init {
        change("本机 MiSans 文件不可用，请重新下载。") {
            files.delete(PARTIAL)
            if (files.exists(ACTIVE)) files.load(ACTIVE) else null
        }
    }

    fun useMiSans() {
        if (!installed || activeFamily != null) return
        change("无法启用 MiSans，请删除字体后重新下载。") {
            val family = files.load(INACTIVE)
            files.move(INACTIVE, ACTIVE)
            family
        }
    }

    fun useSystem() {
        if (activeFamily == null) return
        change("无法切换到系统字体，请稍后重试。") {
            files.move(ACTIVE, INACTIVE)
            null
        }
    }

    fun download() {
        if (installed || busy) return
        progress = 0
        change("MiSans 下载或校验失败，请检查网络和可用空间后重试。") {
            try {
                val family = files.download(PARTIAL) { progress = it }
                files.move(PARTIAL, ACTIVE)
                family
            } finally {
                files.delete(PARTIAL)
            }
        }
    }

    fun delete() {
        change("无法删除 MiSans，请稍后重试。") {
            files.delete(ACTIVE)
            files.delete(INACTIVE)
            null
        }
    }

    private fun change(message: String, action: suspend () -> FontFamily?) {
        if (busy) return
        busy = true
        error = null
        scope.launch {
            try {
                val (family, available) = withContext(dispatcher) {
                    val next = action()
                    next to (next != null || files.exists(INACTIVE))
                }
                activeFamily = family
                installed = available
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                error = message
            } finally {
                busy = false
                progress = null
            }
        }
    }
}
