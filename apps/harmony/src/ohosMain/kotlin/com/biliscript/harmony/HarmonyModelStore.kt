package com.biliscript.harmony

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.biliscript.mobile.core.isValidHttpsBaseUrl
import com.biliscript.mobile.settings.ProviderForm
import com.biliscript.mobile.settings.PersonalMemoryEntry
import com.biliscript.mobile.settings.ProviderItem
import com.biliscript.mobile.settings.VideoOpenMode
import kotlin.uuid.Uuid
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject

internal const val HARMONY_SETTINGS_DB = "harmony-settings.db"
private const val TABLE_PROVIDERS = "ai_providers"
private const val TABLE_SETTINGS = "app_settings"

private const val KEY_SELECTED_PROVIDER = "selected_provider_id"
private const val KEY_COST_GUARD = "enable_cost_guard"
private const val KEY_INCLUDE_COMMENTS = "summaryIncludeComments"
private const val KEY_PERSONAL_MEMORIES = "personalMemoriesJson"
private const val KEY_VIDEO_OPEN_MODE = "video_open_mode"
private const val KEY_APPEARANCE = "appearance"
private const val KEY_EXPORT_FORMAT = "default_subtitle_export_format"
private const val KEY_INCLUDE_DATE = "include_date_in_filename"
private const val KEY_INCLUDE_TIMESTAMP = "include_timestamp_in_body"

private val storeJson = Json { ignoreUnknownKeys = true }

internal fun isAllowedHarmonyEndpoint(rawUrl: String): Boolean =
    isValidHttpsBaseUrl(rawUrl.trim(), requireLowercaseScheme = true)

internal fun normalizeHarmonyBaseUrl(rawUrl: String): String? {
    val trimmed = rawUrl.trim().trimEnd('/')
    return trimmed.takeIf { isAllowedHarmonyEndpoint(it) }
}

internal data class HarmonyAiProvider(
    val id: String,
    val name: String,
    val presetId: String,
    val baseUrl: String,
    val protocol: String,
    val models: List<String>,
    val activeModel: String,
    val enabled: Boolean,
    val requiresKey: Boolean,
    val revision: String,
    val hasSavedKey: Boolean
) {
    val available: Boolean
        get() = enabled && (!requiresKey || hasSavedKey) && models.isNotEmpty()

    val currentModel: String
        get() = activeModel.takeIf { it in models } ?: models.firstOrNull().orEmpty()

    fun toProviderItem(): ProviderItem = ProviderItem(
        id = id,
        name = name.ifBlank { id },
        baseUrl = baseUrl,
        presetId = presetId,
        model = currentModel.ifBlank { null },
        models = models,
        protocol = protocol,
        enabled = enabled,
        requiresKey = requiresKey,
        hasSavedKey = hasSavedKey,
        chatAvailable = available,
        defaultAvailable = available,
        translationAvailable = available
    )

    fun toForm(): ProviderForm = ProviderForm(
        id = id,
        presetId = presetId,
        name = name,
        baseUrl = baseUrl,
        protocol = protocol,
        model = currentModel,
        models = models,
        enabled = enabled,
        requiresKey = requiresKey
    )
}

internal data class HarmonyModelSnapshot(
    val items: List<HarmonyAiProvider>,
    val selectedProviderId: String,
    val enableCostGuard: Boolean,
    val includeComments: Boolean = false,
    val personalMemories: List<PersonalMemoryEntry> = emptyList()
) {
    val selected: HarmonyAiProvider?
        get() = items.firstOrNull { it.id == selectedProviderId && it.available }
            ?: items.firstOrNull { it.available }

    val selectedModel: String
        get() = selected?.currentModel.orEmpty()

    val providerItems: List<ProviderItem>
        get() = items.map { it.toProviderItem() }
}

internal data class HarmonySubtitlePrefs(
    val exportFormat: String = "srt",
    val includeDateInFilename: Boolean = true,
    val includeTimestampInBody: Boolean = true
)

internal data class HarmonyProviderInput(
    val id: String,
    val name: String,
    val presetId: String,
    val baseUrl: String,
    val protocol: String,
    val models: List<String>,
    val activeModel: String,
    val enabled: Boolean,
    val requiresKey: Boolean,
    val replacementKey: String = "",
    val clearSavedKey: Boolean = false
)

