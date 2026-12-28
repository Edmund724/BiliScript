@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class, kotlinx.cinterop.BetaInteropApi::class)

package com.biliscript.reader

import androidx.compose.ui.graphics.toComposeImageBitmap
import com.biliscript.mobile.chat.*
import kotlinx.cinterop.*
import kotlinx.coroutines.*
import org.jetbrains.skia.EncodedImageFormat
import org.jetbrains.skia.Image
import org.jetbrains.skia.impl.use
import platform.CoreFoundation.*
import platform.CoreGraphics.CGImageRelease
import platform.Foundation.*
import platform.ImageIO.*
import platform.PhotosUI.*
import platform.UIKit.*
import platform.UniformTypeIdentifiers.*
import platform.darwin.NSObject
import platform.posix.memcpy
import kotlin.coroutines.resume
import kotlin.io.encoding.Base64
import kotlin.uuid.Uuid

internal class AppleAttachmentPicker(host: UIViewController) : AttachmentPicker {
    private val delegate = PickerDelegate(host)

    override suspend fun <T> withTextReader(block: suspend Reader.() -> T) = appleConfiguration(block)

    override val decode: ChatImageDecoder = { url, edge ->
        runCatching { attachmentPreview(url, edge) }.getOrNull()
    }

    override suspend fun images(remaining: Int): List<Result<ChatImageAttachment>> {
        if (remaining <= 0) return emptyList()
        val config = PHPickerConfiguration().apply {
            filter = PHPickerFilter.imagesFilter
            selectionLimit = remaining.toLong()
        }
        val picker = PHPickerViewController(configuration = config)
        picker.delegate = delegate
        return delegate.choose(picker).filterIsInstance<PHPickerResult>().take(remaining).map { item ->
            currentCoroutineContext().ensureActive()
            loadPhoto(item.itemProvider)
        }
    }

    override suspend fun files(remaining: Int, maxBytes: Int): List<Result<PickedFile>> {
        if (remaining <= 0) return emptyList()
        val picker = UIDocumentPickerViewController(forOpeningContentTypes = listOf(UTTypeData), asCopy = false)
        picker.allowsMultipleSelection = remaining > 1
        picker.delegate = delegate
        val urls = delegate.choose(picker).filterIsInstance<NSURL>()
        return withContext(Dispatchers.Default) {
            val items = urls.take(remaining).map { url ->
                ensureActive()
                runCatching { readDocument(url, maxBytes) }
            }
            if (urls.size <= remaining) items
            else items + Result.failure(AttachmentRejected("文件数量超过上限，仅添加前 $remaining 个文件。"))
        }
    }
}

private class PickerDelegate(private val host: UIViewController) : NSObject(),
    PHPickerViewControllerDelegateProtocol, UIDocumentPickerDelegateProtocol, UIAdaptivePresentationControllerDelegateProtocol {

    private var pending: CancellableContinuation<List<*>>? = null
    private var sheet: UIViewController? = null

    suspend fun choose(picker: UIViewController): List<*> {
        check(pending == null && host.view.window != null && host.presentedViewController == null)
        return suspendCancellableCoroutine { waiting ->
            sheet = picker
            pending = waiting
            waiting.invokeOnCancellation {
                NSOperationQueue.mainQueue.addOperationWithBlock {
                    if (sheet === picker) finish(picker, emptyList<Any>())
                }
            }
            host.presentViewController(picker, animated = true, completion = null)
            picker.presentationController?.delegate = this
        }
    }

    override fun picker(picker: PHPickerViewController, didFinishPicking: List<*>) =
        finish(picker, didFinishPicking)

    override fun documentPicker(controller: UIDocumentPickerViewController, didPickDocumentsAtURLs: List<*>) =
        finish(controller, didPickDocumentsAtURLs)

    override fun documentPickerWasCancelled(controller: UIDocumentPickerViewController) =
        finish(controller, emptyList<Any>())

    override fun presentationControllerDidDismiss(presentationController: UIPresentationController) =
        finish(presentationController.presentedViewController, emptyList<Any>())

    private fun finish(picker: UIViewController, values: List<*>) {
        if (sheet !== picker) return
        val waiting = pending ?: return
        pending = null
        sheet = null
        if (picker.presentingViewController != null) picker.dismissViewControllerAnimated(true, completion = null)
        if (waiting.isActive) waiting.resume(values)
    }
}

