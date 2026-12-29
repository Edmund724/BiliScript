@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class)

package com.biliscript.harmony

import kotlinx.cinterop.*
import platform.ArkData.RDB.*

private fun Int.checkRdb() = check(this == RDB_OK) { "ArkData $this" }

// 仅同步批量导入复用所在线程的事务，其他连接仍各自开事务。
@kotlin.native.concurrent.ThreadLocal
private var importConnection: ArkDatabase? = null

// API 17 的 SQL 执行入口不接受绑定参数。变量通过原生值桶和谓词传入。
internal class ArkDatabase(directory: String, bundle: String, name: String) : AutoCloseable {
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

    override fun close() = OH_Rdb_CloseStore(store).checkRdb()

    fun execute(sql: String) = OH_Rdb_Execute(store, sql).checkRdb()

    fun importBatch(block: () -> Unit) = transaction {
        check(importConnection == null)
        importConnection = this
        try {
            block()
        } finally {
            importConnection = null
        }
    }

    fun <T> transaction(block: () -> T): T {
        if (importConnection === this) return block()
        OH_Rdb_BeginTransaction(store).checkRdb()
        try {
            val result = block()
            OH_Rdb_Commit(store).checkRdb()
            return result
        } catch (failure: Throwable) {
            OH_Rdb_RollBack(store)
            throw failure
        }
    }

    private fun MemScope.bucket(values: Array<out Pair<String, String>>): CPointer<OH_VBucket> {
        val bucket = checkNotNull(OH_Rdb_CreateValuesBucket())
        defer { bucket.pointed.destroy!!(bucket) }
        for ((field, value) in values) {
            require('\u0000' !in value)
            bucket.pointed.putText!!(bucket, field.cstr.ptr, value.cstr.ptr).checkRdb()
        }
        return bucket
    }

    fun insert(table: String, vararg values: Pair<String, String>) = memScoped {
        val id = OH_Rdb_Insert(store, table, bucket(values))
        check(id > 0 && id != RDB_E_INVALID_ARGS) { "ArkData insert $table $id" }
    }

    fun update(table: String, filter: Pair<String, String>, vararg values: Pair<String, String>) = memScoped {
        val count = OH_Rdb_Update(store, bucket(values), predicate(table, arrayOf(filter)))
        check(count == 1) { "ArkData update $table $count" }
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

    fun delete(table: String, filter: Pair<String, String>) = memScoped {
        val count = OH_Rdb_Delete(store, predicate(table, arrayOf(filter)))
        check(count >= 0 && count != RDB_E_INVALID_ARGS) { "ArkData delete $table $count" }
    }

    fun query(sql: String): List<List<String>> = read(checkNotNull(OH_Rdb_ExecuteQuery(store, sql)))

    fun rows(table: String, columns: List<String>, vararg filters: Pair<String, String>, newest: Boolean = false) = memScoped {
        val predicate = predicate(table, filters)
        if (newest) checkNotNull(predicate.pointed.orderBy!!(predicate, "rowid".cstr.ptr, DESC))
        val names = allocArray<CPointerVar<ByteVar>>(columns.size)
        columns.forEachIndexed { index, name -> names[index] = name.cstr.ptr }
        read(checkNotNull(OH_Rdb_Query(store, predicate, names, columns.size)))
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
        val number = alloc<DoubleVar>()
        val size = alloc<ULongVar>()
        List(rows.value) {
            cursor.pointed.goToNextRow!!(cursor).checkRdb()
            List(columns.value) { index ->
                cursor.pointed.getColumnType!!(cursor, index, type.ptr).checkRdb()
                when (type.value) {
                    TYPE_REAL -> {
                        cursor.pointed.getReal!!(cursor, index, number.ptr).checkRdb()
                        number.value.toString()
                    }
                    TYPE_TEXT -> {
                        cursor.pointed.getSize!!(cursor, index, size.ptr).checkRdb()
                        check(size.value < Int.MAX_VALUE.toULong())
                        val bytes = ByteArray(size.value.toInt() + 1)
                        bytes.usePinned {
                            val text = it.addressOf(0)
                            cursor.pointed.getText!!(cursor, index, text, bytes.size).checkRdb()
                            text.toKString()
                        }
                    }
                    else -> error("ArkData column ${type.value}")
                }
            }
        }
    }
}
