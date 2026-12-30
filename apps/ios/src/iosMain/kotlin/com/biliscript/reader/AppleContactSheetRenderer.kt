@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class, kotlinx.cinterop.BetaInteropApi::class)

package com.biliscript.reader

import com.biliscript.mobile.reader.ContactSheetCell
import com.biliscript.mobile.reader.ContactSheetCellRole
import kotlinx.cinterop.CValue
import kotlinx.cinterop.DoubleVar
import kotlinx.cinterop.addressOf
import kotlinx.cinterop.alloc
import kotlinx.cinterop.autoreleasepool
import kotlinx.cinterop.memScoped
import kotlinx.cinterop.ptr
import kotlinx.cinterop.useContents
import kotlinx.cinterop.usePinned
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import platform.AVFoundation.AVAssetImageGenerator
import platform.AVFoundation.AVURLAsset
import platform.AVFoundation.AVURLAssetHTTPHeaderFieldsKey
import platform.CoreFoundation.CFAttributedStringCreate
import platform.CoreFoundation.CFDictionaryCreateMutable
import platform.CoreFoundation.CFDictionarySetValue
import platform.CoreFoundation.CFRelease
import platform.CoreFoundation.CFStringCreateWithCString
import platform.CoreFoundation.kCFStringEncodingUTF8
import platform.CoreGraphics.CGBitmapContextCreate
import platform.CoreGraphics.CGBitmapContextCreateImage
import platform.CoreGraphics.CGColorCreate
import platform.CoreGraphics.CGColorRelease
import platform.CoreGraphics.CGColorSpaceCreateDeviceRGB
import platform.CoreGraphics.CGColorSpaceRelease
import platform.CoreGraphics.CGContextAddPath
import platform.CoreGraphics.CGContextClipToRect
import platform.CoreGraphics.CGContextDrawImage
import platform.CoreGraphics.CGContextDrawPath
import platform.CoreGraphics.CGContextFillRect
import platform.CoreGraphics.CGContextRelease
import platform.CoreGraphics.CGContextRestoreGState
import platform.CoreGraphics.CGContextSaveGState
import platform.CoreGraphics.CGContextSetLineWidth
import platform.CoreGraphics.CGContextSetRGBFillColor
import platform.CoreGraphics.CGContextSetRGBStrokeColor
import platform.CoreGraphics.CGContextSetTextMatrix
import platform.CoreGraphics.CGContextSetTextPosition
import platform.CoreGraphics.CGContextSetInterpolationQuality
import platform.CoreGraphics.CGImageAlphaInfo
import platform.CoreGraphics.CGImageGetHeight
import platform.CoreGraphics.CGImageGetWidth
import platform.CoreGraphics.CGImageRef
import platform.CoreGraphics.CGImageRelease
import platform.CoreGraphics.CGInterpolationQuality
import platform.CoreGraphics.CGPathCreateWithRoundedRect
import platform.CoreGraphics.CGPathDrawingMode
import platform.CoreGraphics.CGPathRelease
import platform.CoreGraphics.CGRectMake
import platform.CoreGraphics.CGSizeMake
import platform.CoreGraphics.CGAffineTransformMake
import platform.CoreGraphics.kCGBitmapByteOrder32Big
import platform.CoreMedia.CMTimeMakeWithSeconds
import platform.CoreText.CTFontCreateWithName
import platform.CoreText.CTLineCreateWithAttributedString
import platform.CoreText.CTLineDraw
import platform.CoreText.CTLineGetTypographicBounds
import platform.CoreText.kCTFontAttributeName
import platform.CoreText.kCTForegroundColorAttributeName
import platform.Foundation.NSURL
import platform.UIKit.UIImage
import platform.UIKit.UIImageJPEGRepresentation
import platform.posix.memcpy
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToLong

