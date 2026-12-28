package com.biliscript.reader

// 仅在主应用显式授权的 B 站请求中使用。凭据和失效检查都留在原生层。
internal interface BiliRequestSession {
    fun cookieFor(url: String, method: String): String?
    fun checkActive()
    fun inspect(status: Int, body: ByteArray)
}