internal fun readDocument(url: NSURL, maxBytes: Int): PickedFile {
    require(url.isFileURL() && maxBytes > 0)
    val scoped = url.startAccessingSecurityScopedResource()
    try {
        var file: PickedFile? = null
        NSFileCoordinator(filePresenter = null).coordinateReadingItemAtURL(url, 0uL, null) { local ->
            if (local == null || !local.isFileURL()) return@coordinateReadingItemAtURL
            val stream = NSInputStream.inputStreamWithURL(local) ?: return@coordinateReadingItemAtURL
            try {
                stream.open()
                // 文档提供方可能没有文件大小，多读一个字节由 worker 统一判断超限。
                val buffer = ByteArray(maxBytes + 1)
                var size = 0
                while (size < buffer.size) {
                    val count = buffer.usePinned {
                        stream.read(it.addressOf(size).reinterpret(), maxLength = (buffer.size - size).toULong())
                    }
                    if (count < 0) return@coordinateReadingItemAtURL
                    if (count == 0L) break
                    size += count.toInt()
                }
                val mime = local.pathExtension?.let { UTType.typeWithFilenameExtension(it)?.preferredMIMEType }
                file = PickedFile(local.lastPathComponent.orEmpty(), mime.orEmpty(), buffer.copyOf(size))
            } finally {
                stream.close()
            }
        }
        return checkNotNull(file)
    } finally {
        if (scoped) url.stopAccessingSecurityScopedResource()
    }
}

private suspend fun loadPhoto(provider: NSItemProvider): Result<ChatImageAttachment> =
    suspendCancellableCoroutine { request ->
        val progress = provider.loadFileRepresentationForTypeIdentifier(UTTypeImage.identifier) { url, _ ->
            // 系统只保证临时文件在回调返回前可读。
            if (request.isActive) request.resume(runCatching {
                autoreleasepool { preparePhoto(checkNotNull(url)) }
            })
        }
        request.invokeOnCancellation { progress.cancel() }
    }

internal fun attachmentPreview(url: String, edge: Int): androidx.compose.ui.graphics.ImageBitmap {
    val bytes = Base64.decode(url.substringAfter(','))
    require(bytes.size in 1..CHAT_IMAGE_MAX_BYTES)
    val data = bytes.usePinned { NSData.create(bytes = it.addressOf(0), length = bytes.size.toULong()) }
    return Image.makeFromEncoded(appleThumbnail(data, edge)).toComposeImageBitmap()
}

internal fun preparePhoto(url: NSURL): ChatImageAttachment {
    require(url.isFileURL())
    val thumb = appleThumbnail(url, CHAT_IMAGE_MAX_EDGE)
    Image.makeFromEncoded(thumb).use { image ->
        for (quality in 90 downTo 30 step 10) {
            val bytes = image.encodeToData(EncodedImageFormat.WEBP, quality)?.use { data ->
                if (data.size in 1..CHAT_IMAGE_MAX_BYTES) data.bytes else null
            } ?: continue
            return ChatImageAttachment(
                id = Uuid.random().toString(), name = "图片.webp", mime = "image/webp",
                dataUrl = "data:image/webp;base64," + Base64.encode(bytes), sizeBytes = bytes.size.toLong()
            )
        }
    }
    throw AttachmentRejected("图片压缩后仍超过 1 MB，请换一张更小的图片。")
}

// 先让 ImageIO 按显示方向缩采样，避免整张照片解码后再缩放，也不带出原照片的定位信息。
private fun appleThumbnail(input: Any, edge: Int): ByteArray {
    require(edge > 0)
    val handle = checkNotNull(CFBridgingRetain(input))
    val source = try {
        if (input is NSURL) CGImageSourceCreateWithURL(handle.reinterpret(), null)
        else CGImageSourceCreateWithData(handle.reinterpret(), null)
    } finally {
        CFRelease(handle)
    }
    checkNotNull(source)
    val options = checkNotNull(CFDictionaryCreateMutable(null, 0, null, null))
    val maxEdge = checkNotNull(CFBridgingRetain(edge))
    val frame = try {
        CFDictionarySetValue(options, kCGImageSourceCreateThumbnailFromImageAlways, kCFBooleanTrue)
        CFDictionarySetValue(options, kCGImageSourceCreateThumbnailWithTransform, kCFBooleanTrue)
        CFDictionarySetValue(options, kCGImageSourceThumbnailMaxPixelSize, maxEdge)
        CGImageSourceCreateThumbnailAtIndex(source, 0uL, options)
    } finally {
        CFRelease(options)
        CFRelease(maxEdge)
        CFRelease(source)
    }
    checkNotNull(frame)
    try {
        val data = checkNotNull(UIImagePNGRepresentation(UIImage.imageWithCGImage(frame)))
        val bytes = ByteArray(data.length.toInt())
        bytes.usePinned { memcpy(it.addressOf(0), data.bytes, data.length) }
        return bytes
    } finally {
        CGImageRelease(frame)
    }
}
