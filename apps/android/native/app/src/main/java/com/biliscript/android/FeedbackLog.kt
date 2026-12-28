package com.biliscript.android

import android.content.res.AssetManager
import android.database.sqlite.SQLiteDatabase
import androidx.core.database.sqlite.transaction
import com.dokar.quickjs.QuickJs
import com.dokar.quickjs.binding.function
import java.time.Instant
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.withContext
import org.json.JSONObject

internal data class FeedbackSnapshot(
    val enabled: Boolean,
    val usedBytes: Long,
    val records: List<String>
)

internal class FeedbackLog(private val assets: AssetManager, open: () -> SQLiteDatabase) {
    private fun asset(name: String) = assets.open(name).bufferedReader().use { JSONObject(it.readText()) }

    private val policy by lazy { asset("feedback.json") }
    private val catalog by lazy { asset("feedback-catalog.json") }
    private val labels by lazy {
        catalog.keys().asSequence().map(catalog::getJSONObject).groupBy { it.getString("name") }
            .mapValues { (_, entries) ->
                entries.flatMap { entry ->
                    val models = entry.getJSONArray("models")
                    (0 until models.length()).map(models::getString)
                }.toSet()
            }
    }
    val email get() = policy.getString("email")
    val guideUrl get() = policy.getString("androidGuideUrl")
    val videoCommentsUrl get() = policy.getString("videoCommentsUrl")
    val issuesUrl get() = policy.getString("issuesUrl")
    val maxBytes get() = policy.getLong("maxBytes")
    val maxDays get() = policy.getLong("maxDays")
    private val revision = MutableStateFlow(0L)
    val changes = revision.asStateFlow()

    // 日志独立于可备份的设置和按视频淘汰的缓存，沿用数据库的云备份与设备迁移排除规则。
    private val db by lazy {
        open().apply {
            execSQL("CREATE TABLE IF NOT EXISTS diagnostics (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, value BLOB NOT NULL)")
            execSQL("CREATE TABLE IF NOT EXISTS diagnostic_settings (id INTEGER PRIMARY KEY, enabled INTEGER NOT NULL)")
        }
    }

    private fun enabled() = db.compileStatement(
        "SELECT COALESCE((SELECT enabled FROM diagnostic_settings WHERE id = 1), 1)"
    ).use { it.simpleQueryForLong() == 1L }

    private fun usedBytes() = db.compileStatement(
        "SELECT COALESCE(SUM(length(value)), 0) FROM diagnostics"
    ).use { it.simpleQueryForLong() }

    private fun trim(now: Long) {
        db.delete("diagnostics", "at <= ? OR at > ?", arrayOf(
            (now - TimeUnit.DAYS.toMillis(maxDays)).toString(), now.toString()
        ))
        var excess = usedBytes() - maxBytes
        if (excess <= 0L) return
        db.rawQuery("SELECT id, length(value) FROM diagnostics ORDER BY id", null).use { rows ->
            while (rows.moveToNext()) {
                excess -= rows.getLong(1)
                if (excess <= 0) {
                    db.delete("diagnostics", "id <= ?", arrayOf(rows.getLong(0).toString()))
                    break
                }
            }
        }
    }

    suspend fun clear(disable: Boolean) = withContext(Dispatchers.IO) {
        db.transaction {
            delete("diagnostics", null, null)
            if (disable) execSQL("INSERT OR REPLACE INTO diagnostic_settings VALUES (1, 0)")
        }
        revision.update { it + 1 }
    }

    suspend fun enable() = withContext(Dispatchers.IO) {
        db.execSQL("INSERT OR REPLACE INTO diagnostic_settings VALUES (1, 1)")
        revision.update { it + 1 }
    }

    fun expire() = db.transaction { trim(System.currentTimeMillis()) }

    private fun description(code: String): String {
        if (code.matches(Regex("[1-5][0-9]{2}"))) return "HTTP $code"
        return policy.getJSONObject("codes").getString(code)
    }

