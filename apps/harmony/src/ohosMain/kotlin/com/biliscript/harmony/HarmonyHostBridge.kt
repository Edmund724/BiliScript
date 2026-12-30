@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class, kotlin.experimental.ExperimentalNativeApi::class)

package com.biliscript.harmony

import kotlinx.cinterop.*
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.json.*

internal typealias NativeHostDispatch = CPointer<CFunction<(Int, CPointer<ByteVar>) -> Unit>>

internal data class HarmonyHostPaths(
    val databaseDir: String,
    val cacheDir: String,
    val bundleName: String,
    val versionName: String,
    val versionCode: Int
)

internal data class HarmonySharedPayload(
    val serial: Long,
    val rawText: String
)

internal class HarmonyHostResult(
    val ok: Boolean,
    val cancelled: Boolean = false,
    val error: String? = null,
    val content: String? = null
)

internal object HarmonyHostBridge {
    private var dispatcher: NativeHostDispatch? = null
    private var requestSerial = 0
    private var shareSerial = 0L
    private val pending = mutableMapOf<Int, CompletableDeferred<HarmonyHostResult>>()

    private val _paths = MutableStateFlow<HarmonyHostPaths?>(null)
    val paths: StateFlow<HarmonyHostPaths?> = _paths.asStateFlow()

    private val _incomingShare = MutableStateFlow<HarmonySharedPayload?>(null)
    val incomingShare: StateFlow<HarmonySharedPayload?> = _incomingShare.asStateFlow()

    private val _appForeground = MutableStateFlow(true)
    val appForeground: StateFlow<Boolean> = _appForeground.asStateFlow()

    fun init(
        databaseDir: String,
        cacheDir: String,
        bundleName: String,
        versionName: String,
        versionCode: Int,
        dispatch: NativeHostDispatch?
    ) {
        _paths.value = HarmonyHostPaths(databaseDir, cacheDir, bundleName, versionName, versionCode)
        dispatcher = dispatch
        runCatching { HarmonyExportTempFiles(cacheDir).cleanupAll() }
    }

    fun updateForeground(foreground: Boolean) {
        _appForeground.value = foreground
    }

    fun deliverSharedPayload(rawText: String) {
        _incomingShare.value = HarmonySharedPayload(++shareSerial, rawText)
    }

    fun consumeSharedPayload(serial: Long) {
        if (_incomingShare.value?.serial == serial) {
            _incomingShare.value = null
        }
    }

    fun completeAction(requestId: Int, resultJson: String) {
        val deferred = pending.remove(requestId) ?: return
        val parsed = runCatching {
            val obj = Json.parseToJsonElement(resultJson).jsonObject
            HarmonyHostResult(
                ok = obj["ok"]?.jsonPrimitive?.booleanOrNull == true,
                cancelled = obj["cancelled"]?.jsonPrimitive?.booleanOrNull == true,
                error = obj["error"]?.jsonPrimitive?.contentOrNull,
                content = obj["content"]?.jsonPrimitive?.contentOrNull
            )
        }.getOrElse {
            HarmonyHostResult(ok = false, error = "宿主回调解析失败")
        }
        deferred.complete(parsed)
    }

    suspend fun invokeHost(payload: JsonObject): HarmonyHostResult = withContext(Dispatchers.Main.immediate) {
        val call = dispatcher ?: return@withContext HarmonyHostResult(ok = false, error = "宿主能力尚未初始化")
        val id = ++requestSerial
        val deferred = CompletableDeferred<HarmonyHostResult>()
        pending[id] = deferred
        try {
            memScoped { call(id, payload.toString().cstr.ptr) }
            deferred.await()
        } finally {
            pending.remove(id)
        }
    }

    suspend fun createReceiver(): String =
        checkNotNull(invokeHost(buildJsonObject { put("action", "createReceiver") }).content)

