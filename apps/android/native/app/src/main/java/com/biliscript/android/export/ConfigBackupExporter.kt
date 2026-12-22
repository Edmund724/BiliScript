package com.biliscript.android.export

import android.content.Context
import android.content.Intent
import android.net.Uri
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.InputStream
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

internal const val CONFIG_BACKUP_MAX_BYTES: Int = 1_048_576
internal const val CONFIG_BACKUP_MIME_TYPE: String = "application/json"

internal data class BackupInspection(
    val app: String,
    val schemaVersion: Int,
    val exportedAt: String,
    val includesSecrets: Boolean,
    val settingsFieldCount: Int,
    val aiProviderCount: Int,
    val asrProviderCount: Int,
    val searchProviderCount: Int
) {
    val totalProviderCount: Int
        get() = aiProviderCount + asrProviderCount + searchProviderCount
}

internal data class BackupRedactionCheckResult(
    val ok: Boolean,
    val violations: List<String> = emptyList()
)

internal object ConfigBackupExporter {
    private val SENSITIVE_VALUE_KEYS = setOf(
        "apikey",
        "subtitletranslatesiliconflowkey",
        "secretkey",
        "secretid",
        "password",
        "authorization",
        "accesstoken",
        "refreshtoken",
        "cookie",
        "cookies"
    )

    private val FORBIDDEN_AUTH_KEYS = setOf(
        "sessdata",
        "bili_jct",
        "refresh_token",
        "ac_time_value",
        "dedeuserid",
        "dedeuserid__ckmd5"
    )

    fun formatBackupFileName(
        nowMillis: Long = System.currentTimeMillis(),
        timeZone: TimeZone = TimeZone.getDefault()
    ): String {
        val formatter = SimpleDateFormat("yyyy-MM-dd", Locale.US).apply {
            this.timeZone = timeZone
        }
        return "biliscript-config-${formatter.format(Date(nowMillis))}.json"
    }

    /**
     * Defense-in-depth verification on exported JSON before writing to disk or sharing.
     * Ensures `includesSecrets == false` and no API keys or Bilibili auth secrets leaked anywhere.
     */
    fun verifyRedactedBackupJson(jsonText: String): BackupRedactionCheckResult {
        val trimmed = jsonText.trim()
        if (trimmed.isEmpty()) {
            return BackupRedactionCheckResult(false, listOf("导出内容为空"))
        }
        val root = try {
            JSONObject(trimmed)
        } catch (_: Throwable) {
            return BackupRedactionCheckResult(false, listOf("导出内容不是有效 JSON 对象"))
        }
        val violations = mutableListOf<String>()
        if (root.optString("app") != "biliscript") {
            violations += "app 字段缺失或无效"
        }
        if (root.optInt("schemaVersion", -1) != 1) {
            violations += "schemaVersion 字段无效"
        }
        if (!root.has("includesSecrets") || root.optBoolean("includesSecrets", true)) {
            violations += "includesSecrets 必须为 false"
        }
        inspectJsonValueForSecrets(root, "$", violations)
        return BackupRedactionCheckResult(ok = violations.isEmpty(), violations = violations)
    }

    private fun inspectJsonValueForSecrets(value: Any?, path: String, violations: MutableList<String>) {
        when (value) {
            is JSONObject -> {
                val keys = value.keys()
                while (keys.hasNext()) {
                    val key = keys.next()
                    val normalizedKey = key.trim().lowercase(Locale.ROOT)
                    val child = value.opt(key)
                    val childPath = "$path.$key"
                    if (normalizedKey in FORBIDDEN_AUTH_KEYS) {
                        violations += "检测到禁止导出的认证字段：$childPath"
                    } else if (normalizedKey in SENSITIVE_VALUE_KEYS) {
                        if (hasNonEmptySecretValue(child)) {
                            violations += "检测到未脱敏凭据：$childPath"
                        }
                    }
                    inspectJsonValueForSecrets(child, childPath, violations)
                }
            }
            is JSONArray -> {
                for (index in 0 until value.length()) {
                    inspectJsonValueForSecrets(value.opt(index), "$path[$index]", violations)
                }
            }
        }
    }

    private fun hasNonEmptySecretValue(value: Any?): Boolean = when (value) {
        null, JSONObject.NULL -> false
        is String -> value.trim().isNotEmpty()
        is JSONArray -> value.length() > 0
        is JSONObject -> value.length() > 0
        else -> true
    }

