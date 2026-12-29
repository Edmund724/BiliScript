package com.biliscript.mobile.core

internal fun interface JsFunctions {
    fun function(name: String, call: (Array<out Any?>) -> Any?)
}

/**
 * 宿主在同一会话线程串行安装、执行、关闭。异步调用恢复到该线程后再完成 Promise。
 * 绑定只传字符串、数字、布尔值、空值和 ByteArray，Unit 表示无返回值。
 * 两侧各自持有可见字节区间的副本。
 * 脚本返回字符串或空值。执行结束前处理本次异步回调，异常交回调用方。
 */
internal interface JsRuntimePort : JsFunctions {
    fun define(name: String, bind: JsFunctions.() -> Unit)
    fun asyncFunction(name: String, call: suspend (Array<out Any?>) -> Any?)
    suspend fun evaluate(source: String, filename: String): String?
    fun close()
}
