package com.biliscript.harmony

import com.biliscript.mobile.core.decodeTencentCredentialsJson
import com.biliscript.mobile.core.encodeTencentCredentialsJson
import com.biliscript.mobile.core.extractHttpsHost
import com.biliscript.mobile.settings.*
import kotlin.uuid.Uuid
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

private const val TABLE_ASR_PROVIDERS = "asr_providers"
private const val KEY_ACTIVE_ASR_PROVIDER = "active_asr_provider_id"
private const val KEY_ASR_LANGUAGE = "asr_language"
private const val KEY_SILICONFLOW_PAID_CONFIRMED = "asr_siliconflow_paid_confirmed"

internal const val HARMONY_TENCENT_ASR_BASE = "https://asr.tencentcloudapi.com"
internal const val HARMONY_DEEPSEEK_ASR_BASE = "https://api.deepseek.com/v1"
internal const val HARMONY_BCUT_ASR_BASE = "https://member.bilibili.com/x/bcut/rubick-interface"
internal const val HARMONY_SILICONFLOW_HOST = "api.siliconflow.cn"

private val SILICONFLOW_PAID_MODELS = setOf(
    "xingchenagi/xingchenasr-v3.2",
    "xingchenagi/xingchengsr-v1.0",
    "xingchenagi/xingchenasr-v3.2-ultra",
    "xingchenagi/xingchenasr-diarize-v3.0"
)

private val ALLOWED_ASR_LANGUAGES = setOf("auto", "zh", "en")

private val asrJson = Json { ignoreUnknownKeys = true }

@Serializable
private data class StoredAsrModels(val list: List<String> = emptyList())

internal fun isHarmonySiliconFlowAsr(presetId: String, baseUrl: String): Boolean =
    presetId == SILICONFLOW_ASR_PRESET_ID || extractHttpsHost(baseUrl) == HARMONY_SILICONFLOW_HOST

internal fun isHarmonySiliconFlowPaidModel(presetId: String, baseUrl: String, model: String): Boolean =
    isHarmonySiliconFlowAsr(presetId, baseUrl) && model.trim().lowercase() in SILICONFLOW_PAID_MODELS

internal fun isHarmonyOfficialDeepSeekAi(provider: HarmonyAiProvider): Boolean =
    provider.enabled &&
        provider.hasSavedKey &&
        provider.presetId == "deepseek" &&
        provider.baseUrl.trimEnd('/') == HARMONY_DEEPSEEK_ASR_BASE

internal data class HarmonyAsrProvider(
    val id: String,
    val name: String,
    val presetId: String,
    val type: String,
    val baseUrl: String,
    val model: String,
    val models: List<String>,
    val enabled: Boolean,
    val requiresKey: Boolean,
    val supportsTimestamps: Boolean,
    val revision: String,
    val hasSavedKey: Boolean
) {
    val usable: Boolean
        get() = enabled &&
            type != "custom-streaming" &&
            type != "builtin-offline" &&
            isAllowedHarmonyEndpoint(baseUrl) &&
            (type == "deepseek-asr" || type == "bcut-asr" || model.isNotBlank()) &&
            (!requiresKey || hasSavedKey)

    val host: String
        get() = extractHttpsHost(baseUrl)
            ?: baseUrl.removePrefix("https://").removePrefix("http://").substringBefore('/')

    val isSiliconFlowPaidTarget: Boolean
        get() = isHarmonySiliconFlowPaidModel(presetId, baseUrl, model)

    fun toProviderItem(): ProviderItem = ProviderItem(
        id = id,
        name = name.ifBlank { id },
        baseUrl = baseUrl,
        presetId = presetId,
        type = type,
        model = model.ifBlank { null },
        models = models,
        enabled = enabled,
        requiresKey = requiresKey,
        hasSavedKey = hasSavedKey,
        supportsTimestamps = supportsTimestamps
    )

    fun toForm(): ProviderForm = ProviderForm(
        id = id,
        presetId = presetId,
        name = name,
        baseUrl = baseUrl,
        type = type,
        model = model,
        models = models,
        enabled = enabled,
        requiresKey = requiresKey,
        supportsTimestamps = supportsTimestamps
    )
}

