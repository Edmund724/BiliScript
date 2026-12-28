package com.biliscript.android

import android.net.InetAddresses
import java.net.InetAddress
import java.net.NetworkInterface
import java.net.Proxy
import java.net.UnknownHostException
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLException
import okhttp3.Dns
import okhttp3.Request
import org.json.JSONObject

private class NonPublicAddress : UnknownHostException()

private fun isPublicCaptionAddress(address: InetAddress): Boolean {
    if (address.isAnyLocalAddress || address.isLoopbackAddress || address.isLinkLocalAddress ||
        address.isSiteLocalAddress || address.isMulticastAddress) return false
    val bytes = address.address
    val a = bytes[0].toInt() and 255
    val b = bytes[1].toInt() and 255
    val c = bytes[2].toInt() and 255
    if (bytes.size == 16) {
        // 只接受全球单播地址，排除 6to4、Teredo 和文档前缀。
        val prefix = (a shl 8) or b
        val next = (c shl 8) or (bytes[3].toInt() and 255)
        return prefix in 0x2000..0x3fff && prefix != 0x2002 &&
            !(prefix == 0x2001 && (next < 0x200 || next == 0xdb8)) &&
            !(prefix == 0x3fff && next < 0x1000)
    }
    return a in 1..223 && !(a == 100 && b in 64..127) &&
        !(a == 192 && b == 0 && (c == 0 || c == 2)) && !(a == 192 && b == 88 && c == 99) &&
        !(a == 198 && (b in 18..19 || b == 51 && c == 100)) && !(a == 203 && b == 0 && c == 113)
}

private fun requirePublicAddress(address: InetAddress) {
    if (!isPublicCaptionAddress(address) || NetworkInterface.getByInetAddress(address) != null) {
        throw NonPublicAddress()
    }
}

internal class CaptionDns(private val resolver: Dns) : Dns {
    override fun lookup(hostname: String): List<InetAddress> =
        resolver.lookup(hostname).onEach(::requirePublicAddress)
}

// 代理可能在远端再次解析主机名，必须由实际连接使用经过校验的解析结果。
internal val captionClient by lazy {
    sharedHttpClient.newBuilder()
        .proxy(Proxy.NO_PROXY)
        .dns(CaptionDns(Dns.SYSTEM))
        .followRedirects(false)
        .retryOnConnectionFailure(false)
        .pingInterval(15, TimeUnit.SECONDS)
        .build()
}

internal fun captionRequest(config: JSONObject): Request {
    val url = config.getString("url")
    require(url.startsWith("wss://"))
    val request = Request.Builder().url(url)
    config.optString("authorization").takeIf { it.isNotBlank() }?.let { request.header("Authorization", it) }
    return request.build().also {
        // OkHttp 可对 IP 字面量跳过 Dns.lookup。
        val host = it.url.host
        if (InetAddresses.isNumericAddress(host)) requirePublicAddress(InetAddresses.parseNumericAddress(host))
    }
}

internal fun captionNetworkError(cause: Throwable, code: Int? = null): CaptionStreamException = when {
    cause is NonPublicAddress ->
        CaptionStreamException("实时识别仅支持公网 WSS 地址，请检查平台域名和解析结果。", false, "config")
    cause is SSLException ->
        CaptionStreamException("实时识别安全连接失败，请检查平台地址和证书。", false, "network")
    code == 401 || code == 403 ->
        CaptionStreamException("实时识别鉴权失败，请检查平台凭据。", false, code.toString())
    code == 402 || code == 429 ->
        CaptionStreamException("实时识别额度或并发受限，请检查平台用量。", false, code.toString())
    code == 408 || code != null && code >= 500 ->
        CaptionStreamException("实时识别服务暂时不可用，请稍后重试。", true, code.toString())
    code != null || cause is java.net.ProtocolException ->
        CaptionStreamException("实时识别握手失败，请检查平台地址和协议。", false, code?.toString() ?: "network")
    else -> CaptionStreamException("实时识别连接中断，请检查网络后重试。", true, "network")
}
