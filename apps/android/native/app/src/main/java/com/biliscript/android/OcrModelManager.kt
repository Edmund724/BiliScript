package com.biliscript.android

import android.content.Context
import java.io.Closeable
import java.io.File
import java.io.IOException
import java.security.MessageDigest
import java.util.Locale
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import org.json.JSONObject

internal enum class OcrModelPhase(val wire: String) {
    NOT_INSTALLED("not-installed"),
    DOWNLOADING("downloading"),
    VERIFYING("verifying"),
    READY("ready"),
    ERROR("error")
}

internal enum class OcrModelSource(val id: String, val label: String) {
    MODELSCOPE("modelscope", "ModelScope（国内直连）"),
    HF_MIRROR("hf-mirror", "HF 镜像（hf-mirror.com）"),
    HUGGINGFACE("huggingface", "HuggingFace（官方源）");

    fun fileUrl(file: OcrModelFileSpec): String = when (this) {
        MODELSCOPE -> "https://www.modelscope.cn/models/PaddlePaddle/" + file.modelscope
        HF_MIRROR -> "https://hf-mirror.com/PaddlePaddle/" + file.hfMirror + "?download=true"
        HUGGINGFACE -> "https://huggingface.co/PaddlePaddle/" + file.huggingface + "?download=true"
    }

    companion object {
        val fallbackOrder = listOf(MODELSCOPE, HF_MIRROR, HUGGINGFACE)

        fun fromId(id: String): OcrModelSource = entries.firstOrNull { it.id == id } ?: MODELSCOPE

        fun alternateTo(source: OcrModelSource): OcrModelSource? {
            val index = fallbackOrder.indexOf(source)
            if (index < 0) return null
            return fallbackOrder.drop(index + 1).firstOrNull() ?: fallbackOrder.firstOrNull { it != source }
        }
    }
}

internal data class OcrModelSnapshot(
    val name: String = "",
    val phase: OcrModelPhase = OcrModelPhase.NOT_INSTALLED,
    val sourceId: String = OcrModelSource.MODELSCOPE.id,
    val installedBytes: Long = 0,
    val totalBytes: Long = 0,
    val downloadedBytes: Long = 0,
    val progress: Float = 0f,
    val speedBytesPerSec: Long = 0,
    val error: String? = null
)

internal data class OcrModelFileSpec(
    val name: String,
    val bytes: Long,
    val sha256: String,
    val modelscope: String,
    val hfMirror: String,
    val huggingface: String
)

internal data class OcrModelSpec(
    val id: String,
    val name: String,
    val files: List<OcrModelFileSpec>
) {
    val totalBytes: Long = files.sumOf { it.bytes }
}

internal fun formatOcrModelSize(bytes: Long): String =
    String.format(Locale.US, "%.1f MB", bytes.coerceAtLeast(0L) / 1_000_000.0)

internal fun formatOcrModelSpeed(bytesPerSec: Long): String {
    if (bytesPerSec <= 0L) return ""
    return if (bytesPerSec >= 1_000_000L) {
        String.format(Locale.US, "%.1f MB/s", bytesPerSec / 1_000_000.0)
    } else {
        "${(bytesPerSec / 1024L).coerceAtLeast(1L)} KB/s"
    }
}

internal class OcrModelManager(context: Context, http: NativeHttp) : Closeable {
    private class ActiveDownload(
        val spec: OcrModelSpec,
        initialSource: OcrModelSource
    ) {
        @Volatile var source: OcrModelSource = initialSource
        val exchange = HttpExchange()
        val done = CompletableDeferred<Unit>()
        @Volatile var cancelRequested = false
        var completedBytes = 0L
        var inFileBytes = 0L
        var speedBytesPerSec = 0L
        var lastPublishNanos = 0L
        var lastSampleNanos = System.nanoTime()
        var lastSampleBytes = 0L
    }

