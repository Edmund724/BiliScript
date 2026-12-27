@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class, kotlinx.cinterop.BetaInteropApi::class)

package com.biliscript.reader

import com.biliscript.mobile.settings.ReadingFontManifest
import kotlinx.cinterop.addressOf
import kotlinx.cinterop.usePinned
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.runBlocking
import platform.Foundation.*
import kotlin.test.*

private val packed = "73caccc90c4e2eca2c285128492d2e5148492c490400".hexToByteArray()
private val fixture = ReadingFontManifest(
    url = "https://example.invalid/font.zip",
    archiveBytes = 100,
    offset = 7,
    compressedBytes = 22,
    bytes = 20,
    sha256 = "5f9d4b681f70294ba7aff7ac95f153d350213ead4bc31b36f6f31e10fa333756",
    licenseUrl = "https://example.invalid/license.pdf",
    sample = "BiliScript test data"
)

class AppleReadingFontTest {
    @Test
    fun acceptsExactRangeAndVerifiesInflatedBytes() = transfer {
        assertEquals(NSURLSessionResponseAllow, respond())
        chunk(packed.copyOfRange(0, 11))
        chunk(packed.copyOfRange(11, 22))
        complete()
        assertEquals(listOf(50, 100), progress)
        assertEquals(fixture.sample, download.read().decodeToString())
    }

    @Test
    fun refusesRedirectAndFullArchive() = transfer {
        var redirected: NSURLRequest? = request
        download.URLSession(session, task, response(302, "bytes 7-28/100"), request) { redirected = it }
        assertNull(redirected)
        assertEquals(NSURLSessionResponseCancel, respond(status = 200))
        assertFailsWith<IllegalStateException> { download.read() }
    }

    @Test
    fun refusesWrongRange() = transfer {
        assertEquals(NSURLSessionResponseCancel, respond(range = "bytes 8-29/100"))
        assertFailsWith<IllegalStateException> { download.read() }
    }

    @Test
    fun refusesMismatchedLength() = transfer {
        assertEquals(NSURLSessionResponseCancel, respond(length = 23))
        assertFailsWith<IllegalStateException> { download.read() }
    }

    @Test
    fun refusesOversizedResponse() = transfer {
        assertEquals(NSURLSessionResponseAllow, respond())
        chunk(packed + 0)
        complete()
        assertFailsWith<IllegalStateException> { download.read() }
    }

    @Test
    fun refusesTruncatedResponse() = transfer {
        assertEquals(NSURLSessionResponseAllow, respond())
        chunk(packed.copyOf(21))
        complete()
        assertFailsWith<IllegalStateException> { download.read() }
    }

    @Test
    fun refusesIncompleteDeflateEvenAtExpectedOutputSize() = transfer(fixture.copy(compressedBytes = 21)) {
        assertEquals(NSURLSessionResponseAllow, respond(range = "bytes 7-27/100", length = 21))
        chunk(packed.copyOf(21))
        complete()
        assertFailsWith<IllegalStateException> { download.read() }
    }

    @Test
    fun refusesTrailingDeflateBytes() = transfer(fixture.copy(compressedBytes = 23)) {
        assertEquals(NSURLSessionResponseAllow, respond(range = "bytes 7-29/100", length = 23))
        chunk(packed + 0)
        complete()
        assertFailsWith<IllegalStateException> { download.read() }
    }

    @Test
    fun limitsInflatedSize() = transfer(fixture.copy(bytes = 19)) {
        assertEquals(NSURLSessionResponseAllow, respond())
        chunk(packed)
        complete()
        assertFailsWith<IllegalStateException> { download.read() }
    }

    @Test
    fun refusesWrongDigest() = transfer(fixture.copy(sha256 = "00".repeat(32))) {
        assertEquals(NSURLSessionResponseAllow, respond())
        chunk(packed)
        complete()
        assertFailsWith<IllegalStateException> { download.read() }
    }

    @Test
    fun cancellationDiscardsLateData() = transfer {
        assertEquals(NSURLSessionResponseAllow, respond())
        coroutineScope {
            val reader = async(start = CoroutineStart.UNDISPATCHED) { download.read() }
            reader.cancelAndJoin()
            assertTrue(reader.isCancelled)
        }
        chunk(packed)
        complete()
        assertTrue(progress.isEmpty())
    }
}

// NSURLSessionTask 始终挂起。仅向系统委托交付内存中的响应，测试不依赖外网或真实字体。
private class Transfer(source: ReadingFontManifest) {
    val progress = mutableListOf<Int>()
    val download = ReadingFontDownload(source) { progress.add(it) }
    val session = NSURLSession.sessionWithConfiguration(NSURLSessionConfiguration.ephemeralSessionConfiguration())
    private val address = checkNotNull(NSURL.URLWithString(source.url))
    val request = NSURLRequest.requestWithURL(address)
    val task = session.dataTaskWithRequest(request)

    fun response(status: Long, range: String, length: Int = 22) = NSHTTPURLResponse(
        address, status, "HTTP/1.1",
        mapOf("Content-Range" to range, "Content-Length" to length.toString())
    )

    fun respond(status: Long = 206, range: String = "bytes 7-28/100", length: Int = 22): NSURLSessionResponseDisposition {
        var disposition: NSURLSessionResponseDisposition? = null
        download.URLSession(session, task, response(status, range, length)) { disposition = it }
        return checkNotNull(disposition)
    }

    fun chunk(data: ByteArray) {
        val bytes = data.usePinned { NSData.create(bytes = it.addressOf(0), length = data.size.toULong()) }
        download.URLSession(session, task, bytes)
    }

    fun complete() = download.URLSession(session, task, didCompleteWithError = null)
}

private fun transfer(source: ReadingFontManifest = fixture, block: suspend Transfer.() -> Unit) = runBlocking {
    val transfer = Transfer(source)
    try {
        transfer.block()
    } finally {
        transfer.session.invalidateAndCancel()
    }
}
