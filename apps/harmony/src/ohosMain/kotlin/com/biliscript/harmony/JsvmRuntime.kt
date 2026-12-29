@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class)

package com.biliscript.harmony

import com.biliscript.mobile.core.JsFunctions
import com.biliscript.mobile.core.JsRuntimePort
import kotlinx.cinterop.*
import kotlinx.coroutines.*
import platform.ArkRuntime.JSVM.*
import platform.ArkRuntime.JSVM.JSVM_ValueType.*
import platform.ArkRuntime.JSVM.JSVM_TypedarrayType.JSVM_UINT8_ARRAY
import platform.posix.memcpy

private fun JSVM_Status.checked() {
    check(this == JSVM_Status.JSVM_OK) { "JSVM $this" }
}

private val initialized by lazy { OH_JSVM_Init(null).checked() }

// 虚拟机作用域与所有读写操作都在同一专用线程。
internal class ReaderVm : AutoCloseable {
    private val vm = memScoped {
        initialized
        val result = alloc<JSVM_VMVar>()
        OH_JSVM_CreateVM(cValue<JSVM_CreateVMOptions>().getPointer(this), result.ptr).checked()
        checkNotNull(result.value)
    }
    private val scope = memScoped {
        val result = alloc<JSVM_VMScopeVar>()
        try {
            OH_JSVM_OpenVMScope(vm, result.ptr).checked()
            checkNotNull(result.value)
        } catch (error: Throwable) {
            OH_JSVM_DestroyVM(vm)
            throw error
        }
    }

    fun session() = JsvmRuntime(vm)

    override fun close() {
        try {
            OH_JSVM_CloseVMScope(vm, scope).checked()
        } finally {
            OH_JSVM_DestroyVM(vm).checked()
        }
    }
}

private inline fun value(create: (CPointer<JSVM_ValueVar>) -> JSVM_Status): JSVM_Value = memScoped {
    val result = alloc<JSVM_ValueVar>()
    create(result.ptr).checked()
    checkNotNull(result.value)
}

private fun JSVM_Env.readString(input: JSVM_Value): String = memScoped {
    val size = alloc<ULongVar>()
    OH_JSVM_GetValueStringUtf8(this@readString, input, null, 0u, size.ptr).checked()
    require(size.value < Int.MAX_VALUE.toULong())
    val bytes = ByteArray(size.value.toInt() + 1)
    bytes.usePinned {
        OH_JSVM_GetValueStringUtf8(this@readString, input, it.addressOf(0), bytes.size.toULong(), size.ptr).checked()
    }
    bytes.decodeToString(0, size.value.toInt())
}

private fun JSVM_Env.read(input: JSVM_Value): Any? = memScoped {
    val env = this@read
    val type = alloc<JSVM_ValueType.Var>()
    OH_JSVM_Typeof(env, input, type.ptr).checked()
    when (type.value) {
        JSVM_UNDEFINED, JSVM_NULL -> null
        JSVM_STRING -> env.readString(input)
        JSVM_BOOLEAN -> alloc<BooleanVar>().also { OH_JSVM_GetValueBool(env, input, it.ptr).checked() }.value
        JSVM_NUMBER -> alloc<DoubleVar>().also { OH_JSVM_GetValueDouble(env, input, it.ptr).checked() }.value
        JSVM_OBJECT -> {
            val kind = alloc<JSVM_TypedarrayType.Var>()
            val size = alloc<ULongVar>()
            val data = alloc<COpaquePointerVar>()
            OH_JSVM_GetTypedarrayInfo(env, input, kind.ptr, size.ptr, data.ptr, null, null).checked()
            require(kind.value == JSVM_UINT8_ARRAY && size.value <= Int.MAX_VALUE.toULong())
            // JSVM 返回的 data 已经包括视图偏移。挂起前必须复制，不能持有 JS 堆地址。
            if (size.value == 0uL) ByteArray(0) else checkNotNull(data.value).readBytes(size.value.toInt())
        }
        else -> error("JSVM 不支持参数类型 ${type.value}")
    }
}

private fun JSVM_Env.write(input: Any?): JSVM_Value = value { result ->
    when (input) {
        null -> OH_JSVM_GetNull(this, result)
        Unit -> OH_JSVM_GetUndefined(this, result)
        is Boolean -> OH_JSVM_GetBoolean(this, input, result)
        is Number -> OH_JSVM_CreateDouble(this, input.toDouble(), result)
        is String -> {
            val bytes = input.encodeToByteArray()
            if (bytes.isEmpty()) OH_JSVM_CreateStringUtf8(this, "", 0u, result)
            else bytes.usePinned { OH_JSVM_CreateStringUtf8(this, it.addressOf(0), bytes.size.toULong(), result) }
        }
        is ByteArray -> memScoped {
            val data = alloc<COpaquePointerVar>()
            val length = input.size.toULong()
            val buffer = value { OH_JSVM_CreateArraybuffer(this@write, length, data.ptr, it) }
            if (input.isNotEmpty()) input.usePinned { memcpy(data.value, it.addressOf(0), length) }
            OH_JSVM_CreateTypedarray(this@write, JSVM_UINT8_ARRAY, length, buffer, 0u, result)
        }
        else -> error("JSVM 不支持返回类型 ${input::class.simpleName}")
    }
}

private typealias Binding = (Array<Any?>) -> JSVM_Value

