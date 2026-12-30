package com.biliscript.reader

import com.biliscript.mobile.reader.*
import java.io.File
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import kotlin.math.abs

class VisionAlgorithmsTest {
    private val json = Json { ignoreUnknownKeys = true }

    private fun readFixture(relativePath: String): JsonObject =
        json.parseToJsonElement(File(relativePath).readText()).jsonObject

    private fun buildRgbaFixture(width: Int, height: Int, pattern: String): ByteArray {
        val rgba = ByteArray(width * height * 4)
        for (y in 0 until height) {
            for (x in 0 until width) {
                val idx = (y * width + x) * 4
                if (pattern == "rgb_columns") {
                    val mod = x % 3
                    rgba[idx] = (if (mod == 0) 255 else 0).toByte()
                    rgba[idx + 1] = (if (mod == 1) 255 else 0).toByte()
                    rgba[idx + 2] = (if (mod == 2) 255 else 0).toByte()
                    rgba[idx + 3] = 255.toByte()
                } else {
                    val raw = (x * 200).toDouble() / maxOf(1, width - 1) +
                        (y * 40).toDouble() / maxOf(1, height - 1)
                    val value = minOf(255, jsMathRound(raw).toInt())
                    rgba[idx] = value.toByte()
                    rgba[idx + 1] = value.toByte()
                    rgba[idx + 2] = value.toByte()
                    rgba[idx + 3] = 255.toByte()
                }
            }
        }
        return rgba
    }

    @Test
    fun frameDedupeMatchesOfflineFixture() {
        val fixture = readFixture("../../tests/fixtures/vision/frame-dedupe-cases.json")
        val constants = fixture.getValue("constants").jsonObject
        assertEquals(constants.getValue("dhashWidth").jsonPrimitive.int, DHASH_WIDTH)
        assertEquals(constants.getValue("dhashHeight").jsonPrimitive.int, DHASH_HEIGHT)
        assertEquals(constants.getValue("dhashGrayLength").jsonPrimitive.int, DHASH_GRAY_LENGTH)
        assertEquals(constants.getValue("defaultMaxHammingDistance").jsonPrimitive.int, DEFAULT_DHASH_MAX_DISTANCE)
        assertEquals(
            constants.getValue("defaultDarkLumaThreshold").jsonPrimitive.double,
            DEFAULT_DARK_FRAME_LUMA_THRESHOLD,
            0.0
        )
        assertEquals(
            constants.getValue("defaultDarkStdDevThreshold").jsonPrimitive.double,
            DEFAULT_DARK_FRAME_STDDEV_THRESHOLD,
            0.0
        )

        val grayCases = fixture.getValue("grayCases").jsonArray
        for (element in grayCases) {
            val tc = element.jsonObject
            val name = tc.getValue("name").jsonPrimitive.content
            val gray = tc.getValue("gray").jsonArray.map { it.jsonPrimitive.int.toByte() }.toByteArray()
            val expected = tc.getValue("expected").jsonObject
            val fp = computeFrameFingerprintFromGray(gray)
            assertEquals(name, expected.getValue("dhash").jsonPrimitive.content, fp.dhash)
            assertEquals(name, expected.getValue("meanLuma").jsonPrimitive.double, fp.meanLuma, 0.0)
            assertEquals(name, expected.getValue("lumaStdDev").jsonPrimitive.double, fp.lumaStdDev, 0.0)
            assertEquals(
                name,
                expected.getValue("isDark").jsonPrimitive.boolean,
                isDarkFrame(FrameLumaStats(fp.meanLuma, fp.lumaStdDev))
            )
        }

        val rgbaCases = fixture.getValue("rgbaCases").jsonArray
        for (element in rgbaCases) {
            val tc = element.jsonObject
            val name = tc.getValue("name").jsonPrimitive.content
            val width = tc.getValue("width").jsonPrimitive.int
            val height = tc.getValue("height").jsonPrimitive.int
            val pattern = tc.getValue("pattern").jsonPrimitive.content
            val expected = tc.getValue("expected").jsonObject
            val rgba = buildRgbaFixture(width, height, pattern)
            val gray = downsampleRgbaToGray(rgba, width, height)
            expected["row0Gray"]?.jsonArray?.let { row0 ->
                val expectedRow0 = row0.map { it.jsonPrimitive.int }
                val actualRow0 = gray.take(DHASH_WIDTH).map { it.toInt() and 0xFF }
                assertEquals(name, expectedRow0, actualRow0)
            }
            val fp = computeFrameFingerprintFromRgba(rgba, width, height)
            assertEquals(name, expected.getValue("dhash").jsonPrimitive.content, computeDHashFromRgba(rgba, width, height))
            assertEquals(name, expected.getValue("dhash").jsonPrimitive.content, fp.dhash)
            assertEquals(name, expected.getValue("meanLuma").jsonPrimitive.double, fp.meanLuma, 0.0)
            assertEquals(name, expected.getValue("lumaStdDev").jsonPrimitive.double, fp.lumaStdDev, 0.0)
            assertEquals(
                name,
                expected.getValue("isDark").jsonPrimitive.boolean,
                isDarkFrame(FrameLumaStats(fp.meanLuma, fp.lumaStdDev))
            )
        }

        val hammingCases = fixture.getValue("hammingCases").jsonArray
        for (element in hammingCases) {
            val tc = element.jsonObject
            val a = tc.getValue("a").jsonPrimitive.content
            val b = tc.getValue("b").jsonPrimitive.content
            val distance = tc.getValue("distance").jsonPrimitive.int
            assertEquals("$a vs $b", distance, hammingDistance(a, b))
            assertEquals("$b vs $a", distance, hammingDistance(b, a))
        }
        assertEquals(0uL, dhashHexToULong("0000000000000000"))
        assertEquals(ULong.MAX_VALUE, dhashHexToULong("ffffffffffffffff"))
        assertEquals(0x8000000000000001uL, dhashHexToULong("8000000000000001"))

        val dedupeCases = fixture.getValue("dedupeCases").jsonArray
        for (element in dedupeCases) {
            val tc = element.jsonObject
            val name = tc.getValue("name").jsonPrimitive.content
            val candidates = json.decodeFromJsonElement<List<SimpleFrameDedupeCandidate>>(tc.getValue("candidates"))
            val options = tc["options"]?.let { json.decodeFromJsonElement<FrameDedupeOptions>(it) } ?: FrameDedupeOptions()
            val expected = tc.getValue("expected").jsonObject
            val result = filterDistinctFrames(candidates, options)

            assertEquals(
                name,
                expected.getValue("keptTimestamps").jsonArray.map { it.jsonPrimitive.double },
                result.kept.map { it.timestampSec }
            )
            val expectedDropped = expected.getValue("droppedReasons").jsonArray.map { it.jsonObject }
            assertEquals(name, expectedDropped.size, result.dropped.size)
            for (i in expectedDropped.indices) {
                val exp = expectedDropped[i]
                val act = result.dropped[i]
                assertEquals("$name[$i].timestampSec", exp.getValue("timestampSec").jsonPrimitive.double, act.item.timestampSec, 0.0)
                assertEquals("$name[$i].reason", exp.getValue("reason").jsonPrimitive.content, act.reason.wireValue)
                assertEquals("$name[$i].distance", exp["distance"]?.jsonPrimitive?.int, act.distance)
                assertEquals(
                    "$name[$i].matchedTimestampSec",
                    exp["matchedTimestampSec"]?.jsonPrimitive?.double,
                    act.matchedTimestampSec
                )
            }
            assertEquals(name, expected.getValue("usedFallback").jsonPrimitive.boolean, result.usedFallback)
            assertEquals(name, expected.getValue("darkDroppedCount").jsonPrimitive.int, result.darkDroppedCount)
            assertEquals(name, expected.getValue("duplicateDroppedCount").jsonPrimitive.int, result.duplicateDroppedCount)
        }
    }

