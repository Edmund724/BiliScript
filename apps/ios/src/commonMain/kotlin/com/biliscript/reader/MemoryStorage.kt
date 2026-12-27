package com.biliscript.reader

import com.dokar.quickjs.QuickJs
import com.dokar.quickjs.binding.define
import kotlinx.serialization.json.*

internal class MemoryStorage {
    private val scopes = mutableMapOf<String, MutableMap<String,String>>()
    private val entries = mutableMapOf<String,JsonObject>()
    private val held = mutableMapOf<String,Int>()
    private var locks = 0

    private fun table(scope: String) = scopes.getOrPut(scope) { mutableMapOf() }
    private fun remove(scope: String, keys: String) {
        Json.parseToJsonElement(keys).jsonArray.forEach {
            val key = it.jsonPrimitive.content
            table(scope).remove(key)
            if (scope == "cache") entries.remove(key)
        }
    }

    fun assertIdle() {
        check(held.isEmpty() && locks == 0) { "未释放阅读或缓存锁" }
    }

    fun bind(js: QuickJs) {
        js.define("__bsStorage") {
            function("lockCache") { locks++ }
            function("unlockCache") { check(locks > 0); locks-- }
            function("acquireClip") { a ->
                val key = a[0] as String
                held[key] = (held[key] ?: 0) + 1
            }
            function("releaseClip") { a ->
                val key = a[0] as String
                val count = held.getValue(key)
                if (count == 1) held.remove(key) else held[key] = count - 1
                Unit
            }
            function("activeClips") { JsonArray(held.keys.map(::JsonPrimitive)).toString() }
            function("read") { a -> table(a[0] as String)[a[1] as String] }
            function("keys") { a -> JsonArray(table(a[0] as String).keys.sorted().map(::JsonPrimitive)).toString() }
            function("write") { a ->
                val scope = a[0] as String
                Json.parseToJsonElement(a[1] as String).jsonArray.forEach {
                    val row = it.jsonObject
                    val key = row.string("key")
                    table(scope)[key] = row.string("json")
                    if (scope == "cache") entries[key] = JsonObject(row - "json")
                }
                remove("cache", a.getOrNull(2) as? String ?: "[]")
                null
            }
            function("remove") { a -> remove(a[0] as String, a[1] as String); null }
            function("metadata") { JsonArray(entries.values.toList()).toString() }
            function("totalBytes") { entries.values.sumOf { it.getValue("bytes").jsonPrimitive.double } }
            function("touch") { a ->
                val key = a[0] as String
                entries[key]?.let { row ->
                    val t = maxOf((a[1] as Number).toDouble(),row.getValue("lastUsedAtMs").jsonPrimitive.double)
                    entries[key] = JsonObject(row + ("lastUsedAtMs" to JsonPrimitive(t)))
                }
                Unit
            }
        }
    }
}