private const val MAX_CACHED_FRAMES = 18
private const val RENDER_DECODE_MAX_EDGE = 960.0
private const val PROBE_DECODE_MAX_EDGE = 128.0
private const val BADGE_FONT_NAME = "HelveticaNeue-Bold"

internal fun appleContactSheetService(urls: List<String>): VideoFrameSheetService? {
    val accepted = urls.filter(::isAllowedBiliVideoMediaUrl)
    if (accepted.isEmpty()) return null
    return VideoFrameSheetService(AppleContactSheetRenderer(accepted))
}

/**
 * 基于 AVAssetImageGenerator + CoreGraphics + CoreText 的 iOS 原生抽帧与 Contact Sheet 合成器。
 * - 指纹采样固定输出 kCGImageAlphaPremultipliedLast | kCGBitmapByteOrder32Big (RGBA) 字节序。
 * - 合成画布严格按 ContactSheetLayout 的 32px 对齐尺寸绘制，顶左坐标系显式换算为 CG 底左坐标系。
 */
internal class AppleContactSheetRenderer(
    private val candidateUrls: List<String>
) : ContactSheetRendererPort {
    private var activeGenerator: AVAssetImageGenerator? = null
    private var activeUrlIndex = 0
    private val renderFrameCache = LinkedHashMap<Long, CGImageRef>()

    override suspend fun sampleProbe(
        timestampSec: Double,
        probeWidth: Int,
        probeHeight: Int
    ): DecodedFrameProbe? = withContext(Dispatchers.Default) {
        if (probeWidth <= 0 || probeHeight <= 0 || !timestampSec.isFinite() || timestampSec < 0.0) {
            return@withContext null
        }
        autoreleasepool {
            val cgImage = copyFrame(timestampSec, PROBE_DECODE_MAX_EDGE) ?: return@autoreleasepool null
            try {
                val rgba = rasterizeRgba(cgImage, probeWidth, probeHeight) ?: return@autoreleasepool null
                DecodedFrameProbe(
                    timestampSec = timestampSec,
                    width = probeWidth,
                    height = probeHeight,
                    rgba = rgba
                )
            } finally {
                CGImageRelease(cgImage)
            }
        }
    }

    override suspend fun renderSheetJpeg(request: ContactSheetRenderRequest): ByteArray? =
        withContext(Dispatchers.Default) {
            val layout = request.layout
            if (layout.canvasWidth <= 0 || layout.canvasHeight <= 0 || request.frames.isEmpty()) {
                return@withContext null
            }
            autoreleasepool {
                val width = layout.canvasWidth
                val height = layout.canvasHeight
                val colorSpace = CGColorSpaceCreateDeviceRGB() ?: return@autoreleasepool null
                val bitmapInfo = CGImageAlphaInfo.kCGImageAlphaPremultipliedLast.value or kCGBitmapByteOrder32Big
                val context = CGBitmapContextCreate(
                    data = null,
                    width = width.toULong(),
                    height = height.toULong(),
                    bitsPerComponent = 8uL,
                    bytesPerRow = (width * 4).toULong(),
                    space = colorSpace,
                    bitmapInfo = bitmapInfo
                )
                if (context == null) {
                    CGColorSpaceRelease(colorSpace)
                    return@autoreleasepool null
                }
                var outputImage: CGImageRef? = null
                try {
                    CGContextSetInterpolationQuality(context, CGInterpolationQuality.kCGInterpolationHigh)
                    fillArgb(context, request.backgroundColorArgb)
                    CGContextFillRect(context, CGRectMake(0.0, 0.0, width.toDouble(), height.toDouble()))

                    val cellCount = min(layout.cells.size, request.frames.size)
                    for (index in 0 until cellCount) {
                        val cell = layout.cells[index]
                        val frame = request.frames[index]
                        val cgY = (height - cell.y - cell.height).toDouble()
                        val cellRect = CGRectMake(cell.x.toDouble(), cgY, cell.width.toDouble(), cell.height.toDouble())

                        fillArgb(context, request.cellBackgroundColorArgb)
                        CGContextFillRect(context, cellRect)

                        val source = loadCachedRenderFrame(frame.timestampSec)
                        if (source != null) {
                            drawImageFitted(context, source, cellRect, frame.fitMode)
                        }

                        drawBadge(
                            context = context,
                            colorSpace = colorSpace,
                            cell = cell,
                            canvasHeight = height,
                            text = frame.badgeText,
                            request = request
                        )
                    }

                    outputImage = CGBitmapContextCreateImage(context) ?: return@autoreleasepool null
                    val uiImage = UIImage.imageWithCGImage(outputImage)
                    val quality = request.quality.coerceIn(0.1, 1.0)
                    val jpegData = UIImageJPEGRepresentation(uiImage, quality) ?: return@autoreleasepool null
                    val length = jpegData.length.toInt()
                    if (length <= 0) return@autoreleasepool null
                    ByteArray(length).also { bytes ->
                        bytes.usePinned { pinned ->
                            memcpy(pinned.addressOf(0), jpegData.bytes, jpegData.length)
                        }
                    }
                } finally {
                    if (outputImage != null) CGImageRelease(outputImage)
                    CGContextRelease(context)
                    CGColorSpaceRelease(colorSpace)
                }
            }
        }

    override fun close() {
        activeGenerator?.cancelAllCGImageGeneration()
        activeGenerator = null
        for (image in renderFrameCache.values) {
            CGImageRelease(image)
        }
        renderFrameCache.clear()
    }

    private fun loadCachedRenderFrame(timestampSec: Double): CGImageRef? {
        val key = (timestampSec * 10.0).roundToLong()
        renderFrameCache[key]?.let { return it }
        val image = copyFrame(timestampSec, RENDER_DECODE_MAX_EDGE) ?: return null
        if (renderFrameCache.size >= MAX_CACHED_FRAMES) {
            val oldest = renderFrameCache.keys.first()
            renderFrameCache.remove(oldest)?.let { CGImageRelease(it) }
        }
        renderFrameCache[key] = image
        return image
    }

    private fun copyFrame(timestampSec: Double, maxEdge: Double): CGImageRef? {
        val time = CMTimeMakeWithSeconds(max(0.0, timestampSec), 600)
        val tolerance = CMTimeMakeWithSeconds(0.25, 600)
        while (activeUrlIndex < candidateUrls.size) {
            val generator = activeGenerator ?: createGenerator(candidateUrls[activeUrlIndex], maxEdge).also {
                activeGenerator = it
            }
            if (generator == null) {
                activeUrlIndex++
                continue
            }
            generator.maximumSize = CGSizeMake(maxEdge, maxEdge)
            generator.requestedTimeToleranceBefore = tolerance
            generator.requestedTimeToleranceAfter = tolerance
            val image = generator.copyCGImageAtTime(requestedTime = time, actualTime = null, error = null)
            if (image != null) return image
            // 当前 CDN 节点失败时切换到下一个候选地址。
            activeGenerator?.cancelAllCGImageGeneration()
            activeGenerator = null
            activeUrlIndex++
        }
        return null
    }

    private fun createGenerator(rawUrl: String, maxEdge: Double): AVAssetImageGenerator? {
        val url = NSURL.URLWithString(rawUrl) ?: return null
        val options = mapOf<Any?, Any>(
            AVURLAssetHTTPHeaderFieldsKey to mapOf(
                "Referer" to "https://www.bilibili.com/"
            )
        )
        val asset = AVURLAsset.URLAssetWithURL(url, options = options)
        return AVAssetImageGenerator.assetImageGeneratorWithAsset(asset).apply {
            appliesPreferredTrackTransform = true
            maximumSize = CGSizeMake(maxEdge, maxEdge)
        }
    }

    private fun rasterizeRgba(source: CGImageRef, outWidth: Int, outHeight: Int): ByteArray? {
        val colorSpace = CGColorSpaceCreateDeviceRGB() ?: return null
        val bytesPerRow = outWidth * 4
        val rgba = ByteArray(bytesPerRow * outHeight)
        return rgba.usePinned { pinned ->
            val context = CGBitmapContextCreate(
                data = pinned.addressOf(0),
                width = outWidth.toULong(),
                height = outHeight.toULong(),
                bitsPerComponent = 8uL,
                bytesPerRow = bytesPerRow.toULong(),
                space = colorSpace,
                bitmapInfo = CGImageAlphaInfo.kCGImageAlphaPremultipliedLast.value or kCGBitmapByteOrder32Big
            )
            if (context == null) {
                CGColorSpaceRelease(colorSpace)
                return@usePinned null
            }
            try {
                CGContextSetInterpolationQuality(context, CGInterpolationQuality.kCGInterpolationHigh)
                CGContextDrawImage(context, CGRectMake(0.0, 0.0, outWidth.toDouble(), outHeight.toDouble()), source)
                rgba
            } finally {
                CGContextRelease(context)
                CGColorSpaceRelease(colorSpace)
            }
        }
    }

    private fun drawImageFitted(
        context: platform.CoreGraphics.CGContextRef,
        source: CGImageRef,
        rect: CValue<platform.CoreGraphics.CGRect>,
        fitMode: ContactSheetFitMode
    ) {
        val srcW = CGImageGetWidth(source).toDouble()
        val srcH = CGImageGetHeight(source).toDouble()
        if (srcW <= 0.0 || srcH <= 0.0) return

        val (dstX, dstY, dstW, dstH) = rect.useContentsTriple()
        val scale = when (fitMode) {
            ContactSheetFitMode.CONTAIN -> min(dstW / srcW, dstH / srcH)
            ContactSheetFitMode.COVER -> max(dstW / srcW, dstH / srcH)
        }
        val drawW = srcW * scale
        val drawH = srcH * scale
        val drawX = dstX + (dstW - drawW) / 2.0
        val drawY = dstY + (dstH - drawH) / 2.0

        CGContextSaveGState(context)
        try {
            CGContextClipToRect(context, rect)
            CGContextDrawImage(context, CGRectMake(drawX, drawY, drawW, drawH), source)
        } finally {
            CGContextRestoreGState(context)
        }
    }

    private fun drawBadge(
        context: platform.CoreGraphics.CGContextRef,
        colorSpace: platform.CoreGraphics.CGColorSpaceRef,
        cell: ContactSheetCell,
        canvasHeight: Int,
        text: String,
        request: ContactSheetRenderRequest
    ) {
        if (text.isBlank()) return
        val fontSize = max(11.0, min(16.0, cell.height * 0.095))
        val cfFontName = CFStringCreateWithCString(null, BADGE_FONT_NAME, kCFStringEncodingUTF8) ?: return
        val font = CTFontCreateWithName(cfFontName, fontSize, null)
        CFRelease(cfFontName)
        if (font == null) return

        val cfText = CFStringCreateWithCString(null, text, kCFStringEncodingUTF8)
        if (cfText == null) {
            CFRelease(font)
            return
        }
        val textColor = createCgColor(colorSpace, request.badgeTextColorArgb)
        if (textColor == null) {
            CFRelease(cfText)
            CFRelease(font)
            return
        }
        val attrs = CFDictionaryCreateMutable(null, 2, null, null)
        if (attrs == null) {
            CGColorRelease(textColor)
            CFRelease(cfText)
            CFRelease(font)
            return
        }
        try {
            CFDictionarySetValue(attrs, kCTFontAttributeName, font)
            CFDictionarySetValue(attrs, kCTForegroundColorAttributeName, textColor)
            val attrString = CFAttributedStringCreate(null, cfText, attrs) ?: return
            try {
                val line = CTLineCreateWithAttributedString(attrString) ?: return
                try {
                    memScoped {
                        val ascent = alloc<DoubleVar>()
                        val descent = alloc<DoubleVar>()
                        val leading = alloc<DoubleVar>()
                        val textWidth = CTLineGetTypographicBounds(line, ascent.ptr, descent.ptr, leading.ptr)
                        val padX = max(6.0, fontSize * 0.5)
                        val padY = max(3.0, fontSize * 0.28)
                        val margin = max(6.0, cell.height * 0.04)
                        val badgeW = ceil(textWidth + padX * 2.0)
                        val badgeH = ceil(ascent.value + descent.value + padY * 2.0)
                        val badgeX = cell.x + margin
                        val cellTopY = (canvasHeight - cell.y).toDouble()
                        val badgeY = cellTopY - margin - badgeH
                        val corner = min(badgeH / 2.0, 8.0)

                        val badgeRect = CGRectMake(badgeX, badgeY, badgeW, badgeH)
                        val path = CGPathCreateWithRoundedRect(badgeRect, corner, corner, null)
                        if (path != null) {
                            try {
                                val borderColor = if (cell.role == ContactSheetCellRole.PRIMARY) {
                                    request.badgeBorderPrimaryArgb
                                } else {
                                    request.badgeBorderDefaultArgb
                                }
                                fillArgb(context, request.badgeBgColorArgb)
                                strokeArgb(context, borderColor)
                                CGContextSetLineWidth(context, if (cell.role == ContactSheetCellRole.PRIMARY) 2.0 else 1.0)
                                CGContextAddPath(context, path)
                                CGContextDrawPath(context, CGPathDrawingMode.kCGPathFillStroke)
                            } finally {
                                CGPathRelease(path)
                            }
                        }

                        CGContextSaveGState(context)
                        try {
                            CGContextSetTextMatrix(context, CGAffineTransformMake(1.0, 0.0, 0.0, 1.0, 0.0, 0.0))
                            CGContextSetTextPosition(context, badgeX + padX, badgeY + padY + descent.value)
                            CTLineDraw(line, context)
                        } finally {
                            CGContextRestoreGState(context)
                        }
                    }
                } finally {
                    CFRelease(line)
                }
            } finally {
                CFRelease(attrString)
            }
        } finally {
            CFRelease(attrs)
            CGColorRelease(textColor)
            CFRelease(cfText)
            CFRelease(font)
        }
    }

    private fun CValue<platform.CoreGraphics.CGRect>.useContentsTriple(): QuadRect =
        useContents {
            QuadRect(origin.x, origin.y, size.width, size.height)
        }

    private class QuadRect(val x: Double, val y: Double, val w: Double, val h: Double)

    private fun createCgColor(
        colorSpace: platform.CoreGraphics.CGColorSpaceRef,
        argb: Long
    ) = doubleArrayOf(argbR(argb), argbG(argb), argbB(argb), argbA(argb)).usePinned { pinned ->
        CGColorCreate(colorSpace, pinned.addressOf(0))
    }

    private fun fillArgb(context: platform.CoreGraphics.CGContextRef, argb: Long) {
        CGContextSetRGBFillColor(context, argbR(argb), argbG(argb), argbB(argb), argbA(argb))
    }

    private fun strokeArgb(context: platform.CoreGraphics.CGContextRef, argb: Long) {
        CGContextSetRGBStrokeColor(context, argbR(argb), argbG(argb), argbB(argb), argbA(argb))
    }
}

private fun argbA(argb: Long): Double = ((argb ushr 24) and 0xFFL).toDouble() / 255.0
private fun argbR(argb: Long): Double = ((argb ushr 16) and 0xFFL).toDouble() / 255.0
private fun argbG(argb: Long): Double = ((argb ushr 8) and 0xFFL).toDouble() / 255.0
private fun argbB(argb: Long): Double = (argb and 0xFFL).toDouble() / 255.0