    suspend fun scanTransfer(): HarmonyHostResult = invokeHost(buildJsonObject { put("action", "scanTransfer") })

    suspend fun openTransfer(code: String, qr: String): String = checkNotNull(invokeHost(
        buildJsonObject {
            put("action", "openTransfer")
            put("code", code)
            put("text", qr)
        }
    ).content)

    suspend fun copyText(text: String): HarmonyHostResult = invokeHost(
        buildJsonObject {
            put("action", "copyText")
            put("text", text)
        }
    )

    suspend fun shareText(text: String, title: String): HarmonyHostResult = invokeHost(
        buildJsonObject {
            put("action", "shareText")
            put("text", text)
            put("title", title)
        }
    )

    // 写出沙箱临时文件并交由系统分享，无论成功、用户取消还是失败都在 finally 删除临时文件。
    suspend fun shareBytesAsTempFile(fileName: String, bytes: ByteArray, mime: String, title: String): HarmonyHostResult {
        val cacheDir = _paths.value?.cacheDir ?: return HarmonyHostResult(ok = false, error = "沙箱目录不可用")
        val temp = HarmonyExportTempFiles(cacheDir)
        val path = temp.writeTempFile(fileName, bytes)
        return try {
            invokeHost(
                buildJsonObject {
                    put("action", "shareFile")
                    put("path", path)
                    put("fileName", fileName)
                    put("mime", mime)
                    put("title", title)
                }
            )
        } finally {
            temp.deleteFile(path)
        }
    }

    // 写出沙箱临时文件并交给 DocumentViewPicker 另存为；取消或完成后均立即清理临时文件。
    suspend fun saveBytesAsFile(fileName: String, bytes: ByteArray, mime: String): HarmonyHostResult {
        val cacheDir = _paths.value?.cacheDir ?: return HarmonyHostResult(ok = false, error = "沙箱目录不可用")
        val temp = HarmonyExportTempFiles(cacheDir)
        val path = temp.writeTempFile(fileName, bytes)
        return try {
            invokeHost(
                buildJsonObject {
                    put("action", "saveFile")
                    put("path", path)
                    put("fileName", fileName)
                    put("mime", mime)
                }
            )
        } finally {
            temp.deleteFile(path)
        }
    }

    suspend fun openUrl(url: String): HarmonyHostResult {
        if (!url.startsWith("https://")) return HarmonyHostResult(ok = false, error = "仅支持打开 HTTPS 链接")
        return invokeHost(
            buildJsonObject {
                put("action", "openUrl")
                put("url", url)
            }
        )
    }

    suspend fun dictationHost(
        op: String,
        id: String? = null,
        maxSeconds: Int? = null
    ): HarmonyHostResult = invokeHost(
        buildJsonObject {
            put("action", "dictation")
            put("op", op)
            id?.let { put("id", it) }
            maxSeconds?.let { put("maxSeconds", it) }
        }
    )
}

@CName("HarmonyInitHost")
fun harmonyInitHost(
    databaseDir: String,
    cacheDir: String,
    bundleName: String,
    versionName: String,
    versionCode: Int,
    dispatch: COpaquePointer?
) {
    HarmonyHostBridge.init(
        databaseDir = databaseDir,
        cacheDir = cacheDir,
        bundleName = bundleName,
        versionName = versionName,
        versionCode = versionCode,
        dispatch = dispatch?.reinterpret()
    )
}

@CName("HarmonyCompleteHostAction")
fun harmonyCompleteHostAction(requestId: Int, resultJson: String) {
    HarmonyHostBridge.completeAction(requestId, resultJson)
}

@CName("HarmonyDeliverSharedPayload")
fun harmonyDeliverSharedPayload(rawText: String) {
    HarmonyHostBridge.deliverSharedPayload(rawText)
}

@CName("HarmonyUpdateForeground")
fun harmonyUpdateForeground(foreground: Int) {
    HarmonyHostBridge.updateForeground(foreground != 0)
}