    private val directory = context.noBackupFilesDir.resolve("ocr")
    private val network = http.fork()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val lock = Any()
    private var spec: OcrModelSpec? = null
    private var activeDownload: ActiveDownload? = null
    private var activeUsers = 0
    private var closed = false
    private val _state = MutableStateFlow(OcrModelSnapshot())
    val state: StateFlow<OcrModelSnapshot> = _state.asStateFlow()

    fun configure(json: JSONObject) {
        val parsed = parseSpec(json)
        synchronized(lock) {
            spec = parsed
            val current = _state.value
            _state.value = current.copy(
                name = parsed.name,
                totalBytes = parsed.totalBytes,
                installedBytes = if (current.phase == OcrModelPhase.READY) parsed.totalBytes else current.installedBytes
            )
        }
    }

    fun refresh() {
        synchronized(lock) {
            if (closed || activeDownload != null) return
            val currentSpec = spec ?: return
            val current = _state.value
            val installed = isInstalled(currentSpec)
            _state.value = when {
                installed -> current.copy(
                    name = currentSpec.name,
                    phase = OcrModelPhase.READY,
                    installedBytes = currentSpec.totalBytes,
                    totalBytes = currentSpec.totalBytes,
                    downloadedBytes = currentSpec.totalBytes,
                    progress = 1f,
                    speedBytesPerSec = 0,
                    error = null
                )
                current.phase == OcrModelPhase.ERROR -> current.copy(
                    name = currentSpec.name,
                    totalBytes = currentSpec.totalBytes
                )
                else -> OcrModelSnapshot(
                    name = currentSpec.name,
                    sourceId = current.sourceId,
                    totalBytes = currentSpec.totalBytes
                )
            }
        }
    }

    fun startDownload(sourceId: String) {
        synchronized(lock) {
            if (closed) return
            val currentSpec = checkNotNull(spec) { "画面字幕模型清单未加载，请重试。" }
            if (activeDownload != null) return
            if (isInstalled(currentSpec)) {
                _state.value = OcrModelSnapshot(
                    name = currentSpec.name,
                    phase = OcrModelPhase.READY,
                    sourceId = OcrModelSource.fromId(sourceId).id,
                    installedBytes = currentSpec.totalBytes,
                    totalBytes = currentSpec.totalBytes,
                    downloadedBytes = currentSpec.totalBytes,
                    progress = 1f
                )
                return
            }
            startDownloadLocked(currentSpec, OcrModelSource.fromId(sourceId))
        }
    }

    suspend fun acquire(specJson: JSONObject): File {
        configure(specJson)
        var readyDirectory: File? = null
        var download: ActiveDownload? = null
        synchronized(lock) {
            if (closed) throw CancellationException("画面字幕模型管理器已关闭。")
            val currentSpec = checkNotNull(spec)
            if (isInstalled(currentSpec)) {
                activeUsers += 1
                readyDirectory = directory
            } else {
                download = activeDownload ?: startDownloadLocked(
                    currentSpec,
                    OcrModelSource.fromId(_state.value.sourceId)
                )
            }
        }
        readyDirectory?.let { return it }
        try {
            download!!.done.await()
        } catch (_: CancellationException) {
            currentCoroutineContext().ensureActive()
            throw IOException("画面字幕模型下载已取消。")
        }
        synchronized(lock) {
            if (closed) throw CancellationException("画面字幕模型管理器已关闭。")
            val currentSpec = checkNotNull(spec)
            if (!filesPresent(currentSpec)) throw IOException("画面字幕模型文件不完整。")
            activeUsers += 1
        }
        return directory
    }

    fun release() {
        synchronized(lock) {
            if (activeUsers > 0) activeUsers -= 1
        }
    }

    suspend fun cancel() {
        val download = synchronized(lock) { activeDownload } ?: return
        cancelDownload(download)
        awaitCancelled(download)
    }