internal data class HarmonyAsrInput(
    val id: String,
    val name: String,
    val presetId: String,
    val type: String,
    val baseUrl: String,
    val model: String,
    val models: List<String> = emptyList(),
    val enabled: Boolean = true,
    val requiresKey: Boolean = true,
    val supportsTimestamps: Boolean = true,
    val replacementKey: String = "",
    val clearSavedKey: Boolean = false
)

// 转写和听写共用同一份识别服务视图，确保平台、接收域名、语种与计费门禁一致。
internal data class HarmonySharedRecognitionConfig(
    val providerId: String?,
    val providerName: String?,
    val receiverHost: String?,
    val model: String?,
    val language: String,
    val automaticSelection: Boolean,
    val hasUsableService: Boolean,
    val requiresBillingConfirm: Boolean,
    val canAutoTranscribe: Boolean
)

internal data class HarmonyAsrDisclosure(
    val usageScene: String,
    val receiverSummary: String,
    val billingSummary: String,
    val setupGuidance: String?
)

internal data class HarmonyAsrSnapshot(
    val items: List<HarmonyAsrProvider>,
    val activeProviderId: String,
    val language: String,
    val siliconFlowPaidConfirmed: Boolean
) {
    val automaticSelection: Boolean get() = activeProviderId.isBlank()

    val effectiveProvider: HarmonyAsrProvider?
        get() {
            val batch = items.filter { it.usable }
            if (activeProviderId.isNotBlank()) {
                batch.firstOrNull { it.id == activeProviderId }?.let { return it }
            }
            return batch.firstOrNull()
        }

    val hasUsableService: Boolean get() = effectiveProvider != null

    val requiresBillingConfirm: Boolean
        get() {
            val current = effectiveProvider ?: return false
            if (!current.isSiliconFlowPaidTarget) return false
            return !(activeProviderId == current.id && siliconFlowPaidConfirmed)
        }

    // 默认平台自动选择与视频转写触发时机分开处理；命中计费门禁时禁止静默自动转写。
    val canAutoTranscribe: Boolean
        get() = hasUsableService && !requiresBillingConfirm

    val providerItems: List<ProviderItem>
        get() = items.map { it.toProviderItem() }

    fun sharedRecognitionConfig(): HarmonySharedRecognitionConfig {
        val current = effectiveProvider
        return HarmonySharedRecognitionConfig(
            providerId = current?.id,
            providerName = current?.name?.ifBlank { current.id },
            receiverHost = current?.host,
            model = current?.model?.ifBlank { null },
            language = language,
            automaticSelection = automaticSelection,
            hasUsableService = current != null,
            requiresBillingConfirm = requiresBillingConfirm,
            canAutoTranscribe = canAutoTranscribe
        )
    }

    fun disclosure(): HarmonyAsrDisclosure {
        val current = effectiveProvider
        val usageScene =
            "点击转写后，音频会上传到所选识别服务。对话听写共用此配置，需单独授权。" +
                "修改配置、切换平台、打开阅读页或字幕获取失败时不会上传音频。"
        val receiverSummary = if (current == null) {
            "接收服务：当前未配置可用的语音识别服务，尚未指向任何外部上传地址。"
        } else {
            val selectionLabel = if (automaticSelection) "自动选择" else "指定平台"
            val modelPart = current.model.takeIf { it.isNotBlank() && current.type != "bcut-asr" }?.let { " · 模型 $it" }.orEmpty()
            "接收服务：${current.name.ifBlank { current.id }}（${current.host}，$selectionLabel$modelPart，语种 $language）"
        }
        val billingSummary = when {
            current == null ->
                "费用说明：云端语音识别可能由所选服务商按量计费。硅基流动 $SILICONFLOW_SENSEVOICE_MODEL_ID 免费，XingChenAGI 系列按 ¥0.000168/秒计费。"
            current.isSiliconFlowPaidTarget && requiresBillingConfirm -> {
                val action = if (current.id == activeProviderId) "请确认按量计费" else "请先指定该平台，再确认按量计费"
                "硅基流动 ${current.model} 按 ¥0.000168/秒计费。$action，或改选免费的 $SILICONFLOW_SENSEVOICE_MODEL_ID。"
            }
            current.isSiliconFlowPaidTarget ->
                "费用说明：当前选中的硅基流动 ${current.model} 按量计费（¥0.000168/秒），已确认按量计费。"
            current.type == "bcut-asr" ->
                "费用说明：必剪云端无需密钥与付费额度，音频将上传至 ${current.host}，连续转写可能触发风控。"
            isHarmonySiliconFlowAsr(current.presetId, current.baseUrl) && current.model == SILICONFLOW_SENSEVOICE_MODEL_ID ->
                "费用说明：硅基流动 $SILICONFLOW_SENSEVOICE_MODEL_ID 免费（VAD 辅助时间戳），XingChenAGI 系列按 ¥0.000168/秒按量计费。"
            else ->
                "费用说明：上传音频至 ${current.host} 识别可能产生服务商费用，以对应平台计费规则为准。"
        }
        val setupGuidance = if (current == null) {
            "暂无可用的语音识别服务。请先前往「设置 → 字幕识别」添加并启用语音识别平台，转写和听写将共用该配置。"
        } else {
            null
        }
        return HarmonyAsrDisclosure(
            usageScene = usageScene,
            receiverSummary = receiverSummary,
            billingSummary = billingSummary,
            setupGuidance = setupGuidance
        )
    }
}

