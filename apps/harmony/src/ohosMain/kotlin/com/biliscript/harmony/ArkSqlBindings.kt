@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class)

package com.biliscript.harmony

import kotlinx.cinterop.*
import platform.ArkData.RDB.OH_Cursor
import platform.posix.RTLD_NOW
import platform.posix.dlclose
import platform.posix.dlopen
import platform.posix.dlsym

private typealias CreateValues = CFunction<() -> COpaquePointer?>
private typealias DestroyValue = CFunction<(COpaquePointer) -> Int>
private typealias PutText = CFunction<(COpaquePointer, CPointer<ByteVar>) -> Int>
private typealias Begin = CFunction<(COpaquePointer, COpaquePointer, CPointer<COpaquePointerVar>) -> Int>
private typealias Query = CFunction<(COpaquePointer, CPointer<ByteVar>, COpaquePointer) -> CPointer<OH_Cursor>?>
private typealias Execute = CFunction<(COpaquePointer, CPointer<ByteVar>, COpaquePointer, CPointer<COpaquePointerVar>) -> Int>

// SQL 参数绑定从 API 18 提供，不能在 API 17 设备加载应用时静态链接这些符号。
internal class ArkSqlBindings private constructor(private val library: COpaquePointer) : AutoCloseable {
    private fun symbol(name: String) = checkNotNull(dlsym(library, name))
    private val create = symbol("OH_Values_Create").reinterpret<CreateValues>()
    private val destroy = symbol("OH_Values_Destroy").reinterpret<DestroyValue>()
    private val append = symbol("OH_Values_PutText").reinterpret<PutText>()
    private val release = symbol("OH_Value_Destroy").reinterpret<DestroyValue>()
    private val querySql = symbol("OH_Rdb_ExecuteQueryV2").reinterpret<Query>()
    private val executeSql = symbol("OH_Rdb_ExecuteV2").reinterpret<Execute>()

    private val options = symbol("OH_RdbTrans_CreateOptions").reinterpret<CreateValues>()
    private val freeOptions = symbol("OH_RdbTrans_DestroyOptions").reinterpret<DestroyValue>()
    private val begin = symbol("OH_Rdb_CreateTransaction").reinterpret<Begin>()
    private val commit = symbol("OH_RdbTrans_Commit").reinterpret<DestroyValue>()
    private val rollback = symbol("OH_RdbTrans_Rollback").reinterpret<DestroyValue>()
    private val freeTransaction = symbol("OH_RdbTrans_Destroy").reinterpret<DestroyValue>()
    private val queryTransaction = symbol("OH_RdbTrans_QuerySql").reinterpret<Query>()
    private val executeTransaction = symbol("OH_RdbTrans_Execute").reinterpret<Execute>()
    private var transaction: COpaquePointer? = null
    val active get() = transaction != null

    // 通过 store 查询可能使用另一条只读连接。事务中的查询必须看到本次未提交的写入。
    fun transaction(store: COpaquePointer, operation: () -> Boolean): Boolean = memScoped {
        val config = checkNotNull(options())
        defer { freeOptions(config) }
        val output = alloc<COpaquePointerVar>()
        output.value = null
        begin(store, config, output.ptr).checkRdb()
        val handle = checkNotNull(output.value)
        defer { freeTransaction(handle) }
        transaction = handle
        var committed = false
        try {
            if (operation()) {
                commit(handle).checkRdb()
                committed = true
            }
            committed
        } finally {
            transaction = null
            if (!committed) rollback(handle).checkRdb()
        }
    }

    private fun MemScope.values(args: List<String>): COpaquePointer {
        val values = checkNotNull(create())
        defer { destroy(values) }
        for (arg in args) {
            require('\u0000' !in arg)
            append(values, arg.cstr.ptr).checkRdb()
        }
        return values
    }

    fun query(
        store: COpaquePointer, sql: String, args: List<String>, read: (CPointer<OH_Cursor>) -> List<List<String>>
    ) = memScoped {
        val handle = transaction
        val query = if (handle == null) querySql else queryTransaction
        read(checkNotNull(query(handle ?: store, sql.cstr.ptr, values(args))))
    }

    fun execute(store: COpaquePointer, sql: String, args: List<String>) = memScoped {
        val result = alloc<COpaquePointerVar>()
        result.value = null
        defer { result.value?.let { release(it) } }
        val handle = transaction
        val execute = if (handle == null) executeSql else executeTransaction
        execute(handle ?: store, sql.cstr.ptr, values(args), result.ptr).checkRdb()
    }

    override fun close() {
        dlclose(library)
    }

    companion object {
        fun open(): ArkSqlBindings? {
            val library = dlopen("libnative_rdb_ndk.z.so", RTLD_NOW) ?: return null
            return try {
                ArkSqlBindings(library)
            } catch (_: IllegalStateException) {
                dlclose(library)
                null
            }
        }
    }
}

// 旧 API 只接受完整语句。占位符来自共享库的静态 SQL，值只以十六进制字节进入字面量。
internal fun legacyChatSql(sql: String, args: List<String>): String = buildString {
    var offset = 0
    for (arg in args) {
        val index = sql.indexOf('?', offset)
        require(index >= 0 && '\u0000' !in arg)
        append(sql, offset, index)
        append("CAST(X'").append(arg.encodeToByteArray().toHexString()).append("' AS TEXT)")
        offset = index + 1
    }
    require(sql.indexOf('?', offset) < 0)
    append(sql, offset, sql.length)
}