    suspend fun snapshot(): FeedbackSnapshot = withContext(Dispatchers.IO) {
        val features = policy.getJSONObject("features")
        val outcomes = policy.getJSONObject("outcomes")
        db.transaction {
            trim(System.currentTimeMillis())
            val records = mutableListOf<String>()
            rawQuery("SELECT value FROM diagnostics ORDER BY id DESC", null).use { cursor ->
                while (cursor.moveToNext()) {
                    val event = JSONObject(cursor.getBlob(0).decodeToString())
                    records += buildList {
                        add(Instant.ofEpochMilli(event.getLong("at")).toString())
                        add(features.getString(event.getString("feature")))
                        add(outcomes.getString(event.getString("outcome")))
                        policy.getJSONObject("stages").optString(event.optString("stage"))
                            .takeIf(String::isNotEmpty)?.let { add(it) }
                        add(description(event.getString("code")))
                        val retries = event.getInt("retries")
                        if (retries > 0) add("重试 ${retries} 次")
                        if (event.has("provider")) {
                            val provider = event.getString("provider")
                            val allowed = labels[provider]
                            add(if (allowed == null) "自定义" else provider)
                            if (allowed != null && event.has("model")) {
                                add(event.getString("model").takeIf { it in allowed } ?: "自定义")
                            }
                        }
                    }.joinToString(" · ")
                }
            }
            FeedbackSnapshot(enabled(), usedBytes(), records)
        }
    }

    fun task(feature: String) = Task(feature)

    suspend fun <T> observe(feature: String, operation: suspend Task.() -> T): T {
        val record = task(feature)
        try {
            return record.operation()
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            record.finish(failed = true)
            throw error
        }
    }

    inner class Task internal constructor(private val feature: String) {
        private var stage: String? = null
        private var retryStage: String? = null
        private var code = "unknown"
        private var retries = 0
        private var provider: String? = null
        private var model: String? = null
        private var partial = false
        private var ignored = false
        private var finished = false

        fun nextConnection() = Task(feature).also {
            it.stage = stage
            it.provider = provider
            it.model = model
        }

        fun identify(preset: String, url: String, selected: String) {
            val item = catalog.optJSONObject(preset)
            val alternatives = item?.optJSONArray("alternateUrls")
            val base = url.trimEnd('/')
            val known = item != null && (base.isNotBlank() || url.isEmpty()) && (
                item.optString("baseUrl") == base ||
                    alternatives != null && (0 until alternatives.length()).any { alternatives.optString(it) == base }
                )
            provider = if (known) item.getString("name") else "自定义"
            val models = item?.optJSONArray("models")
            model = when {
                !known || selected.isBlank() -> null
                models != null && (0 until models.length()).any { models.optString(it) == selected } -> selected
                else -> "自定义"
            }
        }

        fun reason(value: String) {
            if (value != "unknown" && (policy.getJSONObject("codes").has(value) || value.matches(Regex("[1-5][0-9]{2}")))) {
                code = value
            }
        }

        fun retry(value: String) {
            retryStage = stage
            retries++
            reason(value)
        }

        suspend fun complete(event: ReaderEvent) {
            if (event.type != "cancelled") finish(event.type == "failed")
        }

        suspend fun finish(failed: Boolean) {
            if (finished || ignored || (!failed && !partial && retries == 0)) return
            finished = true
            val outcome = when {
                failed -> "failed"
                partial -> "partial"
                else -> "recovered"
            }
            try {
                withContext(Dispatchers.IO) {
                    if (!policy.getJSONObject("features").has(feature)) return@withContext
                    db.transaction {
                        if (!enabled()) return@transaction
                        val now = System.currentTimeMillis()
                        val value = JSONObject().put("at", now).put("feature", feature)
                            .put("stage", if (outcome == "recovered") retryStage else stage)
                            .put("outcome", outcome).put("code", code).put("retries", retries)
                            .put("provider", provider).put("model", model).toString().toByteArray()
                        execSQL("INSERT INTO diagnostics (at, value) VALUES (?, ?)", arrayOf(now, value))
                        trim(now)
                        revision.update { it + 1 }
                    }
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                // 本地空间不足时仍应交付业务任务的原始结果。
            }
        }

        fun signal(type: String, value: String) {
            when (type) {
                "stage" -> stage = value.takeIf { policy.getJSONObject("stages").has(it) }
                "retry" -> retry(value)
                "failure" -> reason(value)
                "partial" -> partial = true
                "ignore" -> ignored = true
            }
        }
    }
}

internal fun QuickJs.bindDiagnostics(current: () -> FeedbackLog.Task?) {
    function("__diagnostic") { args ->
        current()?.signal(args[0] as String, args[1] as String)
    }
    function("__diagnosticProvider") { args ->
        current()?.identify(args[0] as String, args[1] as String, args[2] as String)
    }
}
