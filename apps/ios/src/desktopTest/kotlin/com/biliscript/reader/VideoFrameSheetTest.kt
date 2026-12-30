package com.biliscript.reader

import com.biliscript.mobile.reader.CONTACT_SHEET_DEFAULT_MAX_BYTES
import com.biliscript.mobile.reader.CONTACT_SHEET_DEFAULT_QUALITY_STEPS
import com.biliscript.mobile.reader.CONTACT_SHEET_MIN_DOWNSCALED_WIDTH
import com.biliscript.mobile.reader.CONTACT_SHEET_PATCH_SIZE
import com.biliscript.mobile.reader.ContactSheetCellRole
import com.biliscript.mobile.reader.ContactSheetLayoutKind
import com.biliscript.mobile.reader.ContactSheetMode
import com.biliscript.mobile.reader.DanmakuPeakInputItem
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.add
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class VideoFrameSheetTest {

    private fun solidRgba(width: Int, height: Int, r: Int, g: Int, b: Int): ByteArray {
        val bytes = ByteArray(width * height * 4)
        for (i in 0 until width * height) {
            val offset = i * 4
            bytes[offset] = r.toByte()
            bytes[offset + 1] = g.toByte()
            bytes[offset + 2] = b.toByte()
            bytes[offset + 3] = 255.toByte()
        }
        return bytes
    }

    private fun patternedRgba(width: Int, height: Int, seed: Int): ByteArray {
        val bytes = ByteArray(width * height * 4)
        for (y in 0 until height) {
            for (x in 0 until width) {
                val cell = when (seed) {
                    0 -> (x * 220 / width) + 20
                    1 -> 240 - (x * 220 / width)
                    2 -> if ((x / 4 + y / 4) % 2 == 0) 240 else 20
                    3 -> if (x + y < width) 220 else 40
                    else -> if ((x * 3 + y * seed) % 17 < 8) 235 else 30
                }
                val offset = (y * width + x) * 4
                bytes[offset] = cell.toByte()
                bytes[offset + 1] = ((cell + 10).coerceAtMost(255)).toByte()
                bytes[offset + 2] = ((cell - 10).coerceAtLeast(0)).toByte()
                bytes[offset + 3] = 255.toByte()
            }
        }
        return bytes
    }

    private class FakeSheetRenderer(
        private val probes: Map<Double, ByteArray> = emptyMap(),
        private val byteSizeProvider: (ContactSheetRenderRequest) -> Int = { 128 * 1024 }
    ) : ContactSheetRendererPort {
        val renderRequests = mutableListOf<ContactSheetRenderRequest>()
        val probedTimes = mutableListOf<Double>()

        override suspend fun sampleProbe(
            timestampSec: Double,
            probeWidth: Int,
            probeHeight: Int
        ): DecodedFrameProbe? {
            probedTimes.add(timestampSec)
            val rgba = probes[timestampSec] ?: return null
            return DecodedFrameProbe(timestampSec, probeWidth, probeHeight, rgba)
        }

        override suspend fun renderSheetJpeg(request: ContactSheetRenderRequest): ByteArray? {
            renderRequests.add(request)
            val size = byteSizeProvider(request)
            if (size <= 0) return null
            return ByteArray(size) { 0x1A }
        }
    }

    @Test
    fun storyboardBuildsGridCoverSheetWithAlignedCanvasAndAttachment() = runBlocking {
        val renderer = FakeSheetRenderer()
        val service = VideoFrameSheetService(renderer)

        val result = service.generate(
            VideoFrameSheetInput(
                mode = ContactSheetMode.STORYBOARD,
                durationSec = 120.0,
                maxFrames = 6
            )
        )

        val req = renderer.renderRequests.single()
        assertEquals(ContactSheetLayoutKind.GRID, req.layout.layoutKind)
        assertEquals(0, req.layout.canvasWidth % CONTACT_SHEET_PATCH_SIZE)
        assertEquals(0, req.layout.canvasHeight % CONTACT_SHEET_PATCH_SIZE)
        assertEquals(6, req.frames.size)
        assertTrue(req.frames.all { it.fitMode == ContactSheetFitMode.COVER })
        assertEquals("00:10", req.frames.first().badgeText)
        assertEquals(6, result.meta.cellCount)
        assertEquals("image/jpeg", result.meta.mime)
        assertFalse(result.usedDownscale)

        val attachment = result.toChatImageAttachment(id = "sheet-1")
        assertEquals("sheet-1", attachment.id)
        assertEquals("storyboard-6f.jpg", attachment.name)
        assertEquals("image/jpeg", attachment.mime)
        assertTrue(attachment.dataUrl.startsWith("data:image/jpeg;base64,"))
        assertEquals(result.jpegBytes.size.toLong(), attachment.sizeBytes)
    }

    @Test
    fun slidesDropsDarkAndDuplicateFramesAndUsesContainFit() = runBlocking {
        val times = listOf(10.0, 20.0, 30.0, 40.0, 50.0, 60.0)
        val probeMap = mapOf(
            10.0 to solidRgba(36, 32, 5, 5, 5),          // dark -> drop
            20.0 to patternedRgba(36, 32, 0),            // keep
            30.0 to patternedRgba(36, 32, 0),            // duplicate -> drop
            40.0 to patternedRgba(36, 32, 1),            // keep
            50.0 to patternedRgba(36, 32, 2),            // keep
            60.0 to solidRgba(36, 32, 4, 4, 4)           // dark -> drop
        )
        val renderer = FakeSheetRenderer(probes = probeMap)
        val service = VideoFrameSheetService(renderer)

        val result = service.generate(
            VideoFrameSheetInput(
                mode = ContactSheetMode.SLIDES,
                durationSec = 100.0,
                times = times,
                maxFrames = 6
            )
        )

        assertEquals(times, renderer.probedTimes)
        assertEquals(listOf(20.0, 40.0, 50.0), result.meta.timestamps)
        assertEquals(2, result.meta.droppedDarkCount)
        assertEquals(1, result.meta.droppedDuplicateCount)
        assertFalse(result.meta.usedDedupeFallback)
        assertTrue(renderer.renderRequests.single().frames.all { it.fitMode == ContactSheetFitMode.CONTAIN })
    }

    @Test
    fun slidesFallsBackWhenAllFramesAreDark() = runBlocking {
        val times = listOf(10.0, 20.0, 30.0)
        val renderer = FakeSheetRenderer(
            probes = times.associateWith { solidRgba(36, 32, 6, 6, 6) }
        )
        val service = VideoFrameSheetService(renderer)

        val result = service.generate(
            VideoFrameSheetInput(
                mode = ContactSheetMode.SLIDES,
                durationSec = 60.0,
                times = times,
                maxFrames = 3
            )
        )

        assertTrue(result.meta.usedDedupeFallback)
        assertEquals(1, result.meta.cellCount)
        assertEquals(2, result.meta.droppedDarkCount)
    }

    @Test
    fun peaksUsesWeightedLayoutWithPrimaryTopTwoAndSparseFallback() = runBlocking {
        val renderer = FakeSheetRenderer()
        val service = VideoFrameSheetService(renderer)
        val danmaku = listOf(
            DanmakuPeakInputItem(timeSec = 12.0, content = "前方高能", count = 5),
            DanmakuPeakInputItem(timeSec = 32.0, content = "普通", count = 3),
            DanmakuPeakInputItem(timeSec = 52.0, content = "记笔记", count = 6),
            DanmakuPeakInputItem(timeSec = 72.0, content = "哈哈", count = 4),
            DanmakuPeakInputItem(timeSec = 92.0, content = "总结公式", count = 5),
            DanmakuPeakInputItem(timeSec = 112.0, content = "不错", count = 2)
        )

        val weighted = service.generate(
            VideoFrameSheetInput(
                mode = ContactSheetMode.PEAKS,
                durationSec = 150.0,
                maxFrames = 6,
                danmakuItems = danmaku
            )
        )

        val req = renderer.renderRequests.last()
        assertEquals(ContactSheetLayoutKind.WEIGHTED_2_PLUS_4, weighted.meta.layoutKind)
        assertFalse(weighted.meta.usedPeakFallback)
        assertEquals(ContactSheetCellRole.PRIMARY, req.layout.cells[0].role)
        assertEquals(ContactSheetCellRole.PRIMARY, req.layout.cells[1].role)
        assertEquals(ContactSheetCellRole.SECONDARY, req.layout.cells[2].role)
        assertTrue(req.frames[0].badgeText.startsWith("#1 "))
        assertTrue(req.frames[0].badgeText.contains(" · "))

        val sparse = service.generate(
            VideoFrameSheetInput(
                mode = ContactSheetMode.PEAKS,
                durationSec = 150.0,
                maxFrames = 6,
                danmakuItems = listOf(DanmakuPeakInputItem(timeSec = 10.0, content = "稀疏", count = 2))
            )
        )
        assertTrue(sparse.meta.usedPeakFallback)
        assertEquals(6, sparse.meta.cellCount)
    }

    @Test
    fun encodeWithinBudgetDegradesQualityThenDownscalesAlignedTo32px() = runBlocking {
        val renderer = FakeSheetRenderer { req ->
            when {
                req.layout.canvasWidth >= 960 -> CONTACT_SHEET_DEFAULT_MAX_BYTES + 1024
                req.quality > 0.64 -> CONTACT_SHEET_DEFAULT_MAX_BYTES + 512
                else -> 420 * 1024
            }
        }
        val service = VideoFrameSheetService(renderer)

        val result = service.generate(
            VideoFrameSheetInput(
                mode = ContactSheetMode.STORYBOARD,
                durationSec = 60.0,
                maxFrames = 4
            )
        )

        assertTrue(result.usedDownscale)
        assertTrue(result.meta.canvasWidth < 960)
        assertEquals(0, result.meta.canvasWidth % CONTACT_SHEET_PATCH_SIZE)
        assertEquals(0.64, result.quality, 0.0001)
        assertEquals(420 * 1024, result.meta.byteSize)
        assertEquals(
            CONTACT_SHEET_DEFAULT_QUALITY_STEPS.size + 3,
            renderer.renderRequests.size
        )
    }

    @Test
    fun encodeWithinBudgetFailsClearlyWhenMinimumWidthStillExceedsLimit() = runBlocking {
        val renderer = FakeSheetRenderer { CONTACT_SHEET_DEFAULT_MAX_BYTES + 1 }
        val service = VideoFrameSheetService(renderer)
        try {
            service.generate(
                VideoFrameSheetInput(
                    mode = ContactSheetMode.STORYBOARD,
                    durationSec = 60.0,
                    maxFrames = 4
                )
            )
            fail("expected AttachmentRejected")
        } catch (e: AttachmentRejected) {
            assertTrue(e.message.orEmpty().contains("600 KB"))
            val last = renderer.renderRequests.last()
            assertEquals(CONTACT_SHEET_MIN_DOWNSCALED_WIDTH, last.layout.canvasWidth)
            assertEquals(CONTACT_SHEET_DEFAULT_QUALITY_STEPS.last(), last.quality, 0.0001)
        }
    }

    @Test
    fun extractDanmakuPeakItemsParsesHotspotsUpAndFeaturedItems() {
        val digest = buildJsonObject {
            put("hotspots", buildJsonArray {
                addJsonObject {
                    put("startSec", 10)
                    put("endSec", 20)
                    put("count", 12)
                    put("examples", buildJsonArray {
                        addJsonObject { put("timeSec", 14); put("content", "高能预警") }
                    })
                }
            })
            put("upItems", buildJsonArray {
                addJsonObject { put("timeSec", 35); put("content", "重点板书"); put("count", 2) }
            })
            put("featuredItems", buildJsonArray {
                addJsonObject { put("timeSec", 55); put("content", "课代表总结"); put("count", 4) }
                addJsonObject { put("timeSec", -1); put("content", "invalid") }
            })
        }

        val items = extractDanmakuPeakItems(digest)
        assertEquals(3, items.size)
        assertEquals(15.0, items[0].timeSec, 0.0001)
        assertEquals("高能预警", items[0].content)
        assertEquals(12, items[0].count)
        assertEquals(35.0, items[1].timeSec, 0.0001)
        assertEquals(55.0, items[2].timeSec, 0.0001)
    }

    @Test
    fun parsePlayUrlCandidatesFiltersMcdnInsecureAndPreviewResponses() {
        val valid = buildJsonObject {
            put("code", 0)
            put("data", buildJsonObject {
                put("durl", buildJsonArray {
                    addJsonObject {
                        put("url", "https://xy1.mcdn.bilivideo.cn/bad.mp4")
                        put("backup_url", buildJsonArray {
                            add("http://upos-sz-mirrorcos.bilivideo.com/insecure.mp4")
                            add("https://upos-sz-mirrorcos.bilivideo.com/ok1.mp4")
                            add("https://upos-sz-mirrorhw.bilivideo.cn/ok2.mp4")
                            add("https://upos-sz-mirrorcos.bilivideo.com/ok1.mp4")
                        })
                    }
                })
            })
        }
        assertEquals(
            listOf(
                "https://upos-sz-mirrorcos.bilivideo.com/ok1.mp4",
                "https://upos-sz-mirrorhw.bilivideo.cn/ok2.mp4"
            ),
            parsePlayUrlCandidates(valid)
        )

        val preview = buildJsonObject {
            put("code", 0)
            put("data", buildJsonObject {
                put("is_preview", 1)
                put("durl", buildJsonArray {
                    addJsonObject { put("url", "https://upos-sz-mirrorcos.bilivideo.com/preview.mp4") }
                })
            })
        }
        assertTrue(parsePlayUrlCandidates(preview).isEmpty())
    }
}
