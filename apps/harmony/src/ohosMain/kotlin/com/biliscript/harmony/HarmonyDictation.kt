@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class, androidx.compose.ui.ExperimentalComposeUiApi::class)

package com.biliscript.harmony

import androidx.compose.runtime.*
import androidx.compose.ui.backhandler.BackHandler
import com.biliscript.mobile.chat.*
import com.biliscript.mobile.core.*
import com.biliscript.mobile.reader.sha256
import kotlin.io.encoding.Base64
import kotlin.uuid.Uuid
import kotlinx.cinterop.*
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.serialization.json.*
import platform.posix.*

internal const val KEY_DICTATION_CONSENT = "dictation_consent_key"

internal interface HarmonyDictationMicrophone {
    suspend fun checkPermission(): Boolean
    suspend fun requestPermission(): Boolean
    suspend fun record(
        maxSeconds: Int,
        released: Deferred<Unit>,
        onFrame: (Int, Float) -> Unit
    ): RecordedSpeech
}

internal object NativeHarmonyMicrophone : HarmonyDictationMicrophone {
    override suspend fun checkPermission(): Boolean =
        HarmonyHostBridge.dictationHost("checkPermission").content == "1"

    override suspend fun requestPermission(): Boolean =
        HarmonyHostBridge.dictationHost("requestPermission").content == "1"

    override suspend fun record(
        maxSeconds: Int,
        released: Deferred<Unit>,
        onFrame: (Int, Float) -> Unit
    ): RecordedSpeech {
        check(!released.isCompleted)
        val id = Uuid.random().toString()
        val started = HarmonyHostBridge.dictationHost("start", id = id, maxSeconds = maxSeconds)
        if (!started.ok) error(started.error ?: "无法启动麦克风录音")
        var finished = false
        try {
            var atLimit = false
            while (!released.isCompleted && !atLimit) {
                currentCoroutineContext().ensureActive()
                val polled = HarmonyHostBridge.dictationHost("poll", id = id)
                if (!polled.ok || polled.cancelled) error("录音已中断")
                val payload = Json.parseToJsonElement(checkNotNull(polled.content)).jsonObject
                if (payload.optBooleanOrFalse("failed") || !payload.optBooleanOrFalse("active")) {
                    error("录音已中断")
                }
                val seconds = payload.optIntFlexible("seconds") ?: 0
                val level = payload.optFiniteDouble("level")?.toFloat() ?: 0f
                atLimit = payload.optBooleanOrFalse("atLimit")
                onFrame(seconds, level)
                if (!atLimit && !released.isCompleted) {
                    withTimeoutOrNull(50) { released.await() }
                }
            }
            currentCoroutineContext().ensureActive()
            val result = HarmonyHostBridge.dictationHost("finish", id = id)
            finished = true
            if (!result.ok) error(result.error ?: "录音保存失败")
            val meta = Json.parseToJsonElement(checkNotNull(result.content)).jsonObject
            val path = checkNotNull(meta.optNonBlankString("path"))
            val bytes = readAndDeleteTempFile(path)
            check(bytes.isNotEmpty())
            return RecordedSpeech(bytes, meta.optBooleanOrFalse("atLimit") || atLimit)
        } finally {
            if (!finished) {
                withContext(NonCancellable) {
                    withTimeoutOrNull(3000) { HarmonyHostBridge.dictationHost("cancel", id = id) }
                }
            }
        }
    }
}

private fun readAndDeleteTempFile(path: String): ByteArray {
    try {
        val file = fopen(path, "rb") ?: error("无法读取临时录音文件")
        try {
            check(fseek(file, 0, SEEK_END) == 0)
            val length = ftell(file).toInt()
            check(length > 0)
            check(fseek(file, 0, SEEK_SET) == 0)
            val output = ByteArray(length)
            output.usePinned { pinned ->
                var offset = 0
                while (offset < length) {
                    val read = fread(pinned.addressOf(offset), 1u, (length - offset).toULong(), file).toInt()
                    check(read > 0)
                    offset += read
                }
            }
            return output
        } finally {
            fclose(file)
        }
    } finally {
        unlink(path)
    }
}

