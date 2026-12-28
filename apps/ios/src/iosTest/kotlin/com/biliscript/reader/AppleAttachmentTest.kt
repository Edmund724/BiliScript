@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class, kotlinx.cinterop.BetaInteropApi::class)

package com.biliscript.reader

import com.biliscript.mobile.chat.CHAT_IMAGE_MAX_BYTES
import com.biliscript.mobile.chat.CHAT_IMAGE_MAX_EDGE
import kotlinx.cinterop.addressOf
import kotlinx.cinterop.usePinned
import org.jetbrains.skia.Surface
import org.jetbrains.skia.impl.use
import platform.Foundation.*
import kotlin.test.*

class AppleAttachmentTest {
    @Test
    fun selectedPhotoIsDownsampledBeforePreview() {
        val bytes = Surface.makeRasterN32Premul(2048, 1024).use { surface ->
            surface.canvas.clear(0xff1266cc.toInt())
            surface.makeImageSnapshot().use { image -> checkNotNull(image.encodeToData()).use { it.bytes } }
        }
        selected("照片.png", bytes) { url ->
            val image = preparePhoto(url)
            assertEquals("image/webp", image.mime)
            assertTrue(image.sizeBytes in 1L..CHAT_IMAGE_MAX_BYTES.toLong())
            val full = attachmentPreview(image.dataUrl, CHAT_IMAGE_MAX_EDGE)
            assertEquals(CHAT_IMAGE_MAX_EDGE, full.width)
            assertEquals(CHAT_IMAGE_MAX_EDGE / 2, full.height)
            val preview = attachmentPreview(image.dataUrl, 128)
            assertEquals(128, preview.width)
            assertEquals(64, preview.height)
        }
    }

    @Test
    fun readsAtMostOneExtraByteFromTheDocumentProvider() {
        val bytes = "读取文件📚\n第二段".encodeToByteArray()
        selected("阅读.md", bytes) { url ->
            val excerpt = readDocument(url, 4)
            assertEquals("阅读.md", excerpt.name)
            assertContentEquals(bytes.copyOf(5), excerpt.bytes)
            assertContentEquals(bytes, readDocument(url, bytes.size).bytes)
        }
    }

    @Test
    fun invalidPhotoIsRejectedAtTheFileBoundary() {
        selected("无效.png", "文件损坏".encodeToByteArray()) { url ->
            assertFails { preparePhoto(url) }
        }
    }

    private fun selected(name: String, bytes: ByteArray, checkFile: (NSURL) -> Unit) {
        val fs = NSFileManager.defaultManager
        val directory = checkNotNull(fs.temporaryDirectory.URLByAppendingPathComponent(NSUUID().UUIDString))
        check(fs.createDirectoryAtURL(directory, false, null, null))
        try {
            val url = checkNotNull(directory.URLByAppendingPathComponent(name))
            val data = bytes.usePinned { NSData.create(bytes = it.addressOf(0), length = bytes.size.toULong()) }
            check(data.writeToURL(url, true))
            checkFile(url)
        } finally {
            fs.removeItemAtURL(directory, error = null)
        }
    }
}