    suspend fun delete() {
        val download = synchronized(lock) { activeDownload }
        if (download != null) {
            cancelDownload(download)
            awaitCancelled(download)
        }
        synchronized(lock) {
            if (activeUsers > 0) throw IllegalStateException("正在识别画面字幕，暂时无法删除模型。")
            directory.deleteRecursively()
            val currentSpec = spec
            val sourceId = _state.value.sourceId
            _state.value = if (currentSpec != null) {
                OcrModelSnapshot(
                    name = currentSpec.name,
                    phase = OcrModelPhase.NOT_INSTALLED,
                    sourceId = sourceId,
                    totalBytes = currentSpec.totalBytes
                )
            } else {
                OcrModelSnapshot(sourceId = sourceId)
            }
        }
    }

    private fun startDownloadLocked(spec: OcrModelSpec, source: OcrModelSource): ActiveDownload {
        val download = ActiveDownload(spec, source)
        activeDownload = download
        _state.value = OcrModelSnapshot(
            name = spec.name,
            phase = OcrModelPhase.DOWNLOADING,
            sourceId = source.id,
            totalBytes = spec.totalBytes,
            progress = 0f
        )
        scope.launch { runDownload(spec, download) }
        return download
    }

    private fun cancelDownload(download: ActiveDownload) {
        download.cancelRequested = true
        download.exchange.close()
    }

    private suspend fun awaitCancelled(download: ActiveDownload) {
        try {
            download.done.await()
        } catch (_: CancellationException) {
            currentCoroutineContext().ensureActive()
        } catch (_: IOException) {
        }
    }

    private suspend fun runDownload(spec: OcrModelSpec, download: ActiveDownload) {
        var failure: Throwable? = null
        try {
            withContext(Dispatchers.IO) { downloadAll(spec, download) }
            synchronized(lock) {
                if (activeDownload === download) activeDownload = null
                if (!closed) {
                    _state.value = OcrModelSnapshot(
                        name = spec.name,
                        phase = OcrModelPhase.READY,
                        sourceId = download.source.id,
                        installedBytes = spec.totalBytes,
                        totalBytes = spec.totalBytes,
                        downloadedBytes = spec.totalBytes,
                        progress = 1f
                    )
                }
            }
            download.done.complete(Unit)
        } catch (error: Throwable) {
            failure = error
            val cancelled = download.cancelRequested || closed || error is CancellationException
            synchronized(lock) {
                if (activeDownload === download) activeDownload = null
                if (!closed) {
                    _state.value = if (cancelled) {
                        OcrModelSnapshot(
                            name = spec.name,
                            phase = OcrModelPhase.NOT_INSTALLED,
                            sourceId = download.source.id,
                            totalBytes = spec.totalBytes
                        )
                    } else {
                        val completed = download.completedBytes.coerceAtMost(spec.totalBytes)
                        _state.value.copy(
                            phase = OcrModelPhase.ERROR,
                            sourceId = download.source.id,
                            downloadedBytes = completed,
                            progress = if (spec.totalBytes > 0) completed.toFloat() / spec.totalBytes else 0f,
                            speedBytesPerSec = 0,
                            error = error.message?.takeIf { it.isNotBlank() }
                                ?: "画面字幕模型下载失败，请检查网络连接或切换下载源后重试。"
                        )
                    }
                }
            }
            download.done.completeExceptionally(
                if (cancelled) CancellationException("下载已取消") else IOException(failure.message ?: "画面字幕模型下载失败。")
            )
        } finally {
            download.exchange.close()
        }
    }

