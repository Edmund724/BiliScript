package com.biliscript.mobile.reader

import com.biliscript.mobile.core.JsFunctions

// 只接收共享核心生成的 SQL。参数按占位符顺序绑定，失败须回滚整个事务。
interface ChatSql {
    fun queryChat(sql: String, args: List<String>): List<List<String>>?
    fun executeChat(sql: String, args: List<String>): Boolean
    fun chatTransaction(operation: () -> Boolean): Boolean
}

internal fun ChatSql.query(sql: String, vararg args: String) =
    checkNotNull(queryChat(sql, args.asList())) { "无法读取会话数据库。" }

internal fun ChatSql.exec(sql: String, vararg args: String) {
    check(executeChat(sql, args.asList())) { "无法更新会话数据库。" }
}

// 原生事务回调不能透传 Kotlin 异常。先通知驱动回滚，返回 Kotlin 后再抛出原异常。
internal fun <T> ChatSql.transaction(block: () -> T): T {
    var result: Result<T>? = null
    val committed = chatTransaction {
        val value = runCatching(block)
        result = value
        value.isSuccess
    }
    val value = checkNotNull(result) { "无法开启会话事务。" }.getOrThrow()
    check(committed) { "无法提交会话事务。" }
    return value
}

internal interface RecallIndex {
    fun install(host: JsFunctions, initialize: () -> Unit)
}

internal val VideoTopic.assetKey get() = "$CONVERSATION_PREFIX$clip:$id"