private data class HarmonyDictationTarget(
    val provider: HarmonyAsrProvider,
    val deepSeek: HarmonyModelAuthority?,
    val routes: HarmonyTranscriptionRoutes,
    val explicitProvider: HarmonyAsrProvider?
) {
    fun matches(other: HarmonyDictationTarget): Boolean =
        provider.id == other.provider.id &&
            provider.type == other.provider.type &&
            provider.presetId == other.provider.presetId &&
            provider.baseUrl == other.provider.baseUrl &&
            provider.model == other.provider.model &&
            provider.enabled == other.provider.enabled &&
            provider.revision == other.provider.revision &&
            deepSeek?.providerId == other.deepSeek?.providerId &&
            deepSeek?.baseUrl == other.deepSeek?.baseUrl &&
            deepSeek?.credentialRef == other.deepSeek?.credentialRef

    // worker 可能在凭据失效时改选其他平台，录音前与上传前均核对目标服务与授权键一致。
    fun allowsDictation(key: String): Boolean {
        if (!provider.enabled || (provider.type == "deepseek-asr" && deepSeek == null)) return false
        val parts = runCatching {
            Json.parseToJsonElement(key).jsonArray.map { it.jsonPrimitive.content }
        }.getOrNull() ?: return false
        val origin = "https://" + provider.baseUrl.removePrefix("https://").substringBefore('/').lowercase().removeSuffix(":443")
        return parts.size == 4 &&
            parts[0] == provider.type &&
            parts[1] == provider.id &&
            parts[2] == origin &&
            (explicitProvider == null || parts[3] == provider.model)
    }
}