    private fun downloadAll(spec: OcrModelSpec, download: ActiveDownload) {
        if (!directory.mkdirs() && !directory.isDirectory) throw IOException("无法创建模型目录。")
        val installed = mutableSetOf<String>()
        var completed = 0L
        for (file in spec.files) {
            checkActive(download)
            val target = directory.resolve(file.name)
            if (matches(target, file) { checkActive(download) }) {
                installed += file.name
                completed += file.bytes
            } else {
                target.delete()
            }
        }
        download.completedBytes = completed
        download.lastSampleBytes = completed
        download.lastSampleNanos = System.nanoTime()
        if (installed.size == spec.files.size) {
            verifyAll(spec, download)
            return
        }
        publishProgress(spec, download, force = true)
        val sources = listOf(download.source) + OcrModelSource.fallbackOrder.filter { it != download.source }
        var lastError: Throwable? = null
        for (source in sources) {
            checkActive(download)
            if (download.source != source) {
                download.source = source
                download.inFileBytes = 0L
                download.lastSampleBytes = download.completedBytes
                download.lastSampleNanos = System.nanoTime()
                download.speedBytesPerSec = 0L
                publishProgress(spec, download, force = true)
            }
            try {
                for (file in spec.files) {
                    if (file.name in installed) continue
                    checkActive(download)
                    download.inFileBytes = 0L
                    publishProgress(spec, download, force = true)
                    val temp = File.createTempFile("ocr-", ".part", directory)
                    try {
                        fetchFile(file, source, temp, download) { read ->
                            download.inFileBytes = read
                            publishProgress(spec, download)
                        }
                        checkActive(download)
                        if (!matches(temp, file) { checkActive(download) }) throw IOException("模型文件校验失败。")
                        val target = directory.resolve(file.name)
                        if (!temp.renameTo(target)) {
                            target.delete()
                            if (!temp.renameTo(target)) throw IOException("无法保存模型文件。")
                        }
                        installed += file.name
                        download.completedBytes += file.bytes
                        download.inFileBytes = 0L
                        publishProgress(spec, download, force = true)
                    } finally {
                        temp.delete()
                    }
                }
                verifyAll(spec, download)
                return
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Throwable) {
                checkActive(download)
                lastError = error
                download.inFileBytes = 0L
                download.speedBytesPerSec = 0L
                publishProgress(spec, download, force = true)
            }
        }
        throw lastError ?: IOException("画面字幕模型下载失败，请检查网络连接后重试。")
    }

    private fun verifyAll(spec: OcrModelSpec, download: ActiveDownload) {
        synchronized(lock) {
            if (activeDownload === download && !closed) {
                _state.value = _state.value.copy(
                    phase = OcrModelPhase.VERIFYING,
                    downloadedBytes = spec.totalBytes,
                    progress = 1f,
                    speedBytesPerSec = 0,
                    error = null
                )
            }
        }
        for (file in spec.files) {
            checkActive(download)
            if (!matches(directory.resolve(file.name), file) { checkActive(download) }) {
                throw IOException("模型文件校验失败，请重试下载。")
            }
        }
    }

    private fun fetchFile(
        file: OcrModelFileSpec,
        source: OcrModelSource,
        target: File,
        download: ActiveDownload,
        onProgress: (Long) -> Unit
    ) {
        var url = source.fileUrl(file).toHttpUrl()
        var redirects = 0
        while (true) {
            checkActive(download)
            requireAllowedHost(url)
            val response = network.openModel(download.exchange, url.toString())
            try {
                if (response.isRedirect) {
                    redirects += 1
                    if (redirects > 10) throw IOException("模型下载重定向次数过多。")
                    val location = response.header("Location") ?: throw IOException("模型下载重定向缺少地址。")
                    url = url.resolve(location) ?: throw IOException("模型下载重定向地址无效。")
                    continue
                }
                if (response.code != 200) throw IOException("模型下载失败（HTTP ${response.code}）。")
                val body = response.body ?: throw IOException("模型下载响应为空。")
                val length = body.contentLength()
                if (length != -1L && length != file.bytes) throw IOException("模型文件长度不匹配。")
                target.parentFile?.mkdirs()
                target.outputStream().use { output ->
                    val input = body.byteStream()
                    val buffer = ByteArray(32 * 1024)
                    var readInFile = 0L
                    while (readInFile < file.bytes) {
                        checkActive(download)
                        val remaining = file.bytes - readInFile
                        val n = input.read(buffer, 0, minOf(buffer.size.toLong(), remaining).toInt())
                        if (n <= 0) throw IOException("模型文件提前结束。")
                        output.write(buffer, 0, n)
                        readInFile += n
                        onProgress(readInFile)
                    }
                    if (input.read() != -1) throw IOException("模型文件长度超出清单。")
                    onProgress(readInFile)
                }
                return
            } finally {
                response.close()
            }
        }
    }

