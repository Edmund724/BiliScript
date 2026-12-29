@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class, kotlinx.cinterop.BetaInteropApi::class)

package com.biliscript.reader

import kotlinx.cinterop.addressOf
import kotlinx.cinterop.usePinned
import kotlinx.coroutines.*
import platform.Foundation.*
import kotlin.test.*

// 同一纯色 VP8L 数据的两种画布。压缩体很小，不能单凭 HTTP 长度判断解码开销。
private val small = "5249464616000000574542505650384c090000002fdf4143008888fe0700".hexToByteArray()
private val oversized = "5249464616000000574542505650384c090000002f80c277008888fe0700".hexToByteArray()

class AppleCoverTest {
    @Test
    fun rebuildsOnlyVideoThumbnails() {
        assertEquals("https://i0.hdslb.com/bfs/archive/demo.jpg@480w_270h_1c.webp",
            coverThumbnailUrl("http://i0.hdslb.com/bfs/archive/demo.jpg"))
        assertEquals("https://i1.hdslb.com/bfs/bangumi/ep1.png@480w_270h_1c.webp",
            coverThumbnailUrl("//i1.hdslb.com/bfs/bangumi/ep1.png"))
        assertEquals("https://i2.hdslb.com/bfs/archive/a.jpg@480w_270h_1c.webp",
            coverThumbnailUrl("https://i2.hdslb.com:443/bfs/archive/a.jpg@1280w_720h_1c.webp"))
    }

    @Test
    fun articleImagesUseBoundedThumbnails() {
        assertEquals("https://i0.hdslb.com/bfs/new_dyn/demo.jpg@640w_640h_0c.webp",
            coverThumbnailUrl("https://i0.hdslb.com/bfs/new_dyn/demo.jpg"))
        assertEquals("https://i2.hdslb.com/bfs/article/demo.png@640w_640h_0c.webp",
            coverThumbnailUrl("https://i2.hdslb.com/bfs/article/demo.png"))
        assertNull(coverThumbnailUrl("https://i0.hdslb.com/bfs/new_dyn/../face/a.jpg"))
    }

    @Test
    fun rejectsCredentialsAmbiguousHostsAndUnrelatedPaths() {
        assertNull(coverThumbnailUrl("https://127.0.0.1/bfs/archive/demo.jpg"))
        assertNull(coverThumbnailUrl("https://i0.hdslb.com@localhost/bfs/archive/demo.jpg"))
        assertNull(coverThumbnailUrl("https://guest@i0.hdslb.com/bfs/archive/demo.jpg"))
        assertNull(coverThumbnailUrl("https://i1.hdslb.com:8443/bfs/archive/demo.jpg"))
        assertNull(coverThumbnailUrl("https://i2.hdslb.com.example.org/bfs/archive/demo.jpg"))
        assertNull(coverThumbnailUrl("https://i0.hdslb.com/bfs/archive/../face/a.jpg"))
        assertNull(coverThumbnailUrl("https://i0.hdslb.com/bfs/archive/a%2fb.jpg"))
        assertNull(coverThumbnailUrl("https://i0.hdslb.com/bfs/archive/a.jpg?size=full"))
        assertNull(coverThumbnailUrl("https://i0.hdslb.com/bfs/face/a.jpg"))
        assertNull(coverThumbnailUrl("https://i0.hdslb.com/bfs/archive/" + "a/".repeat(4096) + "a.jpg"))
        assertNull(coverThumbnailUrl("https://i0.hdslb.com/bfs/archive/" + "a".repeat(4096) + ".jpg"))
    }

    @Test
    fun decodesCompleteThumbnail() = coverTransfer {
        assertEquals(NSURLSessionResponseAllow, receive())
        chunk(small.copyOfRange(0, 8))
        chunk(small.copyOfRange(8, small.size))
        complete()
        val image = assertNotNull(delegate.image())
        assertEquals(480, image.width)
        assertEquals(270, image.height)
    }

    @Test
    fun refusesRedirect() = coverTransfer {
        var redirect: NSURLRequest? = request
        delegate.URLSession(session, task, response(status = 302), request) { redirect = it }
        assertNull(redirect)
        assertNull(delegate.image())
    }

    @Test
    fun refusesNonImage() = coverTransfer {
        assertEquals(NSURLSessionResponseCancel, receive(type = "text/html"))
        assertNull(delegate.image())
    }

    @Test
    fun refusesOversizedContentLength() = coverTransfer {
        assertEquals(NSURLSessionResponseCancel, receive(length = 4 * 1024 * 1024 + 1))
        assertNull(delegate.image())
    }

    @Test
    fun limitsBodyWhenLengthIsUnknown() = coverTransfer {
        assertEquals(NSURLSessionResponseAllow, receive(length = null))
        chunk(small)
        chunk(ByteArray(4 * 1024 * 1024))
        complete()
        assertNull(delegate.image())
    }

    @Test
    fun refusesTruncatedResponseEvenIfImageIsValid() = coverTransfer {
        assertEquals(NSURLSessionResponseAllow, receive(length = small.size + 1))
        chunk(small)
        complete()
        assertNull(delegate.image())
    }

    @Test
    fun refusesLargeCanvasInsideSmallPayload() = coverTransfer {
        assertEquals(NSURLSessionResponseAllow, receive(length = oversized.size))
        chunk(oversized)
        complete()
        assertNull(delegate.image())
    }

    @Test
    fun cancelledRequestRejectsLateResponse() = coverTransfer {
        coroutineScope {
            val read = async(start = CoroutineStart.UNDISPATCHED) { delegate.image() }
            read.cancelAndJoin()
            assertTrue(read.isCancelled)
        }
        assertEquals(NSURLSessionResponseCancel, receive())
    }
}

// 不启动任务。用系统响应对象向 NSURLSession 的委托交付本地数据。
private class CoverTransfer {
    val delegate = AppleCoverResponse()
    private val address = checkNotNull(NSURL.URLWithString("https://example.invalid/thumbnail"))
    val request = NSURLRequest.requestWithURL(address)
    val session = NSURLSession.sessionWithConfiguration(NSURLSessionConfiguration.ephemeralSessionConfiguration())
    val task = session.dataTaskWithRequest(request)

    fun response(status: Long = 200, type: String = "image/webp", length: Int? = small.size) =
        NSHTTPURLResponse(address, status, "HTTP/1.1", buildMap {
            put("Content-Type", type)
            length?.let { put("Content-Length", it.toString()) }
        })

    fun receive(type: String = "image/webp", length: Int? = small.size): NSURLSessionResponseDisposition {
        var decision: NSURLSessionResponseDisposition? = null
        delegate.URLSession(session, task, response(type = type, length = length)) { decision = it }
        return checkNotNull(decision)
    }

    fun chunk(data: ByteArray) {
        val bytes = data.usePinned { NSData.create(bytes = it.addressOf(0), length = data.size.toULong()) }
        delegate.URLSession(session, task, bytes)
    }

    fun complete() = delegate.URLSession(session, task, didCompleteWithError = null)
}

private fun coverTransfer(block: suspend CoverTransfer.() -> Unit) = runBlocking {
    val transfer = CoverTransfer()
    try {
        transfer.block()
    } finally {
        transfer.session.invalidateAndCancel()
    }
}