private fun invokeBinding(env: JSVM_Env?, info: JSVM_CallbackInfo?): JSVM_Value? = try {
    memScoped {
        val count = alloc<ULongVar>()
        val data = alloc<COpaquePointerVar>()
        count.value = 0u
        OH_JSVM_GetCbInfo(env, info, count.ptr, null, null, data.ptr).checked()
        val args = allocArray<JSVM_ValueVar>(count.value.toInt())
        OH_JSVM_GetCbInfo(env, info, count.ptr, args, null, data.ptr).checked()
        val call = checkNotNull(data.value).asStableRef<Binding>().get()
        call(Array(count.value.toInt()) { checkNotNull(env).read(checkNotNull(args[it])) })
    }
} catch (error: Throwable) {
    OH_JSVM_ThrowError(env, null, error.message ?: "Kotlin 绑定调用失败")
    null
}

internal class JsvmRuntime(private val vm: JSVM_VM) : JsRuntimePort {
    private val env = memScoped {
        val result = alloc<JSVM_EnvVar>()
        OH_JSVM_CreateEnv(vm, 0u, null, result.ptr).checked()
        checkNotNull(result.value)
    }
    private val bindings = Arena()
    private var evaluation: CoroutineScope? = null
    var closed = false
        private set

    // 环境和句柄只在当前调用栈有效，协程恢复时重新进入同一会话。
    private inline fun <T> enter(run: () -> T): T = memScoped {
        check(!closed) { "JSVM 会话已关闭" }
        val scope = alloc<JSVM_EnvScopeVar>()
        val handles = alloc<JSVM_HandleScopeVar>()
        OH_JSVM_OpenEnvScope(env, scope.ptr).checked()
        try {
            OH_JSVM_OpenHandleScope(env, handles.ptr).checked()
            try {
                run()
            } finally {
                OH_JSVM_CloseHandleScope(env, handles.value).checked()
            }
        } finally {
            OH_JSVM_CloseEnvScope(env, scope.value).checked()
        }
    }

    private fun global() = value { OH_JSVM_GetGlobal(env, it) }

    private fun set(target: JSVM_Value, name: String, method: JSVM_Callback) {
        val fn = value { OH_JSVM_CreateFunction(env, name, JSVM_AUTO_LENGTH, method, it) }
        OH_JSVM_SetNamedProperty(env, target, name, fn).checked()
    }

    fun nativeFunction(name: String, method: JSVM_Callback) = enter { set(global(), name, method) }

    private fun bind(target: JSVM_Value, name: String, call: Binding) {
        val ref = StableRef.create(call)
        bindings.defer { ref.dispose() }
        val method = bindings.alloc<JSVM_CallbackStruct>()
        method.callback = staticCFunction(::invokeBinding)
        method.data = ref.asCPointer()
        set(target, name, method.ptr)
    }

    override fun function(name: String, call: (Array<out Any?>) -> Any?) = enter {
        bind(global(), name) { env.write(call(it)) }
    }

    override fun define(name: String, bind: JsFunctions.() -> Unit) = enter {
        val obj = value { OH_JSVM_CreateObject(env, it) }
        JsFunctions { method, call -> bind(obj, method) { env.write(call(it)) } }.bind()
        OH_JSVM_SetNamedProperty(env, global(), name, obj).checked()
    }

    override fun asyncFunction(name: String, call: suspend (Array<out Any?>) -> Any?) = enter {
        bind(global(), name) { args ->
            val scope = checkNotNull(evaluation)
            val (deferred, promise) = memScoped {
                val handle = alloc<JSVM_DeferredVar>()
                val result = value { OH_JSVM_CreatePromise(env, handle.ptr, it) }
                checkNotNull(handle.value) to result
            }
            scope.launch {
                val result = runCatching { call(args) }
                ensureActive()
                enter {
                    result.fold(
                        { OH_JSVM_ResolveDeferred(env, deferred, env.write(it)) },
                        {
                            val message = env.write(it.message ?: "Kotlin 异步调用失败")
                            val error = value { out -> OH_JSVM_CreateError(env, null, message, out) }
                            OH_JSVM_RejectDeferred(env, deferred, error)
                        }
                    ).checked()
                    drain()
                }
            }
            promise
        }
    }

    private fun drain() = memScoped {
        val pumped = alloc<BooleanVar>()
        do {
            OH_JSVM_PumpMessageLoop(vm, pumped.ptr).checked()
            OH_JSVM_PerformMicrotaskCheckpoint(vm).checked()
        } while (pumped.value)
    }

    private fun JSVM_Status.checkScript(filename: String) = memScoped {
        val pending = alloc<BooleanVar>()
        OH_JSVM_IsExceptionPending(env, pending.ptr).checked()
        if (pending.value) {
            val exception = value { OH_JSVM_GetAndClearLastException(env, it) }
            val message = value { OH_JSVM_CoerceToString(env, exception, it) }
            error("$filename ${env.readString(message)}")
        }
        checked()
    }

    override suspend fun evaluate(source: String, filename: String): String? {
        check(evaluation == null) { "JSVM 会话正在执行脚本" }
        try {
            return coroutineScope {
                evaluation = this
                enter {
                    memScoped {
                        val script = alloc<JSVM_ScriptVar>()
                        val result = alloc<JSVM_ValueVar>()
                        OH_JSVM_CompileScript(env, env.write(source), null, 0u, false, null, script.ptr).checkScript(filename)
                        OH_JSVM_RunScript(env, script.value, result.ptr).checkScript(filename)
                        drain()
                        env.read(checkNotNull(result.value)) as String?
                    }
                }
            }
        } finally {
            evaluation = null
        }
    }

    override fun close() {
        if (closed) return
        evaluation?.cancel()
        OH_JSVM_DestroyEnv(env).checked()
        closed = true
        bindings.clear()
    }
}