    private fun requireAllowedHost(url: HttpUrl) {
        require(
            url.username.isEmpty() && url.password.isEmpty() &&
                (url.belongsTo("modelscope.cn") || url.belongsTo("hf-mirror.com") ||
                    url.belongsTo("huggingface.co") || url.belongsTo("hf.co"))
        ) { "模型下载地址不在允许的下载源内。" }
    }

    private fun publishProgress(spec: OcrModelSpec, download: ActiveDownload, force: Boolean = false) {
        val now = System.nanoTime()
        if (!force && now - download.lastPublishNanos < 100_000_000L) return
        val downloaded = (download.completedBytes + download.inFileBytes).coerceAtMost(spec.totalBytes)
        if (now - download.lastSampleNanos >= 500_000_000L) {
            val elapsed = now - download.lastSampleNanos
            val delta = downloaded - download.lastSampleBytes
            download.speedBytesPerSec = if (delta > 0 && elapsed > 0) delta * 1_000_000_000L / elapsed else 0L
            download.lastSampleNanos = now
            download.lastSampleBytes = downloaded
        }
        download.lastPublishNanos = now
        synchronized(lock) {
            if (activeDownload !== download || closed) return
            _state.value = _state.value.copy(
                phase = OcrModelPhase.DOWNLOADING,
                sourceId = download.source.id,
                totalBytes = spec.totalBytes,
                downloadedBytes = downloaded,
                progress = if (spec.totalBytes > 0) downloaded.toFloat() / spec.totalBytes else 0f,
                speedBytesPerSec = download.speedBytesPerSec,
                error = null
            )
        }
    }

    private fun checkActive(download: ActiveDownload) {
        if (download.cancelRequested || closed) throw CancellationException("下载已取消。")
    }

    private fun isInstalled(spec: OcrModelSpec): Boolean =
        spec.files.all { matches(directory.resolve(it.name), it) }

    private fun filesPresent(spec: OcrModelSpec): Boolean =
        spec.files.all { file ->
            val target = directory.resolve(file.name)
            target.isFile && target.length() == file.bytes
        }

    private fun matches(
        file: File,
        spec: OcrModelFileSpec,
        check: () -> Unit = {}
    ): Boolean {
        if (!file.isFile || file.length() != spec.bytes) return false
        val hash = MessageDigest.getInstance("SHA-256")
        try {
            file.inputStream().use { input ->
                val buffer = ByteArray(32 * 1024)
                while (true) {
                    check()
                    val n = input.read(buffer)
                    if (n < 0) break
                    hash.update(buffer, 0, n)
                }
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: IOException) {
            return false
        }
        return hash.digest().toHexString() == spec.sha256
    }

    override fun close() {
        synchronized(lock) {
            if (closed) return
            closed = true
            activeDownload?.let { download ->
                download.cancelRequested = true
                download.exchange.close()
            }
        }
        scope.cancel()
        network.close()
    }

    private companion object {
        fun parseSpec(json: JSONObject): OcrModelSpec {
            val files = json.getJSONArray("files")
            val parsedFiles = (0 until files.length()).map { index ->
                val entry = files.getJSONObject(index)
                val paths = entry.getJSONObject("remotePath")
                OcrModelFileSpec(
                    name = entry.getString("name"),
                    bytes = entry.getLong("bytes"),
                    sha256 = entry.getString("sha256"),
                    modelscope = paths.getString("modelscope"),
                    hfMirror = paths.getString("hf-mirror"),
                    huggingface = paths.getString("huggingface")
                )
            }
            return OcrModelSpec(
                id = json.getString("id"),
                name = json.getString("name"),
                files = parsedFiles
            )
        }
    }
}
