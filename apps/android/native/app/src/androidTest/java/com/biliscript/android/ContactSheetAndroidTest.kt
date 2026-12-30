package com.biliscript.android

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.biliscript.android.ui.chat.ChatPanel
import com.biliscript.android.ui.chat.ChatPanelInput
import com.biliscript.android.ui.chat.ContactSheetActions
import com.biliscript.android.ui.chat.ContactSheetFrameInput
import com.biliscript.android.ui.chat.ContactSheetOutputMime
import com.biliscript.android.ui.chat.ContactSheetRenderOptions
import com.biliscript.android.ui.chat.ContactSheetRenderer
import com.biliscript.android.ui.chat.FRAME_PROBE_HEIGHT
import com.biliscript.android.ui.chat.FRAME_PROBE_WIDTH
import com.biliscript.android.ui.chat.FrameProbe
import com.biliscript.android.ui.chat.ImageWebpCompressor
import com.biliscript.android.ui.chat.VideoFrameExtractor
import com.biliscript.android.model.ReaderPalette
import com.biliscript.android.model.ReaderThemeMode
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.mobile.reader.CONTACT_SHEET_DEFAULT_MAX_BYTES
import com.biliscript.mobile.reader.CONTACT_SHEET_PATCH_SIZE
import com.biliscript.mobile.reader.ContactSheetLayoutKind
import com.biliscript.mobile.reader.ContactSheetMode
import com.biliscript.mobile.reader.hammingDistance
import com.biliscript.mobile.reader.isDarkFrame
import com.biliscript.mobile.reader.FrameLumaStats
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class ContactSheetAndroidTest {
    @get:Rule
    val composeRule = createComposeRule()

    private fun solidBitmap(width: Int, height: Int, color: Int): Bitmap =
        Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888).apply {
            Canvas(this).drawColor(color)
        }

    private fun gradientBarsBitmap(width: Int, height: Int, seed: Int): Bitmap {
        val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        val paint = Paint()
        val stripes = 9
        for (i in 0 until stripes) {
            val v = when ((seed + i) % 4) {
                0 -> 240
                1 -> 170
                2 -> 95
                else -> 35
            }
            paint.color = Color.rgb(v, (v + seed * 37) and 0xFF, (255 - v) and 0xFF)
            val x0 = (i * width) / stripes
            val x1 = ((i + 1) * width) / stripes
            canvas.drawRect(x0.toFloat(), 0f, x1.toFloat(), height.toFloat(), paint)
        }
        paint.color = if (seed % 2 == 0) Color.WHITE else Color.BLACK
        canvas.drawRect(
            (width * ((seed % 3) * 0.25f)),
            height * 0.2f,
            (width * ((seed % 3) * 0.25f + 0.35f)),
            height * 0.75f,
            paint
        )
        return bitmap
    }

    @Test
    fun frameProbeExtractsRgbaOrderAndFingerprints() {
        val red = solidBitmap(160, 90, Color.rgb(255, 0, 0))
        val dark = solidBitmap(160, 90, Color.rgb(4, 4, 4))
        val patternA = gradientBarsBitmap(160, 90, seed = 1)
        val patternACopy = gradientBarsBitmap(320, 180, seed = 1)
        val patternB = gradientBarsBitmap(160, 90, seed = 3)
        try {
            val rgba = FrameProbe.extractRgbaPixels(red)
            assertEquals(FRAME_PROBE_WIDTH * FRAME_PROBE_HEIGHT * 4, rgba.size)
            assertEquals(255, rgba[0].toInt() and 0xFF)
            assertEquals(0, rgba[1].toInt() and 0xFF)
            assertEquals(0, rgba[2].toInt() and 0xFF)
            assertEquals(255, rgba[3].toInt() and 0xFF)

            val darkFp = FrameProbe.computeFrameFingerprint(dark)
            assertTrue(isDarkFrame(FrameLumaStats(darkFp.meanLuma, darkFp.lumaStdDev)))

            val fpA = FrameProbe.computeFrameFingerprint(patternA)
            val fpACopy = FrameProbe.computeFrameFingerprint(patternACopy)
            val fpB = FrameProbe.computeFrameFingerprint(patternB)
            assertTrue(hammingDistance(fpA.dhash, fpACopy.dhash) <= 2)
            assertTrue(hammingDistance(fpA.dhash, fpB.dhash) > 6)
        } finally {
            listOf(red, dark, patternA, patternACopy, patternB).forEach { it.recycle() }
        }
    }

    @Test
    fun danmakuDigestMappingAndTimestampResolutionWorkAcrossModes() {
        val digest = JSONObject()
            .put(
                "hotspots",
                JSONArray().put(
                    JSONObject()
                        .put("startSec", 10.0)
                        .put("endSec", 20.0)
                        .put("count", 15)
                        .put("examples", JSONArray().put(JSONObject().put("timeSec", 15.0).put("content", "前方高能")))
                )
            )
            .put(
                "upItems",
                JSONArray()
                    // 落在 hotspot [10, 20] 内，不应重复计入
                    .put(JSONObject().put("timeSec", 14.0).put("content", "UP注释").put("count", 3))
                    .put(JSONObject().put("timeSec", 60.0).put("content", "这里是公式重点").put("count", 5))
            )
            .put(
                "featuredItems",
                JSONArray()
                    .put(JSONObject().put("timeSec", 120.0).put("content", "记笔记截图").put("count", 7))
            )
        val parsed = FrameProbe.parseDanmakuPeakItems(digest)
        assertEquals(3, parsed.size)
        assertEquals(15, parsed[0].count)

        val storyboard = FrameProbe.resolveContactSheetTimestamps(ContactSheetMode.STORYBOARD, 180.0, maxFrames = 6)
        assertEquals(6, storyboard.timestamps.size)

        val slides = FrameProbe.resolveContactSheetTimestamps(ContactSheetMode.SLIDES, 180.0, maxFrames = 6)
        assertEquals(12, slides.timestamps.size)

        val peaks = FrameProbe.resolveContactSheetTimestamps(
            ContactSheetMode.PEAKS,
            durationSec = 180.0,
            maxFrames = 6,
            danmakuDigest = digest
        )
        assertFalse(peaks.usedPeakFallback)
        assertTrue(peaks.peakItemsByTimestamp.isNotEmpty())
        assertEquals(1, peaks.peakItemsByTimestamp.values.first().rank)
    }

    @Test
    fun rendererAlignsPatchDimensionsFiltersDuplicatesAndEncodesUnderBudget() {
        val dark = solidBitmap(160, 90, Color.rgb(3, 3, 3))
        val slide1 = gradientBarsBitmap(320, 180, seed = 1)
        val slide1Dup = gradientBarsBitmap(320, 180, seed = 1)
        val slide2 = gradientBarsBitmap(320, 180, seed = 2)
        val slide3 = gradientBarsBitmap(320, 180, seed = 3)
        try {
            val slidesResult = ContactSheetRenderer.render(
                frames = listOf(
                    ContactSheetFrameInput(dark, 5.0),
                    ContactSheetFrameInput(slide1, 15.0),
                    ContactSheetFrameInput(slide1Dup, 25.0),
                    ContactSheetFrameInput(slide2, 35.0),
                    ContactSheetFrameInput(slide3, 45.0)
                ),
                options = ContactSheetRenderOptions(mode = ContactSheetMode.SLIDES)
            )
            assertEquals(ContactSheetLayoutKind.GRID, slidesResult.meta.layoutKind)
            assertEquals(0, slidesResult.meta.canvasWidth % CONTACT_SHEET_PATCH_SIZE)
            assertEquals(0, slidesResult.meta.canvasHeight % CONTACT_SHEET_PATCH_SIZE)
            assertEquals(1, slidesResult.meta.droppedDarkCount)
            assertEquals(1, slidesResult.meta.droppedDuplicateCount)
            assertEquals(3, slidesResult.meta.cellCount)
            assertTrue(slidesResult.bytes.size <= CONTACT_SHEET_DEFAULT_MAX_BYTES)
            val attachment = slidesResult.toChatImageAttachment()
            assertTrue(attachment.dataUrl.startsWith("data:image/jpeg;base64,"))
            assertNotNull(ImageWebpCompressor.decodeDataUrlToBitmap(attachment.dataUrl, maxEdgePx = 512))

            val peakBitmaps = List(6) { idx -> gradientBarsBitmap(240, 135, seed = idx + 1) }
            try {
                val peaksResult = ContactSheetRenderer.render(
                    frames = peakBitmaps.mapIndexed { idx, bmp ->
                        ContactSheetFrameInput(
                            bitmap = bmp,
                            timestampSec = (idx + 1) * 20.0,
                            rank = idx + 1,
                            danmakuCount = (6 - idx) * 5
                        )
                    },
                    options = ContactSheetRenderOptions(
                        mode = ContactSheetMode.PEAKS,
                        preferredMime = ContactSheetOutputMime.WEBP
                    )
                )
                assertEquals(ContactSheetLayoutKind.WEIGHTED_2_PLUS_4, peaksResult.meta.layoutKind)
                assertEquals(0, peaksResult.meta.canvasWidth % CONTACT_SHEET_PATCH_SIZE)
                assertEquals(0, peaksResult.meta.canvasHeight % CONTACT_SHEET_PATCH_SIZE)
                assertEquals(6, peaksResult.meta.cellCount)
                assertEquals("image/webp", peaksResult.mime)
            } finally {
                peakBitmaps.forEach { it.recycle() }
            }
        } finally {
            listOf(dark, slide1, slide1Dup, slide2, slide3).forEach { it.recycle() }
        }
    }

    @Test
    fun geometryAndDownscaleHelpersMatchSpec() {
        val contain = ContactSheetRenderer.computeContainDestRect(400, 100, 10, 20, 200, 200)
        assertEquals(200f, contain.width, 0.01f)
        assertEquals(50f, contain.height, 0.01f)
        assertEquals(10f, contain.left, 0.01f)
        assertEquals(95f, contain.top, 0.01f)

        val cover = ContactSheetRenderer.computeCoverSrcRect(400, 200, 100, 100)
        assertEquals(200f, cover.width, 0.01f)
        assertEquals(200f, cover.height, 0.01f)
        assertEquals(100f, cover.left, 0.01f)

        assertEquals(736, ContactSheetRenderer.computeDownscaledWidth(960))
        assertEquals(320, ContactSheetRenderer.computeDownscaledWidth(384))
    }

    @Test
    fun playUrlSelectionPrefersDurlAndRejectsPreviewOrMcdn() {
        val std = VideoFrameExtractor.buildPlayUrlRequest("BV1xx411c7mD", 12345L)
        assertTrue(std.contains("x/player/playurl"))
        assertTrue(std.contains("fnval=1"))
        val pgc = VideoFrameExtractor.buildPlayUrlRequest("pgc~9988", 12345L)
        assertTrue(pgc.contains("pgc/player/web/playurl"))
        val cheese = VideoFrameExtractor.buildPlayUrlRequest("cheese~7766", 12345L, aid = 55L)
        assertTrue(cheese.contains("pugv/player/web/playurl"))

        val previewJson = JSONObject()
            .put("code", 0)
            .put("data", JSONObject().put("is_preview", 1))
        assertThrows(IllegalArgumentException::class.java) {
            VideoFrameExtractor.selectPlayableVideoUrls(previewJson)
        }

        val durlJson = JSONObject()
            .put("code", 0)
            .put(
                "data",
                JSONObject().put(
                    "durl",
                    JSONArray().put(
                        JSONObject()
                            .put("url", "https://xy.mcdn.bilivideo.cn/bad.mp4")
                            .put("backup_url", JSONArray().put("https://upos-sz-mirrorcos.bilivideo.com/good.mp4"))
                    )
                )
            )
        assertEquals(
            listOf("https://upos-sz-mirrorcos.bilivideo.com/good.mp4"),
            VideoFrameExtractor.selectPlayableVideoUrls(durlJson)
        )
    }

    @Test
    fun chatToolsMenuShowsContactSheetModesAndPreservesImagePicker() {
        var pickedMode: ContactSheetMode? = null
        composeRule.setContent {
            BiliScriptTheme(mode = ReaderThemeMode.LIGHT, palette = ReaderPalette.EDITORIAL) {
                ChatPanel(
                    input = ChatPanelInput(
                        messages = emptyList(),
                        isVideoContext = true,
                        contactSheetActions = ContactSheetActions(
                            canMergeDraftImages = true,
                            onGenerateSheet = { pickedMode = it },
                            onMergeDraftImages = {}
                        )
                    )
                )
            }
        }
        composeRule.onNodeWithTag("chat_tools_button").performClick()
        composeRule.onNodeWithTag("chat_attach_image_button").assertIsDisplayed()
        composeRule.onNodeWithTag("chat_contact_sheet_storyboard").assertIsDisplayed()
        composeRule.onNodeWithTag("chat_contact_sheet_slides").assertIsDisplayed()
        composeRule.onNodeWithTag("chat_contact_sheet_peaks").assertIsDisplayed()
        composeRule.onNodeWithTag("chat_contact_sheet_merge").assertIsDisplayed()
        composeRule.onNodeWithTag("chat_contact_sheet_slides").performClick()
        assertEquals(ContactSheetMode.SLIDES, pickedMode)
    }
}
