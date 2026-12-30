package com.biliscript.android.ui.chat

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.Typeface
import android.os.Build
import android.util.Base64
import com.biliscript.android.model.ChatImageAttachment
import com.biliscript.mobile.reader.CONTACT_SHEET_BADGE_BG_COLOR_ARGB
import com.biliscript.mobile.reader.CONTACT_SHEET_BADGE_BORDER_DEFAULT_ARGB
import com.biliscript.mobile.reader.CONTACT_SHEET_BADGE_BORDER_PRIMARY_ARGB
import com.biliscript.mobile.reader.CONTACT_SHEET_BADGE_TEXT_COLOR_ARGB
import com.biliscript.mobile.reader.CONTACT_SHEET_BG_COLOR_ARGB
import com.biliscript.mobile.reader.CONTACT_SHEET_CELL_BG_COLOR_ARGB
import com.biliscript.mobile.reader.CONTACT_SHEET_DEFAULT_ASPECT_RATIO
import com.biliscript.mobile.reader.CONTACT_SHEET_DEFAULT_GAP_PX
import com.biliscript.mobile.reader.CONTACT_SHEET_DEFAULT_MAX_BYTES
import com.biliscript.mobile.reader.CONTACT_SHEET_DEFAULT_QUALITY_STEPS
import com.biliscript.mobile.reader.CONTACT_SHEET_DEFAULT_WIDTH
import com.biliscript.mobile.reader.CONTACT_SHEET_MIN_DOWNSCALED_WIDTH
import com.biliscript.mobile.reader.CONTACT_SHEET_PATCH_SIZE
import com.biliscript.mobile.reader.ContactSheetAttachmentMeta
import com.biliscript.mobile.reader.ContactSheetBadgeInput
import com.biliscript.mobile.reader.ContactSheetCellRole
import com.biliscript.mobile.reader.ContactSheetLayout
import com.biliscript.mobile.reader.ContactSheetMode
import com.biliscript.mobile.reader.ContactSheetPlanOptions
import com.biliscript.mobile.reader.FrameDedupeCandidate
import com.biliscript.mobile.reader.FrameDedupeOptions
import com.biliscript.mobile.reader.FrameVisualFingerprint
import com.biliscript.mobile.reader.alignToPatch
import com.biliscript.mobile.reader.filterDistinctFrames
import com.biliscript.mobile.reader.formatContactSheetBadge
import com.biliscript.mobile.reader.planContactSheetLayout
import java.io.ByteArrayOutputStream
import java.util.UUID
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.roundToInt

internal enum class ContactSheetFitMode {
    CONTAIN,
    COVER
}

internal enum class ContactSheetOutputMime(val wireValue: String, val extension: String) {
    JPEG("image/jpeg", "jpg"),
    WEBP("image/webp", "webp")
}

internal data class ContactSheetFrameInput(
    val bitmap: Bitmap,
    val timestampSec: Double,
    val fingerprint: FrameVisualFingerprint? = null,
    val rank: Int? = null,
    val danmakuCount: Int? = null
)

internal data class ContactSheetRenderOptions(
    val mode: ContactSheetMode,
    val targetWidth: Int = CONTACT_SHEET_DEFAULT_WIDTH,
    val gapPx: Int = CONTACT_SHEET_DEFAULT_GAP_PX,
    val aspectRatio: Double = CONTACT_SHEET_DEFAULT_ASPECT_RATIO,
    val patchSize: Int = CONTACT_SHEET_PATCH_SIZE,
    val fitMode: ContactSheetFitMode? = null,
    val maxBytes: Int = CONTACT_SHEET_DEFAULT_MAX_BYTES,
    val preferredMime: ContactSheetOutputMime = ContactSheetOutputMime.JPEG,
    val qualitySteps: List<Double> = CONTACT_SHEET_DEFAULT_QUALITY_STEPS,
    val maxKeptFrames: Int? = null,
    val filterDarkFrames: Boolean = false,
    val dedupeOptions: FrameDedupeOptions = FrameDedupeOptions(),
    val usedPeakFallback: Boolean = false,
    val useHours: Boolean = false
)