internal data class HarmonyModelAuthority(
    val providerId: String,
    val providerName: String,
    val presetId: String,
    val baseUrl: String,
    val protocol: String,
    val model: String,
    val models: List<String>,
    val enabled: Boolean,
    val requiresKey: Boolean,
    val credentialRef: String,
    val ephemeralSecret: String? = null,
    val asset: ServiceAsset? = null
)

@Serializable
private data class StoredModels(val list: List<String> = emptyList())

internal class HarmonyModelStore(
    private val db: ArkDatabase,
    private val assetPrefix: String = "harmony.ai"
) {
    init {
        db.execute(
            """
            CREATE TABLE IF NOT EXISTS $TABLE_PROVIDERS (
                id TEXT PRIMARY KEY NOT NULL,
                sort_order TEXT NOT NULL,
                name TEXT NOT NULL,
                preset_id TEXT NOT NULL,
                base_url TEXT NOT NULL,
                protocol TEXT NOT NULL,
                models_json TEXT NOT NULL,
                active_model TEXT NOT NULL,
                enabled TEXT NOT NULL,
                requires_key TEXT NOT NULL,
                revision TEXT NOT NULL
            )
            """.trimIndent()
        )
        db.execute(
            """
            CREATE TABLE IF NOT EXISTS $TABLE_SETTINGS (
                key TEXT PRIMARY KEY NOT NULL,
                value TEXT NOT NULL
            )
            """.trimIndent()
        )
    }

    var appearance by mutableStateOf(
        readSetting(KEY_APPEARANCE)?.let { value ->
            runCatching { HarmonyAppearance.read(Json.parseToJsonElement(value).jsonObject) }.getOrNull()
        } ?: HarmonyAppearance()
    )
        private set

    fun setAppearance(next: HarmonyAppearance) {
        writeSetting(KEY_APPEARANCE, next.json().toString())
        appearance = next
    }

    internal fun speechAsset(id: String) = ServiceAsset("$assetPrefix.speech:$id", hashed = true)

    internal fun assetFor(providerId: String): ServiceAsset = ServiceAsset("$assetPrefix:$providerId", hashed = true)

    fun readSnapshot(): HarmonyModelSnapshot {
        val rows = db.rows(
            TABLE_PROVIDERS,
            listOf(
                "id", "sort_order", "name", "preset_id", "base_url",
                "protocol", "models_json", "active_model", "enabled", "requires_key", "revision"
            )
        ).sortedBy { it[1].toLongOrNull() ?: Long.MAX_VALUE }

        val items = rows.map { row ->
            val id = row[0]
            val baseUrl = row[4]
            val models = runCatching { storeJson.decodeFromString<StoredModels>(row[6]).list }
                .getOrDefault(emptyList())
                .map { it.trim() }
                .filter { it.isNotEmpty() }
                .distinct()
            val activeModel = row[7].takeIf { it in models } ?: models.firstOrNull().orEmpty()
            val hasKey = runCatching { assetFor(id).hasKey(baseUrl) }.getOrDefault(false)
            HarmonyAiProvider(
                id = id,
                name = row[2],
                presetId = row[3],
                baseUrl = baseUrl,
                protocol = row[5],
                models = models,
                activeModel = activeModel,
                enabled = row[8] == "1",
                requiresKey = row[9] != "0",
                revision = row[10],
                hasSavedKey = hasKey
            )
        }
        val selectedId = readSetting(KEY_SELECTED_PROVIDER).orEmpty()
        val costGuard = readSetting(KEY_COST_GUARD) == "1"
        return HarmonyModelSnapshot(items, selectedId, costGuard, readIncludeComments(), readPersonalMemories())
    }

    fun saveProvider(
        input: HarmonyProviderInput,
        editingId: String? = null,
        selectOnSave: Boolean = true
    ): Boolean {
        val cleanId = input.id.trim()
        if (cleanId.isEmpty() || cleanId.any { it.isWhitespace() || it.isISOControl() }) return false
        if (editingId != null && editingId != cleanId) return false
        val normalizedUrl = normalizeHarmonyBaseUrl(input.baseUrl) ?: return false
        val protocol = input.protocol.trim().ifEmpty { "openai" }
        val presetId = input.presetId.trim().ifEmpty { "custom" }
        val cleanModels = input.models.map { it.trim() }.filter { it.isNotEmpty() }.distinct()
        val activeModel = input.activeModel.trim().takeIf { it in cleanModels } ?: cleanModels.firstOrNull().orEmpty()
        val replacement = input.replacementKey.trim()
        if (replacement.any { it.isWhitespace() || it.isISOControl() }) return false

        val snapshot = readSnapshot()
        val existing = snapshot.items.firstOrNull { it.id == cleanId }
        if (editingId == null && existing != null) return false
        if (editingId != null && existing == null) return false

        val endpointOrProtocolChanged = existing != null && (
            existing.baseUrl != normalizedUrl ||
                existing.protocol != protocol ||
                existing.presetId != presetId
            )
        val asset = assetFor(cleanId)
        val existingRef = if (existing != null) runCatching { asset.reference(existing.baseUrl) }.getOrNull() else null
        val canReuseKey = existing != null &&
            !input.clearSavedKey &&
            replacement.isEmpty() &&
            !endpointOrProtocolChanged &&
            existingRef != null

        // 修改服务地址后禁止复用旧密钥；若未提供新密钥且仍要求密钥，不能启用该平台。
        if (endpointOrProtocolChanged && replacement.isEmpty() && input.requiresKey && input.enabled) {
            return false
        }
        val willHaveKey = when {
            input.clearSavedKey -> false
            replacement.isNotEmpty() -> true
            canReuseKey -> true
            else -> false
        }
        val effectiveEnabled = if (input.requiresKey && !willHaveKey) false else input.enabled
        if (effectiveEnabled && cleanModels.isEmpty()) return false

        // 先安全更新 Asset：地址变化或清除密钥时必须吊销旧凭据，避免旧凭据残留或发往新目标。
        val revision = when {
            input.clearSavedKey -> {
                asset.remove()
                Uuid.random().toString()
            }
            replacement.isNotEmpty() -> {
                asset.save(normalizedUrl, replacement)
            }
            endpointOrProtocolChanged -> {
                asset.remove()
                Uuid.random().toString()
            }
            canReuseKey -> existingRef
            else -> {
                if (existing != null) asset.remove()
                Uuid.random().toString()
            }
        }

        val existingOrder = db.value(TABLE_PROVIDERS, "sort_order", "id" to cleanId)
        val nextOrder = existingOrder ?: ((snapshot.items.size + 1).toString())
        val modelsJson = storeJson.encodeToString(StoredModels(cleanModels))

        db.transaction {
            db.delete(TABLE_PROVIDERS, "id" to cleanId)
            db.insert(
                TABLE_PROVIDERS,
                "id" to cleanId,
                "sort_order" to nextOrder,
                "name" to input.name.trim().ifEmpty { cleanId },
                "preset_id" to presetId,
                "base_url" to normalizedUrl,
                "protocol" to protocol,
                "models_json" to modelsJson,
                "active_model" to activeModel,
                "enabled" to if (effectiveEnabled) "1" else "0",
                "requires_key" to if (input.requiresKey) "1" else "0",
                "revision" to revision
            )
            val available = effectiveEnabled && (!input.requiresKey || willHaveKey) && cleanModels.isNotEmpty()
            val currentSelected = readSetting(KEY_SELECTED_PROVIDER).orEmpty()
            if (selectOnSave && available) {
                writeSettingLocked(KEY_SELECTED_PROVIDER, cleanId)
            } else if (!available && currentSelected == cleanId) {
                val fallback = snapshot.items.firstOrNull { it.id != cleanId && it.available }?.id.orEmpty()
                writeSettingLocked(KEY_SELECTED_PROVIDER, fallback)
            }
        }
        return true
    }

    fun setProviderEnabled(providerId: String, enabled: Boolean): Boolean {
        val snapshot = readSnapshot()
        val target = snapshot.items.firstOrNull { it.id == providerId } ?: return false
        if (enabled && target.requiresKey && !target.hasSavedKey) return false
        if (enabled && target.models.isEmpty()) return false
        val newRevision = if (!enabled) {
            // 停用时轮换版本，使旧任务授权失效。
            Uuid.random().toString()
        } else {
            target.revision
        }
        db.transaction {
            db.update(
                TABLE_PROVIDERS,
                "id" to providerId,
                "enabled" to if (enabled) "1" else "0",
                "revision" to newRevision
            )
            if (!enabled && snapshot.selectedProviderId == providerId) {
                val fallback = snapshot.items.firstOrNull { it.id != providerId && it.available }?.id.orEmpty()
                writeSettingLocked(KEY_SELECTED_PROVIDER, fallback)
            } else if (enabled && snapshot.selected == null) {
                writeSettingLocked(KEY_SELECTED_PROVIDER, providerId)
            }
        }
        return true
    }

    fun selectModel(providerId: String, model: String): Boolean {
        val snapshot = readSnapshot()
        val target = snapshot.items.firstOrNull { it.id == providerId && it.available } ?: return false
        val cleanModel = model.trim()
        if (cleanModel !in target.models) return false
        db.transaction {
            db.update(TABLE_PROVIDERS, "id" to providerId, "active_model" to cleanModel)
            writeSettingLocked(KEY_SELECTED_PROVIDER, providerId)
        }
        return true
    }

    fun deleteProvider(providerId: String): Boolean {
        val snapshot = readSnapshot()
        if (snapshot.items.none { it.id == providerId }) return false
        runCatching { assetFor(providerId).remove() }
        db.transaction {
            db.delete(TABLE_PROVIDERS, "id" to providerId)
            if (snapshot.selectedProviderId == providerId) {
                val fallback = snapshot.items.firstOrNull { it.id != providerId && it.available }?.id.orEmpty()
                writeSettingLocked(KEY_SELECTED_PROVIDER, fallback)
            }
        }
        return true
    }

    fun clearAllProviders() {
        val snapshot = readSnapshot()
        snapshot.items.forEach { runCatching { assetFor(it.id).remove() } }
        db.transaction {
            db.execute("DELETE FROM $TABLE_PROVIDERS")
            writeSettingLocked(KEY_SELECTED_PROVIDER, "")
        }
    }

    fun setCostGuard(enabled: Boolean) {
        writeSetting(KEY_COST_GUARD, if (enabled) "1" else "0")
    }

    fun readIncludeComments(): Boolean = readSetting(KEY_INCLUDE_COMMENTS) == "1"

    fun setIncludeComments(enabled: Boolean) {
        writeSetting(KEY_INCLUDE_COMMENTS, if (enabled) "1" else "0")
    }

    fun readPersonalMemories(): List<PersonalMemoryEntry> {
        val raw = readSetting(KEY_PERSONAL_MEMORIES) ?: return emptyList()
        return runCatching { storeJson.decodeFromString<List<PersonalMemoryEntry>>(raw) }.getOrDefault(emptyList())
    }

    fun setPersonalMemories(items: List<PersonalMemoryEntry>) {
        writeSetting(KEY_PERSONAL_MEMORIES, storeJson.encodeToString(items))
    }

    fun readVideoOpenMode(): VideoOpenMode = when (readSetting(KEY_VIDEO_OPEN_MODE)?.lowercase()) {
        "copy" -> VideoOpenMode.COPY
        "share" -> VideoOpenMode.SHARE
        else -> VideoOpenMode.READER
    }

    fun setVideoOpenMode(mode: VideoOpenMode) {
        val wire = when (mode) {
            VideoOpenMode.READER -> "reader"
            VideoOpenMode.COPY -> "copy"
            VideoOpenMode.SHARE -> "share"
        }
        writeSetting(KEY_VIDEO_OPEN_MODE, wire)
    }

    fun readSubtitlePrefs(): HarmonySubtitlePrefs = HarmonySubtitlePrefs(
        exportFormat = readSetting(KEY_EXPORT_FORMAT)?.takeIf { it in setOf("srt", "vtt", "txt") } ?: "srt",
        includeDateInFilename = readSetting(KEY_INCLUDE_DATE) != "0",
        includeTimestampInBody = readSetting(KEY_INCLUDE_TIMESTAMP) != "0"
    )

    fun setSubtitlePrefs(prefs: HarmonySubtitlePrefs) {
        db.transaction {
            writeSettingLocked(KEY_EXPORT_FORMAT, prefs.exportFormat.takeIf { it in setOf("srt", "vtt", "txt") } ?: "srt")
            writeSettingLocked(KEY_INCLUDE_DATE, if (prefs.includeDateInFilename) "1" else "0")
            writeSettingLocked(KEY_INCLUDE_TIMESTAMP, if (prefs.includeTimestampInBody) "1" else "0")
        }
    }

    fun authorityForSaved(providerId: String, modelOverride: String? = null): HarmonyModelAuthority? {
        val provider = readSnapshot().items.firstOrNull { it.id == providerId && it.available } ?: return null
        val model = modelOverride?.takeIf { it in provider.models } ?: provider.currentModel
        val asset = assetFor(provider.id)
        val ref = asset.reference(provider.baseUrl)
        if (provider.requiresKey && ref == null) return null
        return HarmonyModelAuthority(
            providerId = provider.id,
            providerName = provider.name,
            presetId = provider.presetId,
            baseUrl = provider.baseUrl,
            protocol = provider.protocol,
            model = model,
            models = provider.models,
            enabled = provider.enabled,
            requiresKey = provider.requiresKey,
            credentialRef = ref.orEmpty(),
            ephemeralSecret = null,
            asset = asset
        )
    }

    // 预览/探测未保存草稿：修改地址后严禁复用旧 Asset 凭据，必须使用用户输入的新密钥。
    fun authorityForDraft(input: HarmonyProviderInput, editingId: String?): HarmonyModelAuthority? {
        val normalizedUrl = normalizeHarmonyBaseUrl(input.baseUrl) ?: return null
        val cleanId = input.id.trim().ifEmpty { "draft" }
        val protocol = input.protocol.trim().ifEmpty { "openai" }
        val presetId = input.presetId.trim().ifEmpty { "custom" }
        val existing = editingId?.let { id -> readSnapshot().items.firstOrNull { it.id == id } }
        val changedEndpoint = existing != null && (
            existing.baseUrl != normalizedUrl ||
                existing.protocol != protocol ||
                existing.presetId != presetId
            )
        val replacement = input.replacementKey.trim()
        if (replacement.any { it.isWhitespace() || it.isISOControl() }) return null
        if (input.clearSavedKey) return null

        val cleanModels = input.models.map { it.trim() }.filter { it.isNotEmpty() }.distinct()
        val model = input.activeModel.trim().ifEmpty { cleanModels.firstOrNull().orEmpty() }
        if (replacement.isNotEmpty()) {
            return HarmonyModelAuthority(
                providerId = cleanId,
                providerName = input.name.trim().ifEmpty { cleanId },
                presetId = presetId,
                baseUrl = normalizedUrl,
                protocol = protocol,
                model = model,
                models = cleanModels,
                enabled = input.enabled,
                requiresKey = input.requiresKey,
                credentialRef = Uuid.random().toString(),
                ephemeralSecret = replacement,
                asset = null
            )
        }
        if (changedEndpoint) {
            return if (!input.requiresKey) {
                HarmonyModelAuthority(
                    providerId = cleanId,
                    providerName = input.name.trim().ifEmpty { cleanId },
                    presetId = presetId,
                    baseUrl = normalizedUrl,
                    protocol = protocol,
                    model = model,
                    models = cleanModels,
                    enabled = input.enabled,
                    requiresKey = false,
                    credentialRef = "",
                    ephemeralSecret = null,
                    asset = null
                )
            } else {
                null
            }
        }
        val asset = existing?.let { assetFor(it.id) }
        val ref = asset?.reference(normalizedUrl)
        if (input.requiresKey && ref == null) return null
        return HarmonyModelAuthority(
            providerId = cleanId,
            providerName = input.name.trim().ifEmpty { cleanId },
            presetId = presetId,
            baseUrl = normalizedUrl,
            protocol = protocol,
            model = model,
            models = cleanModels,
            enabled = input.enabled,
            requiresKey = input.requiresKey,
            credentialRef = ref.orEmpty(),
            ephemeralSecret = null,
            asset = asset
        )
    }

    internal fun readRawSetting(key: String): String? = readSetting(key)

    fun importBatch(block: () -> Unit) = db.transaction(block)

    internal fun writeRawSetting(key: String, value: String) = writeSetting(key, value)

    private fun readSetting(key: String): String? = db.value(TABLE_SETTINGS, "value", "key" to key)

    private fun writeSetting(key: String, value: String) = db.transaction { writeSettingLocked(key, value) }

    private fun writeSettingLocked(key: String, value: String) {
        db.delete(TABLE_SETTINGS, "key" to key)
        db.insert(TABLE_SETTINGS, "key" to key, "value" to value)
    }
}
