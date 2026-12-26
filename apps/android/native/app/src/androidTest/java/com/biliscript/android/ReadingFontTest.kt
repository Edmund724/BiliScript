package com.biliscript.android

import android.graphics.fonts.SystemFonts
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isSelectable
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeRight
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.withStyle
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.biliscript.android.model.ReaderPalette
import com.biliscript.android.model.ReaderThemeMode
import com.biliscript.android.ui.settings.ReadingFontSettings
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliType
import com.biliscript.android.ui.theme.withReadingFont
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicInteger
import java.util.zip.Deflater
import java.util.zip.DeflaterOutputStream
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class ReadingFontTest {
    @get:Rule val compose = createComposeRule()
    @get:Rule val directory = TemporaryFolder(InstrumentationRegistry.getInstrumentation().targetContext.cacheDir)

    @Test
    fun previewRejectsFullArchiveThenInstallsRestoresAndDeletesLocally() {
        val font = SystemFonts.getAvailableFonts().mapNotNull { it.file }
            .filter { it.extension == "ttf" && it.canRead() }.minBy { it.length() }.readBytes()
        val fixture = FontArchive(font)
        val source = fixture.source()
        val store = ReadingFontStore(directory.root, { source }) { fixture.client }
        compose.setContent {
            BiliScriptTheme(ReaderThemeMode.LIGHT, ReaderPalette.FLYME) {
                ReadingFontSettings(store)
            }
        }
        compose.waitUntil(5_000) { !store.busy }
        compose.onNodeWithText("系统默认").assertIsSelected()
        compose.onNodeWithTag("settings_reading_font").performTouchInput { swipeRight() }
        compose.onNodeWithTag("reading_font_preview_15").assertExists()
        compose.onNodeWithText("20 px").performClick()
        compose.onNodeWithTag("reading_font_preview_20").assertExists()
        compose.onNodeWithText("MiSans 许可协议").assertExists()
        assertEquals(0, fixture.calls.get())

        fixture.status.set(200)
        compose.onNodeWithText("下载并使用").performClick()
        compose.waitUntil(5_000) { store.error != null }
        compose.onNodeWithText("系统默认").assertIsSelected()
        assertTrue(directory.root.listFiles()!!.isEmpty())

        fixture.status.set(206)
        compose.onNodeWithText("重试下载").performClick()
        compose.waitUntil(5_000) { !store.busy }
        compose.onNode(hasText("MiSans") and isSelectable()).assertIsSelected()
        assertNotNull(store.activeFamily)
        assertTrue(font.contentEquals(directory.root.listFiles()!!.single().readBytes()))

        val offline = ReadingFontStore(directory.root, { source }) { error("离线恢复不得联网") }
        compose.waitUntil(5_000) { !offline.busy }
        assertNotNull(offline.activeFamily)
        compose.onNodeWithText("系统默认").performClick()
        compose.waitUntil(5_000) { !store.busy }
        assertNull(store.activeFamily)
        assertTrue(store.installed)
        compose.onNodeWithText("MiSans").performClick()
        compose.waitUntil(5_000) { !store.busy }
        assertNotNull(store.activeFamily)
        compose.onNodeWithText("删除字体").performClick()
        compose.onNodeWithText("删除").performClick()
        compose.waitUntil(5_000) { !store.busy }
        compose.onNodeWithText("系统默认").assertIsSelected()
        assertTrue(directory.root.listFiles()!!.isEmpty())
        assertEquals(2, fixture.calls.get())
    }

    @Test
    fun rejectsMismatchedRangeOversizedOutputAndBadHash() {
        val fixture = FontArchive(ByteArray(8192) { 7 })
        val target = directory.newFile()
        val source = fixture.source()
        assertThrows(IOException::class.java) {
            fixture.source(offset = 8).download(fixture.client, target) {}
        }
        assertEquals(0L, target.length())
        assertThrows(IOException::class.java) {
            fixture.source(compressedSize = 1).download(fixture.client, target) {}
        }
        assertThrows(IOException::class.java) {
            fixture.source(bytes = 12).download(fixture.client, target) {}
        }
        assertTrue(target.length() <= 12)
        assertThrows(IOException::class.java) {
            fixture.source(hash = "00").download(fixture.client, target) {}
        }
        source.download(fixture.client, target) {}
        assertEquals(8192L, target.length())
    }

    @Test
    fun mixedScriptKeepsCodeDigitsAndAnnotations() {
        val content = buildAnnotatedString {
            append("4K ")
            withStyle(SpanStyle(fontWeight = BiliType.strong)) { append("字幕，") }
            withStyle(SpanStyle(fontFamily = BiliType.code)) { append("代码") }
            append("𠀀。12:34 ４Ｋｚ")
            addStringAnnotation("highlight", "label", 3, 6)
        }
        val result = content.withReadingFont(BiliType.serif)
        assertEquals(content.text, result.text)
        assertEquals(content.getStringAnnotations(0, content.length), result.getStringAnnotations(0, result.length))
        assertEquals(
            listOf(3 to 6, 8 to 11),
            result.spanStyles.filter { it.item.fontFamily == BiliType.serif }.map { it.start to it.end }
        )
        assertTrue(result.spanStyles.containsAll(content.spanStyles))
    }
}

private class FontArchive(private val data: ByteArray) {
    private val packed = ByteArrayOutputStream().also { output ->
        val deflater = Deflater(Deflater.DEFAULT_COMPRESSION, true)
        try {
            DeflaterOutputStream(output, deflater).use { it.write(data) }
        } finally {
            deflater.end()
        }
    }.toByteArray()

    val status = AtomicInteger(206)
    val calls = AtomicInteger()
    val client = OkHttpClient.Builder().addInterceptor { chain ->
        calls.incrementAndGet()
        Response.Builder()
            .request(chain.request())
            .protocol(Protocol.HTTP_1_1)
            .code(status.get())
            .message("Font archive")
            .header("Content-Range", "bytes 7-${6 + packed.size}/${100 + packed.size}")
            .body(packed.toResponseBody())
            .build()
    }.build()

    fun source(
        offset: Int = 7,
        compressedSize: Int = packed.size,
        bytes: Int = data.size,
        hash: String = MessageDigest.getInstance("SHA-256").digest(data).toHexString()
    ) = ReadingFontPackage(
        JSONObject()
            .put("sample", "阅读示例")
            .put("licenseUrl", "https://example.invalid/license.pdf")
            .put("url", "https://example.invalid/font.zip")
            .put("archiveBytes", 100 + packed.size)
            .put("offset", offset)
            .put("compressedBytes", compressedSize)
            .put("bytes", bytes)
            .put("sha256", hash)
    )
}