internal data class RenderedContactSheet(
    val bytes: ByteArray,
    val mime: String,
    val meta: ContactSheetAttachmentMeta,
    val quality: Double
) {
    fun toChatImageAttachment(name: String = defaultAttachmentName()): ChatImageAttachment {
        val ext = if (mime == ContactSheetOutputMime.WEBP.wireValue) "webp" else "jpg"
        val cleanBase = name
            .replace(Regex("[\\r\\n\\u0000]+"), " ")
            .trim()
            .substringBeforeLast('.', name)
            .ifBlank { "sheet-${meta.mode.wireValue}" }
        val base64 = Base64.encodeToString(bytes, Base64.NO_WRAP)
        return ChatImageAttachment(
            id = "img-${UUID.randomUUID()}",
            name = "$cleanBase.$ext",
            mime = mime,
            dataUrl = "data:$mime;base64,$base64",
            sizeBytes = bytes.size.toLong()
        )
    }

    private fun defaultAttachmentName(): String =
        "contact-sheet-${meta.mode.wireValue}-${meta.cellCount}f"
}

internal data class ContactSheetActions(
    val generatingMode: ContactSheetMode? = null,
    val canMergeDraftImages: Boolean = false,
    val onGenerateSheet: ((ContactSheetMode) -> Unit)? = null,
    val onMergeDraftImages: (() -> Unit)? = null
)

internal data class SheetFloatRect(
    val left: Float,
    val top: Float,
    val right: Float,
    val bottom: Float
) {
    val width: Float get() = right - left
    val height: Float get() = bottom - top
}

internal data class FrameSelectionOutcome<T>(
    val selected: List<T>,
    val droppedDarkCount: Int,
    val droppedDuplicateCount: Int,
    val usedDedupeFallback: Boolean
)

internal object ContactSheetRenderer {
    fun computeContainDestRect(
        srcWidth: Int,
        srcHeight: Int,
        dstX: Int,
        dstY: Int,
        dstWidth: Int,
        dstHeight: Int
    ): SheetFloatRect {
        val safeSrcW = srcWidth.coerceAtLeast(1).toFloat()
        val safeSrcH = srcHeight.coerceAtLeast(1).toFloat()
        val safeDstW = dstWidth.coerceAtLeast(1).toFloat()
        val safeDstH = dstHeight.coerceAtLeast(1).toFloat()
        val srcRatio = safeSrcW / safeSrcH
        val dstRatio = safeDstW / safeDstH
        val drawW: Float
        val drawH: Float
        if (srcRatio > dstRatio) {
            drawW = safeDstW
            drawH = safeDstW / srcRatio
        } else {
            drawH = safeDstH
            drawW = safeDstH * srcRatio
        }
        val left = dstX + (safeDstW - drawW) / 2f
        val top = dstY + (safeDstH - drawH) / 2f
        return SheetFloatRect(left, top, left + drawW, top + drawH)
    }

    fun computeCoverSrcRect(
        srcWidth: Int,
        srcHeight: Int,
        dstWidth: Int,
        dstHeight: Int
    ): SheetFloatRect {
        val safeSrcW = srcWidth.coerceAtLeast(1).toFloat()
        val safeSrcH = srcHeight.coerceAtLeast(1).toFloat()
        val srcRatio = safeSrcW / safeSrcH
        val dstRatio = dstWidth.coerceAtLeast(1).toFloat() / dstHeight.coerceAtLeast(1).toFloat()
        var left = 0f
        var top = 0f
        var cropW = safeSrcW
        var cropH = safeSrcH
        if (srcRatio > dstRatio) {
            cropW = safeSrcH * dstRatio
            left = (safeSrcW - cropW) / 2f
        } else {
            cropH = safeSrcW / dstRatio
            top = (safeSrcH - cropH) / 2f
        }
        return SheetFloatRect(left, top, left + cropW, top + cropH)
    }

    fun computeDownscaledWidth(
        currentWidth: Int,
        patchSize: Int = CONTACT_SHEET_PATCH_SIZE
    ): Int = maxOf(
        CONTACT_SHEET_MIN_DOWNSCALED_WIDTH,
        alignToPatch(floor(currentWidth * 0.75).toInt(), patchSize)
    )

    fun <T> capFramesEvenly(items: List<T>, maxCount: Int?): List<T> {
        if (maxCount == null || maxCount <= 0 || items.size <= maxCount) return items
        if (maxCount == 1) return listOf(items.first())
        val step = (items.size - 1).toDouble() / (maxCount - 1).toDouble()
        return List(maxCount) { i -> items[(i * step).roundToInt().coerceIn(0, items.lastIndex)] }
    }

