@file:OptIn(ExperimentalUnsignedTypes::class)

package com.biliscript.android

import com.biliscript.mobile.core.JsFunctions
import com.biliscript.mobile.core.JsRuntimePort
import com.dokar.quickjs.QuickJs
import com.dokar.quickjs.binding.asyncFunction
import com.dokar.quickjs.binding.define
import com.dokar.quickjs.binding.function
import kotlinx.coroutines.CoroutineDispatcher

internal fun createJsRuntime(dispatcher: CoroutineDispatcher): JsRuntimePort =
    QuickJsRuntime(QuickJs.create(dispatcher))

private class QuickJsRuntime(private val js: QuickJs) : JsRuntimePort {
    override fun function(name: String, call: (Array<out Any?>) -> Any?) {
        js.function(name) { call(it.hostArguments()).jsValue() }
    }

    override fun define(name: String, bind: JsFunctions.() -> Unit) {
        js.define(name) {
            JsFunctions { method, call ->
                function(method) { call(it.hostArguments()).jsValue() }
            }.bind()
        }
    }

    override fun asyncFunction(name: String, call: suspend (Array<out Any?>) -> Any?) {
        js.asyncFunction(name) { call(it.hostArguments()).jsValue() }
    }

    override suspend fun evaluate(source: String, filename: String) = js.evaluate<String?>(source, filename)

    override fun close() = js.close()
}

// QuickJS 桥在跨堆传递时复制 Uint8Array。Kotlin 侧只转换有符号视图，避免再复制音频块。
private fun Array<Any?>.hostArguments(): Array<Any?> {
    for (index in indices) {
        val value = this[index]
        if (value is UByteArray) this[index] = value.asByteArray()
    }
    return this
}

private fun Any?.jsValue(): Any? = if (this is ByteArray) asUByteArray() else this