    @Test
    fun frameDedupeRejectsMalformedInputs() {
        assertThrows(IllegalArgumentException::class.java) {
            downsampleRgbaToGray(ByteArray(10), 4, 4)
        }
        assertThrows(IllegalArgumentException::class.java) {
            downsampleRgbaToGray(ByteArray(16), 0, 1)
        }
        assertThrows(IllegalArgumentException::class.java) {
            computeDHashFromGray(ByteArray(10))
        }
        assertThrows(IllegalArgumentException::class.java) {
            hammingDistance("not-a-hash", "0000000000000000")
        }
    }

    @Test
    fun contactSheetMatchesOfflineFixture() {
        val fixture = readFixture("../../tests/fixtures/vision/contact-sheet-cases.json")
        val constants = fixture.getValue("constants").jsonObject
        assertEquals(constants.getValue("patchSize").jsonPrimitive.int, CONTACT_SHEET_PATCH_SIZE)
        assertEquals(constants.getValue("defaultWidth").jsonPrimitive.int, CONTACT_SHEET_DEFAULT_WIDTH)
        assertEquals(constants.getValue("defaultGapPx").jsonPrimitive.int, CONTACT_SHEET_DEFAULT_GAP_PX)
        assertTrue(abs(constants.getValue("defaultAspectRatio").jsonPrimitive.double - CONTACT_SHEET_DEFAULT_ASPECT_RATIO) < 1e-6)
        assertEquals(constants.getValue("defaultPeakCount").jsonPrimitive.int, CONTACT_SHEET_DEFAULT_PEAK_COUNT)
        assertEquals(constants.getValue("sparseMinTotalDanmaku").jsonPrimitive.int, CONTACT_SHEET_SPARSE_MIN_TOTAL_DANMAKU)
        assertEquals(constants.getValue("sparseMinSignalBuckets").jsonPrimitive.int, CONTACT_SHEET_SPARSE_MIN_SIGNAL_BUCKETS)
        assertEquals(constants.getValue("maxSignalBonus").jsonPrimitive.double, CONTACT_SHEET_MAX_SIGNAL_BONUS, 0.0)
        val expectedTerms = json.decodeFromJsonElement<List<DanmakuSignalTerm>>(constants.getValue("signalTerms"))
        assertEquals(expectedTerms, DANMAKU_SIGNAL_TERMS)

        for (element in fixture.getValue("alignToPatchCases").jsonArray) {
            val tc = element.jsonObject
            val input = tc.getValue("input").jsonPrimitive.int
            val patchSize = tc.getValue("patchSize").jsonPrimitive.int
            val expected = tc.getValue("expected").jsonPrimitive.int
            assertEquals("alignToPatch($input, $patchSize)", expected, alignToPatch(input, patchSize))
        }

        for (element in fixture.getValue("layoutCases").jsonArray) {
            val tc = element.jsonObject
            val name = tc.getValue("name").jsonPrimitive.content
            val options = json.decodeFromJsonElement<ContactSheetPlanOptions>(tc.getValue("input"))
            val expected = json.decodeFromJsonElement<ContactSheetLayout>(tc.getValue("expected"))
            assertEquals(name, expected, planContactSheetLayout(options))
        }

        for (element in fixture.getValue("badgeCases").jsonArray) {
            val tc = element.jsonObject
            val name = tc.getValue("name").jsonPrimitive.content
            val input = json.decodeFromJsonElement<ContactSheetBadgeInput>(tc.getValue("input"))
            val expected = tc.getValue("expected").jsonPrimitive.content
            assertEquals(name, expected, formatContactSheetBadge(input))
        }

        for (element in fixture.getValue("storyboardTimestampCases").jsonArray) {
            val tc = element.jsonObject
            val name = tc.getValue("name").jsonPrimitive.content
            val durationSec = tc.getValue("durationSec").jsonPrimitive.double
            val count = tc.getValue("count").jsonPrimitive.int
            val expected = tc.getValue("expected").jsonArray.map { it.jsonPrimitive.double }
            assertEquals(name, expected, selectStoryboardTimestamps(durationSec, count))
        }

        for (element in fixture.getValue("signalWeightCases").jsonArray) {
            val tc = element.jsonObject
            val content = tc.getValue("content").jsonPrimitive.content
            val expected = tc.getValue("expected").jsonPrimitive.double
            assertEquals(content, expected, computeDanmakuSignalWeight(content), 0.0)
        }

        for (element in fixture.getValue("peakSelectionCases").jsonArray) {
            val tc = element.jsonObject
            val name = tc.getValue("name").jsonPrimitive.content
            val options = json.decodeFromJsonElement<SelectPeakTimestampsOptions>(tc.getValue("input"))
            val expected = json.decodeFromJsonElement<PeakTimestampSelection>(tc.getValue("expected"))
            assertEquals(name, expected, selectPeakTimestamps(options))
        }
    }