    fun <T> selectDistinctByFingerprint(
        items: List<T>,
        mode: ContactSheetMode,
        filterDarkFrames: Boolean,
        dedupeOptions: FrameDedupeOptions,
        maxKeptFrames: Int?,
        timestampOf: (T) -> Double,
        fingerprintOf: (T) -> FrameVisualFingerprint?
    ): FrameSelectionOutcome<T> {
        if (items.size <= 1) {
            return FrameSelectionOutcome(
                selected = items,
                droppedDarkCount = 0,
                droppedDuplicateCount = 0,
                usedDedupeFallback = false
            )
        }
        val shouldFilter = mode == ContactSheetMode.SLIDES || filterDarkFrames
        if (!shouldFilter) {
            return FrameSelectionOutcome(
                selected = capFramesEvenly(items, maxKeptFrames),
                droppedDarkCount = 0,
                droppedDuplicateCount = 0,
                usedDedupeFallback = false
            )
        }

        class IndexedEntry(
            val value: T,
            override val timestampSec: Double,
            val fp: FrameVisualFingerprint
        ) : FrameDedupeCandidate {
            override val dhash: String get() = fp.dhash
            override val meanLuma: Double get() = fp.meanLuma
            override val lumaStdDev: Double get() = fp.lumaStdDev
        }

        val withFp = ArrayList<IndexedEntry>(items.size)
        val withoutFp = ArrayList<T>()
        for (item in items) {
            val fp = fingerprintOf(item)
            if (fp != null) {
                withFp.add(IndexedEntry(item, timestampOf(item), fp))
            } else {
                withoutFp.add(item)
            }
        }
        if (withFp.isEmpty()) {
            return FrameSelectionOutcome(
                selected = capFramesEvenly(items, maxKeptFrames),
                droppedDarkCount = 0,
                droppedDuplicateCount = 0,
                usedDedupeFallback = false
            )
        }
        val effectiveOptions = if (mode == ContactSheetMode.SLIDES) {
            dedupeOptions.copy(
                keepFallbackWhenEmpty = dedupeOptions.keepFallbackWhenEmpty && withoutFp.isEmpty()
            )
        } else {
            dedupeOptions.copy(
                maxHammingDistance = -1,
                keepFallbackWhenEmpty = dedupeOptions.keepFallbackWhenEmpty && withoutFp.isEmpty()
            )
        }
        val result = filterDistinctFrames(withFp, effectiveOptions)
        val merged = ArrayList<T>(result.kept.size + withoutFp.size)
        for (kept in result.kept) merged.add(kept.value)
        merged.addAll(withoutFp)
        merged.sortBy(timestampOf)
        return FrameSelectionOutcome(
            selected = capFramesEvenly(merged, maxKeptFrames),
            droppedDarkCount = result.darkDroppedCount,
            droppedDuplicateCount = result.duplicateDroppedCount,
            usedDedupeFallback = result.usedFallback
        )
    }

