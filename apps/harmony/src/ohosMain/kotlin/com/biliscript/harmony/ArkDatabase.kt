@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class)

package com.biliscript.harmony

import com.biliscript.mobile.reader.ChatSql
import kotlinx.cinterop.*
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.sync.Mutex
import platform.ArkData.RDB.*

internal fun Int.checkRdb() = check(this == RDB_OK) { "ArkData $this" }

// 阅读线程与各 JSVM 共用连接。同步嵌套调用复用本线程已持有的连接。
@kotlin.native.concurrent.ThreadLocal
private var lockedConnection: ArkDatabase? = null

internal class ArkDatabase(directory: String, bundle: String, name: String) : AutoCloseable, ChatSql {
    private val gate = Mutex()
    private var inTransaction = false
    private val store = memScoped {
        val config = checkNotNull(OH_Rdb_CreateConfig())
        defer { OH_Rdb_DestroyConfig(config) }
        OH_Rdb_SetDatabaseDir(config, directory).checkRdb()
        OH_Rdb_SetBundleName(config, bundle).checkRdb()
        OH_Rdb_SetModuleName(config, "entry").checkRdb()
        OH_Rdb_SetStoreName(config, name).checkRdb()
        OH_Rdb_SetArea(config, RDB_SECURITY_AREA_EL2.toInt()).checkRdb()
        OH_Rdb_SetSecurityLevel(config, S3.toInt()).checkRdb()
        val code = alloc<IntVar>()
        val handle = OH_Rdb_CreateOrOpen(config, code.ptr)
        code.value.checkRdb()
        checkNotNull(handle)
    }

    private val bindings = ArkSqlBindings.open()
    private var closed = false

    private inline fun <T> locked(block: () -> T): T {
        val previous = lockedConnection
        if (previous === this) return block()
        if (!gate.tryLock()) runBlocking { gate.lock() }
        lockedConnection = this
        try {
            check(!closed)
            return block()
        } finally {
            lockedConnection = previous
            gate.unlock()
        }
    }

    override fun close() = locked {
        closed = true
        bindings?.close()
        OH_Rdb_CloseStore(store).checkRdb()
    }

    fun execute(sql: String) = locked { OH_Rdb_Execute(store, sql).checkRdb() }

    fun <T> transaction(block: () -> T): T = locked {
        if (inTransaction) return@locked block()
        OH_Rdb_BeginTransaction(store).checkRdb()
        inTransaction = true
        try {
            val result = block()
            OH_Rdb_Commit(store).checkRdb()
            result
        } catch (failure: Throwable) {
            OH_Rdb_RollBack(store)
            throw failure
        } finally {
            inTransaction = false
        }
    }

    override fun chatTransaction(operation: () -> Boolean) = runCatching {
        locked {
            if (bindings == null || inTransaction) {
                transaction { check(operation()) }
            } else {
                inTransaction = true
                try {
                    check(bindings.transaction(store, operation))
                } finally {
                    inTransaction = false
                }
            }
        }
    }.isSuccess

    override fun queryChat(sql: String, args: List<String>) = runCatching {
        locked {
            when {
                bindings != null -> bindings.query(store, sql, args, ::read)
                else -> query(legacyChatSql(sql, args))
            }
        }
    }.getOrNull()

    override fun executeChat(sql: String, args: List<String>) = runCatching {
        locked {
            when {
                args.isEmpty() && bindings?.active != true -> execute(sql)
                bindings != null -> bindings.execute(store, sql, args)
                else -> execute(legacyChatSql(sql, args))
            }
        }
    }.isSuccess

    private fun MemScope.bucket(values: Array<out Pair<String, String>>): CPointer<OH_VBucket> {
        val bucket = checkNotNull(OH_Rdb_CreateValuesBucket())
        defer { bucket.pointed.destroy!!(bucket) }
        for ((field, value) in values) {
            require('\u0000' !in value)
            bucket.pointed.putText!!(bucket, field.cstr.ptr, value.cstr.ptr).checkRdb()
        }
        return bucket
    }

    fun insert(table: String, vararg values: Pair<String, String>) = locked {
        memScoped {
            val id = OH_Rdb_Insert(store, table, bucket(values))
            check(id > 0 && id != RDB_E_INVALID_ARGS) { "ArkData insert $table $id" }
        }
    }