    @Test
    fun jsMathRoundMatchesEcmaScriptSemantics() {
        assertEquals(3.0, jsMathRound(2.5), 0.0)
        assertEquals(4.0, jsMathRound(3.5), 0.0)
        assertEquals(-2.0, jsMathRound(-2.5), 0.0)
        assertEquals(0.0, jsMathRound(0.49999999999999994), 0.0)
    }

    @Test
    fun contactSheetSerializationRoundTripsContracts() {
        val request = ContactSheetRequest(
            mode = ContactSheetMode.PEAKS,
            times = listOf(12.5, 42.5),
            spanSeconds = 60.0,
            maxFrames = 6,
            detail = "low"
        )
        assertEquals(request, json.decodeFromString<ContactSheetRequest>(json.encodeToString(request)))

        val meta = ContactSheetAttachmentMeta(
            mode = ContactSheetMode.PEAKS,
            layoutKind = ContactSheetLayoutKind.WEIGHTED_2_PLUS_4,
            canvasWidth = 960,
            canvasHeight = 416,
            timestamps = listOf(12.5, 42.5, 82.5),
            cellCount = 3,
            droppedDarkCount = 1,
            droppedDuplicateCount = 2,
            usedDedupeFallback = false,
            usedPeakFallback = false,
            mime = "image/jpeg",
            byteSize = 123456
        )
        val encoded = json.encodeToString(meta)
        assertTrue(encoded.contains(""""layoutKind":"weighted(2+4)""""))
        assertEquals(meta, json.decodeFromString<ContactSheetAttachmentMeta>(encoded))
    }
}