    fun render(
        frames: List<ContactSheetFrameInput>,
        options: ContactSheetRenderOptions
    ): RenderedContactSheet {
        require(frames.isNotEmpty()) { "拼图候选帧不能为空" }
        val shouldComputeFp = options.mode == ContactSheetMode.SLIDES || options.filterDarkFrames
        val prepared = if (shouldComputeFp) {
            frames.map { frame ->
                if (frame.fingerprint != null) frame
                else frame.copy(fingerprint = FrameProbe.computeFrameFingerprint(frame.bitmap))
            }
        } else {
            frames
        }

        val selection = selectDistinctByFingerprint(
            items = prepared,
            mode = options.mode,
            filterDarkFrames = options.filterDarkFrames,
            dedupeOptions = options.dedupeOptions,
            maxKeptFrames = options.maxKeptFrames,
            timestampOf = { it.timestampSec },
            fingerprintOf = { it.fingerprint }
        )
        require(selection.selected.isNotEmpty()) { "过滤暗帧与重复帧后没有可用画面" }

        val selected = selection.selected
        val qualitySteps = options.qualitySteps.ifEmpty { CONTACT_SHEET_DEFAULT_QUALITY_STEPS }
        val patchSize = options.patchSize
        var targetWidth = alignToPatch(options.targetWidth, patchSize)
        var layout = planContactSheetLayout(
            ContactSheetPlanOptions(
                mode = options.mode,
                frameCount = selected.size,
                targetWidth = targetWidth,
                gapPx = options.gapPx,
                aspectRatio = options.aspectRatio,
                patchSize = patchSize
            )
        )

        var bitmap = paintSheet(layout, selected, options)
        var bestBytes: ByteArray
        var bestQuality = qualitySteps.first()
        try {
            bestBytes = encodeBitmap(bitmap, options.preferredMime, bestQuality)
            if (bestBytes.size > options.maxBytes) {
                for (i in 1 until qualitySteps.size) {
                    val q = qualitySteps[i]
                    val candidate = encodeBitmap(bitmap, options.preferredMime, q)
                    if (candidate.size < bestBytes.size) {
                        bestBytes = candidate
                        bestQuality = q
                    }
                    if (candidate.size <= options.maxBytes) break
                }
            }

            if (bestBytes.size > options.maxBytes && targetWidth > CONTACT_SHEET_MIN_DOWNSCALED_WIDTH) {
                val reducedWidth = computeDownscaledWidth(targetWidth, patchSize)
                if (reducedWidth < targetWidth) {
                    bitmap.recycle()
                    targetWidth = reducedWidth
                    layout = planContactSheetLayout(
                        ContactSheetPlanOptions(
                            mode = options.mode,
                            frameCount = selected.size,
                            targetWidth = targetWidth,
                            gapPx = options.gapPx,
                            aspectRatio = options.aspectRatio,
                            patchSize = patchSize
                        )
                    )
                    bitmap = paintSheet(layout, selected, options)
                    val fallbackQuality = qualitySteps.last()
                    val candidate = encodeBitmap(bitmap, options.preferredMime, fallbackQuality)
                    if (candidate.size < bestBytes.size) {
                        bestBytes = candidate
                        bestQuality = fallbackQuality
                    }
                }
            }
        } finally {
            if (!bitmap.isRecycled) bitmap.recycle()
        }

        val meta = ContactSheetAttachmentMeta(
            mode = options.mode,
            layoutKind = layout.layoutKind,
            canvasWidth = layout.canvasWidth,
            canvasHeight = layout.canvasHeight,
            timestamps = selected.map { it.timestampSec },
            cellCount = selected.size,
            droppedDarkCount = selection.droppedDarkCount,
            droppedDuplicateCount = selection.droppedDuplicateCount,
            usedDedupeFallback = selection.usedDedupeFallback,
            usedPeakFallback = options.usedPeakFallback,
            mime = options.preferredMime.wireValue,
            byteSize = bestBytes.size
        )
        return RenderedContactSheet(
            bytes = bestBytes,
            mime = options.preferredMime.wireValue,
            meta = meta,
            quality = bestQuality
        )
    }

    private fun paintSheet(
        layout: ContactSheetLayout,
        selected: List<ContactSheetFrameInput>,
        options: ContactSheetRenderOptions
    ): Bitmap {
        val fitMode = options.fitMode ?: if (options.mode == ContactSheetMode.SLIDES) {
            ContactSheetFitMode.CONTAIN
        } else {
            ContactSheetFitMode.COVER
        }
        val output = Bitmap.createBitmap(
            layout.canvasWidth,
            layout.canvasHeight,
            Bitmap.Config.ARGB_8888
        )
        val canvas = Canvas(output)
        canvas.drawColor(CONTACT_SHEET_BG_COLOR_ARGB.toInt())

        val cellBgPaint = Paint().apply {
            style = Paint.Style.FILL
            color = CONTACT_SHEET_CELL_BG_COLOR_ARGB.toInt()
        }
        val bitmapPaint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)

