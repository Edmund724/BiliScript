@file:OptIn(
    kotlinx.cinterop.ExperimentalForeignApi::class,
    kotlin.experimental.ExperimentalNativeApi::class,
    kotlinx.coroutines.DelicateCoroutinesApi::class,
    kotlinx.coroutines.ExperimentalCoroutinesApi::class
)

package com.biliscript.harmony

import com.biliscript.mobile.core.utf8IncompleteTail
import com.biliscript.mobile.reader.MemoryStorage
import kotlin.uuid.Uuid
import kotlinx.cinterop.COpaquePointer
import kotlinx.cinterop.reinterpret
import kotlinx.coroutines.*
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonArray

private var registeredSegments: COpaquePointer? = null

@CName("HarmonyRegisterSegments")
fun harmonyRegisterSegments(segments: COpaquePointer) {
    registeredSegments = segments
}

internal suspend fun <T> withIsolatedJsvm(
    workerSource: String,
    name: String = "BiliScript-Jsvm",
    installExtra: (CoroutineScope, JsvmRuntime) -> AutoCloseable? = { _, _ -> null },
    block: suspend (JsvmRuntime) -> T
): T {
    val thread = newSingleThreadContext(name)
    return try {
        withContext(thread) {
            ReaderVm().use { vm ->
                val js = vm.session()
                val storage = MemoryStorage()
                var extra: AutoCloseable? = null
                try {
                    js.bindClock()
                    registeredSegments?.let { js.nativeFunction("__winterSegments", it.reinterpret()) }
                    js.function("__winterUrl") { args -> webParts(args[0] as String, args[1] as String) }
                    js.function("__winterUuid") { Uuid.random().toString() }
                    js.function("__winterEncode") { (it.single() as String).encodeToByteArray() }
                    js.function("__winterDecode") {
                        val bytes = it[0] as ByteArray
                        val tail = if (it[2] == true) bytes.utf8IncompleteTail() else 0
                        val text = bytes.decodeToString(endIndex = bytes.size - tail, throwOnInvalidSequence = it[1] == true)
                        buildJsonArray { add(text); add(tail) }.toString()
                    }
                    storage.bind(js)
                    extra = installExtra(this, js)
                    js.evaluate(workerSource, "biliscript-core.js")
                    block(js)
                } finally {
                    extra?.close()
                    storage.unbind(js)
                    js.close()
                }
            }
        }
    } finally {
        thread.close()
    }
}

internal suspend fun JsvmRuntime.evaluateWorkerJson(payload: JsonObject, body: String): String {
    var output: String? = null
    var failure: String? = null
    val encoded = payload.toString()
    define("__harmonyEval") {
        function("input") { encoded }
        function("done") { output = it.singleOrNull() as? String }
        function("fail") { failure = it.singleOrNull() as? String ?: "worker error" }
    }
    evaluate(
        """
        void __winterEvaluate(async () => {
          const input = JSON.parse(__harmonyEval.input());
          const result = await (async (input) => { $body })(input);
          return typeof result === "string" ? result : JSON.stringify(result ?? null);
        }).then(__harmonyEval.done, error => {
          __harmonyEval.fail(error && error.message ? String(error.message) : String(error));
        });
        """.trimIndent(),
        "harmony-eval.js"
    )
    failure?.let { error(it) }
    return output ?: ""
}
