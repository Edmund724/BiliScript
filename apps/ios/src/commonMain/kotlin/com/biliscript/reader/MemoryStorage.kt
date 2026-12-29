package com.biliscript.reader

import com.biliscript.mobile.reader.MemoryStorage
import kotlinx.serialization.json.JsonObject

internal class WorkerSettings(
    config: JsonObject = JsonObject(emptyMap()),
    speech: JsonObject? = null
) {
    var config = config
        private set
    var speech = speech
        private set

    // 试填与备份只在本次串行求值中可见。中止脚本时 JS 的 finally 可能不会执行。
    suspend fun <T> run(storage: MemoryStorage, action: suspend () -> T): T {
        val original = storage.replaceSettings(config, speech)
        return try {
            action().also {
                config = storage.configuration()
                speech = storage.speechSettings()
            }
        } finally {
            storage.replaceSettings(original.first, original.second)
        }
    }
}