        for (cell in layout.cells) {
            val frame = selected.getOrNull(cell.index) ?: continue
            val cellRect = Rect(cell.x, cell.y, cell.x + cell.width, cell.y + cell.height)
            canvas.save()
            canvas.clipRect(cellRect)
            canvas.drawRect(cellRect, cellBgPaint)
            drawFittedBitmap(canvas, frame.bitmap, cell.x, cell.y, cell.width, cell.height, fitMode, bitmapPaint)
            canvas.restore()

            val badgeText = formatContactSheetBadge(
                ContactSheetBadgeInput(
                    timestampSec = frame.timestampSec,
                    mode = options.mode,
                    rank = if (options.mode == ContactSheetMode.PEAKS) frame.rank ?: cell.rank else null,
                    danmakuCount = frame.danmakuCount,
                    useHours = options.useHours
                )
            )
            drawBadgeCapsule(
                canvas = canvas,
                text = badgeText,
                cellX = cell.x,
                cellY = cell.y,
                cellWidth = cell.width,
                cellHeight = cell.height,
                isPrimary = cell.role == ContactSheetCellRole.PRIMARY
            )
        }
        return output
    }

    private fun drawFittedBitmap(
        canvas: Canvas,
        bitmap: Bitmap,
        dx: Int,
        dy: Int,
        dw: Int,
        dh: Int,
        fitMode: ContactSheetFitMode,
        paint: Paint
    ) {
        if (bitmap.isRecycled || bitmap.width <= 0 || bitmap.height <= 0) return
        if (fitMode == ContactSheetFitMode.CONTAIN) {
            val dst = computeContainDestRect(bitmap.width, bitmap.height, dx, dy, dw, dh)
            canvas.drawBitmap(
                bitmap,
                Rect(0, 0, bitmap.width, bitmap.height),
                RectF(dst.left, dst.top, dst.right, dst.bottom),
                paint
            )
        } else {
            val src = computeCoverSrcRect(bitmap.width, bitmap.height, dw, dh)
            canvas.drawBitmap(
                bitmap,
                Rect(
                    src.left.roundToInt().coerceIn(0, bitmap.width - 1),
                    src.top.roundToInt().coerceIn(0, bitmap.height - 1),
                    src.right.roundToInt().coerceIn(1, bitmap.width),
                    src.bottom.roundToInt().coerceIn(1, bitmap.height)
                ),
                Rect(dx, dy, dx + dw, dy + dh),
                paint
            )
        }
    }

    private fun drawBadgeCapsule(
        canvas: Canvas,
        text: String,
        cellX: Int,
        cellY: Int,
        cellWidth: Int,
        cellHeight: Int,
        isPrimary: Boolean
    ) {
        if (text.isEmpty()) return
        val fontSize = (cellHeight * 0.085f).roundToInt().coerceIn(11, 18).toFloat()
        val padX = maxOf(6f, (fontSize * 0.55f).roundToInt().toFloat())
        val padY = maxOf(3f, (fontSize * 0.25f).roundToInt().toFloat())
        val margin = maxOf(4f, (minOf(cellWidth, cellHeight) * 0.035f).roundToInt().toFloat())

        val textPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = CONTACT_SHEET_BADGE_TEXT_COLOR_ARGB.toInt()
            textSize = fontSize
            typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
            textAlign = Paint.Align.LEFT
        }
        val measured = textPaint.measureText(text)
        val maxBadgeW = maxOf(24f, cellWidth - margin * 2f)
        val badgeW = minOf(maxBadgeW, ceil(measured + padX * 2f))
        val badgeH = ceil(fontSize + padY * 2f)
        val rect = RectF(
            cellX + margin,
            cellY + margin,
            cellX + margin + badgeW,
            cellY + margin + badgeH
        )
        val radius = badgeH / 2f

        val bgPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.FILL
            color = CONTACT_SHEET_BADGE_BG_COLOR_ARGB.toInt()
        }
        val borderPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeWidth = if (isPrimary) 1.5f else 1f
            color = if (isPrimary) {
                CONTACT_SHEET_BADGE_BORDER_PRIMARY_ARGB.toInt()
            } else {
                CONTACT_SHEET_BADGE_BORDER_DEFAULT_ARGB.toInt()
            }
        }
        canvas.drawRoundRect(rect, radius, radius, bgPaint)
        canvas.drawRoundRect(rect, radius, radius, borderPaint)

        val fm = textPaint.fontMetrics
        val baseline = rect.centerY() - (fm.ascent + fm.descent) / 2f
        canvas.save()
        canvas.clipRect(rect.left + padX * 0.5f, rect.top, rect.right - padX * 0.5f, rect.bottom)
        canvas.drawText(text, rect.left + padX, baseline, textPaint)
        canvas.restore()
    }

    private fun encodeBitmap(
        bitmap: Bitmap,
        preferredMime: ContactSheetOutputMime,
        qualityFraction: Double
    ): ByteArray {
        val quality = (qualityFraction * 100.0).roundToInt().coerceIn(1, 100)
        val format = when (preferredMime) {
            ContactSheetOutputMime.JPEG -> Bitmap.CompressFormat.JPEG
            ContactSheetOutputMime.WEBP -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                Bitmap.CompressFormat.WEBP_LOSSY
            } else {
                @Suppress("DEPRECATION")
                Bitmap.CompressFormat.WEBP
            }
        }
        val out = ByteArrayOutputStream()
        check(bitmap.compress(format, quality, out)) { "拼图图像编码失败（${preferredMime.wireValue}）" }
        val bytes = out.toByteArray()
        check(bytes.isNotEmpty()) { "拼图图像编码结果为空" }
        return bytes
    }
}