    fun readUtf8WithinLimit(
        context: Context,
        uri: Uri,
        maxBytes: Int = CONFIG_BACKUP_MAX_BYTES
    ): Result<String> = runCatching {
        val stream = context.contentResolver.openInputStream(uri)
            ?: error("无法打开所选配置文件，请检查文件访问权限。")
        stream.use { input ->
            readUtf8WithinLimit(input, maxBytes).getOrThrow()
        }
    }

    fun readUtf8WithinLimit(
        input: InputStream,
        maxBytes: Int = CONFIG_BACKUP_MAX_BYTES
    ): Result<String> = runCatching {
        val output = ByteArrayOutputStream()
        val buffer = ByteArray(8 * 1024)
        var total = 0
        while (true) {
            val read = input.read(buffer)
            if (read == -1) break
            total += read
            if (total > maxBytes) {
                error("配置文件超过 1 MB 上限，已取消导入。")
            }
            output.write(buffer, 0, read)
        }
        output.toByteArray().toString(Charsets.UTF_8)
    }

    fun inspectBackupJson(jsonText: String): Result<BackupInspection> = runCatching {
        val bytes = jsonText.toByteArray(Charsets.UTF_8)
        require(bytes.size <= CONFIG_BACKUP_MAX_BYTES) {
            "配置文件超过 1 MB 上限，已取消导入。"
        }
        val root = try {
            JSONObject(jsonText)
        } catch (_: Throwable) {
            error("文件不是有效的 JSON 格式。")
        }
        val app = root.optString("app")
        require(app == "biliscript") { "该文件不是 BiliScript 配置备份包。" }
        val schemaVersion = root.optInt("schemaVersion", -1)
        require(schemaVersion == 1) { "不支持的配置备份版本（仅支持 schemaVersion: 1）。" }
        val settingsObj = when {
            !root.has("settings") || root.isNull("settings") -> JSONObject()
            root.opt("settings") is JSONObject -> root.getJSONObject("settings")
            else -> error("配置备份包中的 settings 字段格式无效。")
        }
        val providersObj = root.optJSONObject("providers")
        val aiCount = countProviders(providersObj?.optJSONArray("ai"))
        val asrCount = countProviders(providersObj?.optJSONArray("asr"), includeStreaming = true)
        val searchCount = countProviders(providersObj?.optJSONArray("search"))
        BackupInspection(
            app = app,
            schemaVersion = schemaVersion,
            exportedAt = root.optString("exportedAt", ""),
            includesSecrets = root.optBoolean("includesSecrets", false),
            settingsFieldCount = settingsObj.length(),
            aiProviderCount = aiCount,
            asrProviderCount = asrCount,
            searchProviderCount = searchCount
        )
    }

    private fun countProviders(array: JSONArray?, includeStreaming: Boolean = false): Int {
        if (array == null) return 0
        var count = 0
        for (index in 0 until array.length()) {
            val obj = array.optJSONObject(index) ?: continue
            val id = obj.optString("id").trim()
            val baseUrl = obj.optString("baseUrl").trim()
            val streaming = includeStreaming && obj.optString("type") == "custom-streaming" &&
                obj.optString("streamingUrl").startsWith("wss://", ignoreCase = true)
            if (id.isNotEmpty() && (streaming || baseUrl.startsWith("https://", ignoreCase = true))) {
                count += 1
            }
        }
        return count
    }

    suspend fun shareRedactedBackup(
        context: Context,
        redactedJson: String,
        fileName: String = formatBackupFileName(),
        nowMillis: Long = System.currentTimeMillis(),
        onDispatchIntent: ((File, Intent) -> Unit)? = null
    ): Result<File> {
        val check = verifyRedactedBackupJson(redactedJson)
        if (!check.ok) {
            return Result.failure(
                IllegalArgumentException("脱敏校验未通过，已中止导出：${check.violations.joinToString("；")}")
            )
        }
        return ArtifactExporter.shareTempFile(
            context = context,
            fileName = fileName,
            mimeType = CONFIG_BACKUP_MIME_TYPE,
            chooserTitle = "导出脱敏配置",
            bytesProvider = { redactedJson.toByteArray(Charsets.UTF_8) },
            nowMillis = nowMillis,
            onDispatchIntent = onDispatchIntent
        )
    }

    suspend fun writeRedactedExportToUri(
        context: Context,
        uri: Uri,
        redactedJson: String
    ): Result<Unit> {
        val check = verifyRedactedBackupJson(redactedJson)
        if (!check.ok) {
            return Result.failure(
                IllegalArgumentException("脱敏校验未通过，已中止导出：${check.violations.joinToString("；")}")
            )
        }
        return ArtifactExporter.writeToSafUri(context, uri) {
            redactedJson.toByteArray(Charsets.UTF_8)
        }
    }
}
