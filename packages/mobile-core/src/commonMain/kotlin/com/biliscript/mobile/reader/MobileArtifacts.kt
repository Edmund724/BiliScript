package com.biliscript.mobile.reader

import com.biliscript.mobile.core.JsFunctions
import kotlin.time.Clock
import kotlinx.serialization.json.Json

private const val QUOTA = "tencentAsrFlashExhaustedMonth"
private const val CONSENT = "dictationConsent"
private const val CHUNK = "asr-chunk"
private const val READING = "publicReading:"

private fun MobileStorage.saveArtifact(family: String, clip: String, key: String, json: String): List<String> {
    require(clip.isNotBlank() && (family in artifactFamilies || family == READING) && key.startsWith(family))
    val now = Clock.System.now().toEpochMilliseconds()
    val meta = CacheMetadata(key, family, clip, json.encodeToByteArray().size.toLong(), now, now)
    return persist("cache", listOf(LocalRecord(key, json, meta)))
}

private fun MobileStorage.cached(key: String): String? = serialized {
    val value = read("cache", key)
    if (value != null) touch(key, Clock.System.now().toEpochMilliseconds())
    value
}

internal fun MobileStorage.installArtifacts(host: JsFunctions) = with(host) {
    fun preference(key: String) = serialized { read("local", key)?.let { Json.decodeFromString<String>(it) } }
    fun remember(key: String, value: String) = mutation {
        persist("local", listOf(LocalRecord(key, Json.encodeToString(value))))
    }

    function("quotaMonth") { preference(QUOTA) }
    function("markQuotaMonth") { remember(QUOTA, it.single() as String) }
    function("consentKey") { preference(CONSENT) }
    function("confirmConsent") { remember(CONSENT, it.single() as String) }

    function("loadArtifact") { args ->
        val family = args[0] as String
        val key = args[2] as String
        serialized {
            if (family !in artifactFamilies || !key.startsWith(family) ||
                !matchesArtifact(key, family, args[1] as String)) null
            else cached(key)
        }
    }
    function("storeArtifact") { args ->
        mutation { saveArtifact(args[0] as String, args[1] as String, args[2] as String, args[3] as String) }
    }
    function("discardArtifacts") { args ->
        mutation {
            val family = args[0] as String
            val clip = args[1] as String
            require(family in artifactFamilies)
            val keys = Json.decodeFromString<List<String>>(args[2] as String).toSet()
            remove("cache", metadata().filter { it.family == family && it.clipKey == clip && it.key in keys }.map { it.key })
            emptyList()
        }
    }
    function("clearChunks") { args ->
        mutation {
            remove("cache", metadata().filter {
                (it.family == CHUNK || it.family == "asr-pending") && it.clipKey == args[0]
            }.map { it.key })
            emptyList()
        }
    }
    function("subtitleKeys") { args ->
        serialized {
            val rows = metadata().filter { it.clipKey == args[0] && it.family == args[1] }
            Json.encodeToString(rows.sortedByDescending { it.updatedAtMs }.map { it.key })
        }
    }
    function("publicReading") { args -> cached(READING + args[0]) }
    function("rememberReading") { args ->
        mutation { saveArtifact(READING, args[1] as String, READING + args[0], args[2] as String) }
    }
    function("forgetReading") { args ->
        mutation {
            invalidateReading(READING + args[0], args[1] as Boolean)
            emptyList()
        }
    }
}