internal class HarmonyDictationService(
    private val asrStore: HarmonyAsrStore,
    private val modelStore: HarmonyModelStore,
    private val workerSource: String,
    private val loopbackRoutes: Map<String, String> = emptyMap()
) {
    private var prepared: HarmonyDictationTarget? = null

    private fun savedConsent(): String? = modelStore.readRawSetting(KEY_DICTATION_CONSENT)

    private fun resolveTarget(): HarmonyDictationTarget {
        val aiSnapshot = modelStore.readSnapshot()
        val asrSnapshot = asrStore.readSnapshot(aiSnapshot)
        if (asrSnapshot.requiresBillingConfirm) {
            throw DictationNotice("请先在字幕识别设置中确认硅基流动付费模型计费，或切换免费模型。")
        }
        val deepSeek = aiSnapshot.items.firstOrNull(::isHarmonyOfficialDeepSeekAi)?.let {
            modelStore.authorityForSaved(it.id)
        }
        val active = asrSnapshot.effectiveProvider
        val effective = when {
            active != null -> active
            deepSeek != null -> HarmonyAsrProvider(
                id = "deepseek-asr",
                name = "DeepSeek",
                presetId = "deepseek-asr",
                type = "deepseek-asr",
                baseUrl = HARMONY_DEEPSEEK_ASR_BASE,
                model = "",
                models = emptyList(),
                enabled = true,
                requiresKey = true,
                supportsTimestamps = true,
                revision = deepSeek.credentialRef,
                hasSavedKey = true
            )
            else -> HarmonyAsrProvider(
                id = "bcut-asr",
                name = "必剪",
                presetId = "bcut-asr",
                type = "bcut-asr",
                baseUrl = HARMONY_BCUT_ASR_BASE,
                model = "bcut-asr",
                models = listOf("bcut-asr"),
                enabled = true,
                requiresKey = false,
                supportsTimestamps = true,
                revision = "bcut-asr",
                hasSavedKey = false
            )
        }
        val targetDeepSeek = if (effective.type == "deepseek-asr") {
            deepSeek ?: throw DictationNotice("请先在模型设置中配置 DeepSeek 官方密钥。")
        } else null
        val routes = try {
            HarmonyTranscriptionRoutes(effective, asrStore, targetDeepSeek)
        } catch (_: Exception) {
            throw DictationNotice("所选语音识别服务凭据不可用，请检查设置后重试。")
        }
        return HarmonyDictationTarget(
            provider = effective,
            deepSeek = targetDeepSeek,
            routes = routes,
            explicitProvider = active
        )
    }

    private fun workerConfigPayload(target: HarmonyDictationTarget, extra: JsonObjectBuilder.() -> Unit = {}): JsonObject =
        buildJsonObject {
            putJsonArray("ai") { target.deepSeek?.let { add(it.toWorkerProviderJson()) } }
            putJsonArray("asr") { target.explicitProvider?.let { add(target.routes.workerProvider()) } }
            put("activeAsrProviderId", target.explicitProvider?.id.orEmpty())
            extra()
        }

    suspend fun prepare(): DictationPlatform {
        prepared = null
        val target = resolveTarget()
        val consent = savedConsent()
        val raw = withIsolatedJsvm(workerSource, name = "BiliScript-DictationPrep") { js ->
            js.evaluateWorkerJson(
                workerConfigPayload(target) { consent?.let { put("consent", it) } },
                """
                const {settings} = biliscriptCore;
                await settings.saveProviders("ai", input.ai);
                await settings.saveProviders("asr", input.asr);
                await settings.saveSettings({ activeAsrProviderId: input.activeAsrProviderId });
                const target = await biliscriptCore.prepareDictation();
                return JSON.stringify({...target, confirmed: input.consent === target.key});
                """.trimIndent()
            )
        }
        val parsed = Json.parseToJsonElement(raw).jsonObject
        parsed.optNonBlankString("error")?.let { throw DictationNotice(it) }
        val key = checkNotNull(parsed.optNonBlankString("key"))
        if (!target.allowsDictation(key)) {
            throw DictationNotice("所选语音转写平台不可用，请检查密钥或在「字幕识别」中重新选择平台。")
        }
        currentCoroutineContext().ensureActive()
        prepared = target
        return DictationPlatform(
            key = key,
            maxSeconds = parsed.getValue("maxSeconds").jsonPrimitive.int,
            notice = parsed.getValue("notice").jsonPrimitive.content,
            confirmed = parsed.getValue("confirmed").jsonPrimitive.boolean
        )
    }

    private fun requireMatchingTarget(key: String): HarmonyDictationTarget {
        val initial = prepared ?: throw DictationNotice("语音识别服务已变更，请重新确认后录音。")
        val current = resolveTarget()
        if (!current.matches(initial) || !current.allowsDictation(key)) {
            throw DictationNotice("语音识别服务已变更，请重新确认后录音。")
        }
        return current
    }

    suspend fun confirm(key: String) {
        val target = requireMatchingTarget(key)
        val raw = withIsolatedJsvm(workerSource, name = "BiliScript-DictationConfirm") { js ->
            js.evaluateWorkerJson(
                workerConfigPayload(target) { put("key", key) },
                """
                const {settings} = biliscriptCore;
                await settings.saveProviders("ai", input.ai);
                await settings.saveProviders("asr", input.asr);
                await settings.saveSettings({ activeAsrProviderId: input.activeAsrProviderId });
                return JSON.stringify(await biliscriptCore.confirmDictation(input.key));
                """.trimIndent()
            )
        }
        val parsed = Json.parseToJsonElement(raw)
        if (parsed is JsonObject) parsed.optNonBlankString("error")?.let { throw DictationNotice(it) }
        check(parsed.jsonPrimitive.boolean)
        currentCoroutineContext().ensureActive()
        requireMatchingTarget(key)
        modelStore.writeRawSetting(KEY_DICTATION_CONSENT, key)
    }

    // 每次听写识别都在独立 JSVM 与独立 RCP 连接中执行，只允许访问当前授权的服务，不阻塞视频解码或 TTS。
    suspend fun transcribe(key: String, pcm: ByteArray): String {
        if (savedConsent() != key) throw DictationNotice("请先确认语音输入使用的识别服务。")
        val target = requireMatchingTarget(key)
        val encoded = withContext(Dispatchers.Default) { Base64.encode(pcm) }
        val raw = withIsolatedJsvm(
            workerSource = workerSource,
            name = "BiliScript-DictationUpload",
            installExtra = { scope, js ->
                val pending = mutableMapOf<String, RcpCall>()
                var serial = 0
                js.function("__winterBase64") { Base64.encode(it.single() as ByteArray) }
                js.function("__winterUnbase64") { Base64.decode(it.single() as String) }
                js.function("__winterSha256") { (it.single() as ByteArray).sha256() }
                target.routes.install(js)
                js.function("__httpReserve") { (++serial).toString().also { pending[it] = RcpCall() } }
                js.asyncFunction("__httpOpen") { args ->
                    currentCoroutineContext().ensureActive()
                    requireMatchingTarget(key)
                    val id = args[0] as String
                    val options = Json.parseToJsonElement(args[1] as String).jsonObject
                    val body = args[2] as ByteArray?
                    val url = options.getValue("url").jsonPrimitive.content
                    val method = options.optRawString("method")?.uppercase() ?: "GET"
                    val authorized = target.routes.authorize(
                        url, method, options["headers"]?.jsonObject ?: JsonObject(emptyMap())
                    )
                    val timeout = options.optIntFlexible("timeoutMs")?.coerceIn(1000, 120000) ?: 60000
                    val address = if (loopbackRoutes.isEmpty()) authorized.url else {
                        val route = loopbackRoutes.entries.single { authorized.url.startsWith(it.key + "/") }
                        route.value + authorized.url.removePrefix(route.key)
                    }
                    val call = pending.getValue(id)
                    call.start(scope, address, method, authorized.headers, body, timeout.toUInt())
                    val head = call.head.await()
                    require(head.status !in 300..399)
                    buildJsonObject {
                        put("url", url)
                        put("status", head.status)
                        putJsonObject("headers") {
                            head.type?.let { put("content-type", it) }
                            head.etag?.let { put("etag", it) }
                        }
                    }.toString()
                }
                js.asyncFunction("__httpRead") { pending[it.single() as String]?.read() }
                js.function("__httpCancel") { pending.remove(it.single() as String)?.cancel() }
                AutoCloseable {
                    pending.values.forEach { it.cancel() }
                    pending.clear()
                }
            }
        ) { js ->
            js.evaluateWorkerJson(
                workerConfigPayload(target) {
                    put("key", key)
                    put("pcm", encoded)
                },
                """
                const {settings} = biliscriptCore;
                await settings.saveProviders("ai", input.ai);
                await settings.saveProviders("asr", input.asr);
                await settings.saveSettings({ activeAsrProviderId: input.activeAsrProviderId });
                const allowed = await biliscriptCore.confirmDictation(input.key);
                if (allowed !== true) return JSON.stringify(allowed);
                return JSON.stringify(await biliscriptCore.transcribeDictation(input.key, input.pcm, "", ""));
                """.trimIndent()
            )
        }
        val parsed = Json.parseToJsonElement(raw)
        if (parsed is JsonObject) parsed.optNonBlankString("error")?.let { throw DictationNotice(it) }
        requireMatchingTarget(key)
        return parsed.jsonPrimitive.content
    }
}