// 语音识别服务配置存储：与 AI 模型、B 站登录态分表分 Asset 隔离；所有增删改切与重启均不触发任何音频上传或网络请求。
internal class HarmonyAsrStore(
    private val db: ArkDatabase,
    private val settingsStore: HarmonyModelStore,
    private val assetPrefix: String = "harmony.asr"
) {
    init {
        db.execute(
            """
            CREATE TABLE IF NOT EXISTS $TABLE_ASR_PROVIDERS (
                id TEXT PRIMARY KEY NOT NULL,
                sort_order TEXT NOT NULL,
                name TEXT NOT NULL,
                preset_id TEXT NOT NULL,
                type TEXT NOT NULL,
                base_url TEXT NOT NULL,
                model TEXT NOT NULL,
                models_json TEXT NOT NULL,
                enabled TEXT NOT NULL,
                requires_key TEXT NOT NULL,
                supports_timestamps TEXT NOT NULL,
                revision TEXT NOT NULL
            )
            """.trimIndent()
        )
    }

    internal fun assetFor(providerId: String): ServiceAsset = ServiceAsset("$assetPrefix:$providerId", hashed = true)

    fun readSnapshot(aiSnapshot: HarmonyModelSnapshot = settingsStore.readSnapshot()): HarmonyAsrSnapshot {
        val deepSeekAiReady = aiSnapshot.items.any(::isHarmonyOfficialDeepSeekAi)
        val rows = db.rows(
            TABLE_ASR_PROVIDERS,
            listOf(
                "id", "sort_order", "name", "preset_id", "type", "base_url",
                "model", "models_json", "enabled", "requires_key", "supports_timestamps", "revision"
            )
        ).sortedBy { it[1].toLongOrNull() ?: Long.MAX_VALUE }

        val items = rows.map { row ->
            val id = row[0]
            val type = row[4]
            val baseUrl = row[5]
            val models = runCatching { asrJson.decodeFromString<StoredAsrModels>(row[7]).list }
                .getOrDefault(emptyList())
                .map { it.trim() }
                .filter { it.isNotEmpty() }
                .distinct()
            val hasKey = when (type) {
                "bcut-asr" -> false
                "deepseek-asr" -> deepSeekAiReady
                else -> runCatching { assetFor(id).hasKey(baseUrl) }.getOrDefault(false)
            }
            HarmonyAsrProvider(
                id = id,
                name = row[2],
                presetId = row[3],
                type = type,
                baseUrl = baseUrl,
                model = row[6],
                models = models,
                enabled = row[8] == "1",
                requiresKey = when (type) {
                    "bcut-asr" -> false
                    "deepseek-asr" -> true
                    else -> row[9] != "0"
                },
                supportsTimestamps = row[10] != "0",
                revision = row[11],
                hasSavedKey = hasKey
            )
        }
        val activeId = settingsStore.readRawSetting(KEY_ACTIVE_ASR_PROVIDER).orEmpty()
        val language = settingsStore.readRawSetting(KEY_ASR_LANGUAGE)
            ?.takeIf { it in ALLOWED_ASR_LANGUAGES } ?: "auto"
        val paidConfirmed = settingsStore.readRawSetting(KEY_SILICONFLOW_PAID_CONFIRMED) == "1"
        return HarmonyAsrSnapshot(
            items = items,
            activeProviderId = activeId,
            language = language,
            siliconFlowPaidConfirmed = paidConfirmed
        )
    }

    fun saveProvider(
        input: HarmonyAsrInput,
        editingId: String? = null,
        aiSnapshot: HarmonyModelSnapshot = settingsStore.readSnapshot()
    ): Boolean {
        val cleanId = input.id.trim()
        if (cleanId.isEmpty() || cleanId.any { it.isWhitespace() || it.isISOControl() }) return false
        if (editingId != null && editingId != cleanId) return false

        val cleanType = input.type.trim().ifEmpty { "openai-transcriptions" }
        if (cleanType in setOf("custom-streaming", "builtin-offline")) return false
        if (cleanId == "deepseek-asr" && cleanType != "deepseek-asr") return false

        val normalizedUrl = when (cleanType) {
            "bcut-asr" -> HARMONY_BCUT_ASR_BASE
            "deepseek-asr" -> HARMONY_DEEPSEEK_ASR_BASE
            else -> normalizeHarmonyBaseUrl(input.baseUrl) ?: return false
        }
        if (cleanType == "tencent-asr" && normalizedUrl != HARMONY_TENCENT_ASR_BASE) return false
        if (cleanType == "deepseek-asr" && normalizedUrl != HARMONY_DEEPSEEK_ASR_BASE) return false

        val cleanModel = when (cleanType) {
            "bcut-asr" -> "bcut-asr"
            "deepseek-asr" -> ""
            else -> input.model.trim()
        }
        val cleanModels = (input.models + cleanModel).map { it.trim() }.filter { it.isNotEmpty() }.distinct()
        val requiresKey = when (cleanType) {
            "bcut-asr" -> false
            "deepseek-asr" -> true
            else -> input.requiresKey
        }
        val normalizedSecret = when {
            cleanType == "bcut-asr" || cleanType == "deepseek-asr" -> ""
            cleanType == "tencent-asr" -> {
                val raw = input.replacementKey.trim()
                if (raw.isEmpty()) "" else {
                    val decoded = decodeTencentCredentialsJson(raw)
                    if (decoded.secretId.isBlank() || decoded.secretKey.isBlank()) return false
                    encodeTencentCredentialsJson(decoded.secretId, decoded.secretKey, decoded.appId)
                }
            }
            else -> {
                val raw = input.replacementKey.trim()
                if (raw.any { it.isWhitespace() || it.isISOControl() }) return false
                raw
            }
        }

        val snapshot = readSnapshot(aiSnapshot)
        val existing = snapshot.items.firstOrNull { it.id == cleanId }
        if (editingId == null && existing != null) return false
        if (editingId != null && existing == null) return false

        val endpointOrTypeChanged = existing != null && (
            existing.baseUrl != normalizedUrl ||
                existing.type != cleanType ||
                existing.presetId != input.presetId.trim().ifEmpty { "custom" }
            )
        val asset = assetFor(cleanId)
        val existingRef = if (existing != null && cleanType !in setOf("bcut-asr", "deepseek-asr")) {
            runCatching { asset.reference(existing.baseUrl) }.getOrNull()
        } else null
        val canReuseKey = existing != null &&
            !input.clearSavedKey &&
            normalizedSecret.isEmpty() &&
            !endpointOrTypeChanged &&
            existingRef != null

        // 修改接口地址或类型后严禁复用旧密钥。
        if (cleanType !in setOf("bcut-asr", "deepseek-asr") &&
            endpointOrTypeChanged &&
            normalizedSecret.isEmpty() &&
            requiresKey &&
            input.enabled
        ) {
            return false
        }

        val deepSeekReady = aiSnapshot.items.any(::isHarmonyOfficialDeepSeekAi)
        val willHaveKey = when (cleanType) {
            "bcut-asr" -> false
            "deepseek-asr" -> deepSeekReady
            else -> when {
                input.clearSavedKey -> false
                normalizedSecret.isNotEmpty() -> true
                canReuseKey -> true
                else -> false
            }
        }
        val effectiveEnabled = when {
            cleanType == "bcut-asr" -> input.enabled
            requiresKey && !willHaveKey -> false
            else -> input.enabled
        }
        if (effectiveEnabled && cleanType !in setOf("bcut-asr", "deepseek-asr") && cleanModel.isEmpty()) {
            return false
        }

        val revision = when {
            cleanType in setOf("bcut-asr", "deepseek-asr") -> {
                runCatching { asset.remove() }
                Uuid.random().toString()
            }
            input.clearSavedKey -> {
                asset.remove()
                Uuid.random().toString()
            }
            normalizedSecret.isNotEmpty() -> asset.save(normalizedUrl, normalizedSecret)
            endpointOrTypeChanged -> {
                asset.remove()
                Uuid.random().toString()
            }
            canReuseKey -> existingRef
            else -> {
                if (existing != null) asset.remove()
                Uuid.random().toString()
            }
        }

        val presetId = input.presetId.trim().ifEmpty { "custom" }
        val existingOrder = db.value(TABLE_ASR_PROVIDERS, "sort_order", "id" to cleanId)
        val nextOrder = existingOrder ?: ((snapshot.items.size + 1).toString())
        val modelsJson = asrJson.encodeToString(StoredAsrModels(cleanModels))

        db.transaction {
            db.delete(TABLE_ASR_PROVIDERS, "id" to cleanId)
            db.insert(
                TABLE_ASR_PROVIDERS,
                "id" to cleanId,
                "sort_order" to nextOrder,
                "name" to input.name.trim().ifEmpty { cleanId },
                "preset_id" to presetId,
                "type" to cleanType,
                "base_url" to normalizedUrl,
                "model" to cleanModel,
                "models_json" to modelsJson,
                "enabled" to if (effectiveEnabled) "1" else "0",
                "requires_key" to if (requiresKey) "1" else "0",
                "supports_timestamps" to if (input.supportsTimestamps) "1" else "0",
                "revision" to revision
            )
        }
        // 沿用核心规则：任何 ASR 平台配置变更均重置硅基流动计费确认状态。
        settingsStore.writeRawSetting(KEY_SILICONFLOW_PAID_CONFIRMED, "0")
        reconcileActiveProvider(aiSnapshot)
        return true
    }

    fun setProviderEnabled(
        providerId: String,
        enabled: Boolean,
        aiSnapshot: HarmonyModelSnapshot = settingsStore.readSnapshot()
    ): Boolean {
        val snapshot = readSnapshot(aiSnapshot)
        val target = snapshot.items.firstOrNull { it.id == providerId } ?: return false
        if (enabled && target.requiresKey && !target.hasSavedKey) return false
        if (enabled && target.type !in setOf("bcut-asr", "deepseek-asr") && target.model.isBlank()) return false
        val nextRev = if (!enabled) Uuid.random().toString() else target.revision
        db.transaction {
            db.update(
                TABLE_ASR_PROVIDERS,
                "id" to providerId,
                "enabled" to if (enabled) "1" else "0",
                "revision" to nextRev
            )
        }
        settingsStore.writeRawSetting(KEY_SILICONFLOW_PAID_CONFIRMED, "0")
        reconcileActiveProvider(aiSnapshot)
        return true
    }

    fun deleteProvider(
        providerId: String,
        aiSnapshot: HarmonyModelSnapshot = settingsStore.readSnapshot()
    ): Boolean {
        val snapshot = readSnapshot(aiSnapshot)
        if (snapshot.items.none { it.id == providerId }) return false
        runCatching { assetFor(providerId).remove() }
        db.transaction {
            db.delete(TABLE_ASR_PROVIDERS, "id" to providerId)
        }
        settingsStore.writeRawSetting(KEY_SILICONFLOW_PAID_CONFIRMED, "0")
        reconcileActiveProvider(aiSnapshot)
        return true
    }

    fun clearAllProviders() {
        val snapshot = readSnapshot()
        snapshot.items.forEach { runCatching { assetFor(it.id).remove() } }
        db.transaction {
            db.execute("DELETE FROM $TABLE_ASR_PROVIDERS")
        }
        settingsStore.writeRawSetting(KEY_ACTIVE_ASR_PROVIDER, "")
        settingsStore.writeRawSetting(KEY_ASR_LANGUAGE, "auto")
        settingsStore.writeRawSetting(KEY_SILICONFLOW_PAID_CONFIRMED, "0")
    }

    // 切换默认平台：空串代表「自动（首个已启用）」，仅写本地配置不上传音频；同时重置特定平台计费确认。
    fun setActiveProvider(
        providerId: String,
        aiSnapshot: HarmonyModelSnapshot = settingsStore.readSnapshot()
    ): Boolean {
        val clean = providerId.trim()
        val snapshot = readSnapshot(aiSnapshot)
        if (clean.isNotEmpty() && snapshot.items.none { it.id == clean && it.usable }) {
            return false
        }
        if (clean != snapshot.activeProviderId) {
            settingsStore.writeRawSetting(KEY_ACTIVE_ASR_PROVIDER, clean)
            settingsStore.writeRawSetting(KEY_SILICONFLOW_PAID_CONFIRMED, "0")
        }
        return true
    }

    fun setLanguage(language: String): Boolean {
        val clean = language.trim().lowercase()
        if (clean !in ALLOWED_ASR_LANGUAGES) return false
        settingsStore.writeRawSetting(KEY_ASR_LANGUAGE, clean)
        return true
    }

    fun setSiliconFlowPaidConfirmed(confirmed: Boolean) {
        if (confirmed) {
            val snapshot = readSnapshot()
            val selected = snapshot.effectiveProvider ?: return
            if (snapshot.activeProviderId != selected.id || !selected.isSiliconFlowPaidTarget) return
        }
        settingsStore.writeRawSetting(KEY_SILICONFLOW_PAID_CONFIRMED, if (confirmed) "1" else "0")
    }

    private fun reconcileActiveProvider(aiSnapshot: HarmonyModelSnapshot) {
        val snapshot = readSnapshot(aiSnapshot)
        val currentId = snapshot.activeProviderId
        if (currentId.isNotBlank() && snapshot.items.none { it.id == currentId && it.usable }) {
            // 原指定平台被禁用或删除后回落到自动选择（空串），不修改视频转写触发时机。
            settingsStore.writeRawSetting(KEY_ACTIVE_ASR_PROVIDER, "")
            settingsStore.writeRawSetting(KEY_SILICONFLOW_PAID_CONFIRMED, "0")
        }
    }
}