    fun update(table: String, filter: Pair<String, String>, vararg values: Pair<String, String>) = locked {
        memScoped {
            val count = OH_Rdb_Update(store, bucket(values), predicate(table, arrayOf(filter)))
            check(count == 1) { "ArkData update $table $count" }
        }
    }

    private fun MemScope.predicate(table: String, filters: Array<out Pair<String, String>>): CPointer<OH_Predicates> {
        val predicate = checkNotNull(OH_Rdb_CreatePredicates(table))
        defer { predicate.pointed.destroy!!(predicate) }
        filters.forEachIndexed { index, (field, value) ->
            require('\u0000' !in value)
            val argument = checkNotNull(OH_Rdb_CreateValueObject())
            defer { argument.pointed.destroy!!(argument) }
            argument.pointed.putText!!(argument, value.cstr.ptr).checkRdb()
            if (index > 0) checkNotNull(predicate.pointed.andOperate!!(predicate))
            checkNotNull(predicate.pointed.equalTo!!(predicate, field.cstr.ptr, argument))
        }
        return predicate
    }

    fun delete(table: String, filter: Pair<String, String>) = locked {
        memScoped {
            val count = OH_Rdb_Delete(store, predicate(table, arrayOf(filter)))
            check(count >= 0 && count != RDB_E_INVALID_ARGS) { "ArkData delete $table $count" }
        }
    }

    fun query(sql: String): List<List<String>> = locked {
        if (bindings?.active == true) bindings.query(store, sql, emptyList(), ::read)
        else read(checkNotNull(OH_Rdb_ExecuteQuery(store, sql)))
    }

    fun rows(table: String, columns: List<String>, vararg filters: Pair<String, String>, newest: Boolean = false) = locked {
        memScoped {
            val predicate = predicate(table, filters)
            if (newest) checkNotNull(predicate.pointed.orderBy!!(predicate, "rowid".cstr.ptr, DESC))
            val names = allocArray<CPointerVar<ByteVar>>(columns.size)
            columns.forEachIndexed { index, name -> names[index] = name.cstr.ptr }
            read(checkNotNull(OH_Rdb_Query(store, predicate, names, columns.size)))
        }
    }

    fun value(table: String, column: String, vararg filters: Pair<String, String>): String? =
        rows(table, listOf(column), *filters).singleOrNull()?.single()

    private fun read(cursor: CPointer<OH_Cursor>): List<List<String>> = memScoped {
        defer { cursor.pointed.destroy!!(cursor) }
        val rows = alloc<IntVar>()
        val columns = alloc<IntVar>()
        cursor.pointed.getRowCount!!(cursor, rows.ptr).checkRdb()
        cursor.pointed.getColumnCount!!(cursor, columns.ptr).checkRdb()
        val type = alloc<UIntVar>()
        val integer = alloc<LongVar>()
        val number = alloc<DoubleVar>()
        val size = alloc<ULongVar>()
        List(rows.value) {
            cursor.pointed.goToNextRow!!(cursor).checkRdb()
            List(columns.value) { index ->
                cursor.pointed.getColumnType!!(cursor, index, type.ptr).checkRdb()
                when (type.value) {
                    TYPE_NULL -> ""
                    TYPE_INT64 -> {
                        cursor.pointed.getInt64!!(cursor, index, integer.ptr).checkRdb()
                        integer.value.toString()
                    }
                    TYPE_REAL -> {
                        cursor.pointed.getReal!!(cursor, index, number.ptr).checkRdb()
                        number.value.toString()
                    }
                    TYPE_TEXT -> {
                        cursor.pointed.getSize!!(cursor, index, size.ptr).checkRdb()
                        check(size.value < Int.MAX_VALUE.toULong())
                        val bytes = ByteArray(size.value.toInt() + 1)
                        bytes.usePinned {
                            val data = it.addressOf(0)
                            cursor.pointed.getText!!(cursor, index, data, bytes.size).checkRdb()
                            data.toKString()
                        }
                    }
                    else -> error("ArkData column ${type.value}")
                }
            }
        }
    }
}