internal class HarmonyDictationHost(
    private val service: HarmonyDictationService,
    private val microphone: HarmonyDictationMicrophone = NativeHarmonyMicrophone,
    private val stopSpeech: () -> Unit = {}
) : DictationHost {
    private var permitted = false

    fun updatePermission(granted: Boolean) {
        permitted = granted
    }

    override suspend fun prepare(): DictationPlatform {
        val platform = service.prepare()
        permitted = microphone.checkPermission()
        return platform
    }

    override suspend fun confirm(key: String) {
        service.confirm(key)
        permitted = microphone.checkPermission()
    }

    override fun hasPermission(): Boolean = permitted

    override suspend fun record(
        maxSeconds: Int,
        released: Deferred<Unit>,
        onFrame: (Int, Float) -> Unit
    ): RecordedSpeech {
        // 开始录音时仅发出停止朗读信号，不阻塞等待 TTS 或视频解码结束。
        stopSpeech()
        return microphone.record(maxSeconds, released, onFrame)
    }

    override suspend fun transcribe(key: String, pcm: ByteArray): String = service.transcribe(key, pcm)
}

@Composable
internal fun rememberHarmonyDictation(
    asrStore: HarmonyAsrStore?,
    modelStore: HarmonyModelStore?,
    workerSource: String?,
    thread: HarmonyChatThread,
    speech: HarmonySpeech?,
    microphone: HarmonyDictationMicrophone = NativeHarmonyMicrophone,
    foregroundFlow: StateFlow<Boolean> = HarmonyHostBridge.appForeground
): ChatDictation? {
    if (asrStore == null || modelStore == null || workerSource == null) return null
    val scope = rememberCoroutineScope()
    val host = remember(asrStore, modelStore, workerSource, thread.id, speech, microphone) {
        HarmonyDictationHost(
            service = HarmonyDictationService(asrStore, modelStore, workerSource),
            microphone = microphone,
            stopSpeech = { speech?.stop() }
        )
    }
    val voice = remember(host, thread.id) {
        ChatDictation(
            scope = scope,
            host = host,
            currentText = { thread.draft.value.text },
            insert = { text ->
                // 识别结果仅回填草稿，保留附件与引用，绝不直接发给对话模型。
                thread.draft.update { it.copy(text = text) }
            }
        )
    }
    val requesting = voice.state is DictationState.Permission
    LaunchedEffect(voice, requesting) {
        if (!requesting) return@LaunchedEffect
        val granted = microphone.requestPermission()
        host.updatePermission(granted)
        voice.permissionResult(granted)
    }
    val foreground by foregroundFlow.collectAsState()
    LaunchedEffect(voice, foreground) {
        if (!foreground && voice.state !is DictationState.Permission) {
            voice.cancel()
        }
    }
    DisposableEffect(voice) {
        onDispose { voice.cancel() }
    }
    BackHandler(enabled = voice.active && !voice.byTap, onBack = voice::cancel)
    return voice
}
