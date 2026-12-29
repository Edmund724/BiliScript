@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class, androidx.compose.ui.ExperimentalComposeUiApi::class)

package com.biliscript.harmony

import androidx.compose.runtime.*
import androidx.compose.ui.graphics.toComposeImageBitmap
import androidx.compose.ui.res.internal.OhosAssetReader
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontVariation
import androidx.compose.ui.text.platform.Font
import com.biliscript.mobile.reader.sha256Hex
import com.biliscript.mobile.sample.SampleTheme
import com.biliscript.mobile.settings.*
import com.biliscript.mobile.theme.*
import kotlinx.cinterop.*
import kotlinx.coroutines.*
import kotlinx.serialization.json.*
import org.jetbrains.skia.Image
import platform.posix.*
import platform.zlib.*

internal data class HarmonyAppearance(
    val mode: ReaderThemeMode = ReaderThemeMode.SYSTEM,
    val palette: ReaderPalette = ReaderPalette.FLYME,
    val scale: Int = ReaderFontScale.DEFAULT
) {
    fun settings() = MobileSettings(readerTheme = mode, readerPalette = palette, readerFontSizeScale = scale)

    fun json() = buildJsonObject {
        put("readerTheme", mode.wireValue)
        put("readerPalette", palette.wireValue)
        put("readerFontSizeScale", scale)
    }

    companion object {
        fun read(raw: JsonObject) = HarmonyAppearance(
            ReaderThemeMode.fromWire(raw["readerTheme"]?.jsonPrimitive?.contentOrNull),
            ReaderPalette.fromWire(raw["readerPalette"]?.jsonPrimitive?.contentOrNull),
            raw["readerFontSizeScale"]?.jsonPrimitive?.intOrNull?.takeIf { it in ReaderFontScale.range }
                ?: ReaderFontScale.DEFAULT
        )
    }
}

private val LocalFontController = staticCompositionLocalOf<ReadingFontController?> { null }

@Composable
internal fun HarmonyReaderTheme(store: HarmonyModelStore?, content: @Composable () -> Unit) {
    val appearance = store?.appearance ?: HarmonyAppearance()
    val paths by HarmonyHostBridge.paths.collectAsState()
    val fonts = remember(paths) {
        paths?.let { ReadingFontController(HarmonyFontFiles(it.databaseDir), Dispatchers.Default) }
    }
    CompositionLocalProvider(
        LocalFontController provides fonts,
        LocalReadingFont provides { fonts?.activeFamily }
    ) {
        SampleTheme(appearance.mode, appearance.palette, appearance.scale, content)
    }
}

@Composable
internal fun HarmonyAppearancePanel(store: HarmonyModelStore) {
    val prefs = store.appearance
    val font = LocalFontController.current
    val scope = rememberCoroutineScope()
    AppearancePreferences(
        settings = prefs.settings(),
        onModeChange = { store.setAppearance(prefs.copy(mode = it)) },
        onPaletteChange = { store.setAppearance(prefs.copy(palette = it)) },
        onScaleChange = { store.setAppearance(prefs.copy(scale = it)) },
        readingFont = {
            if (font != null) ReadingFontSettings(
                font,
                previewImage = { size ->
                    Image.makeFromEncoded(OhosAssetReader.read("sample-$size.webp")).toComposeImageBitmap()
                },
                onLicense = { scope.launch { HarmonyHostBridge.openUrl(font.source.licenseUrl) } }
            )
        }
    )
}

internal fun harmonyFontSource(): ReadingFontManifest =
    Json.decodeFromString(OhosAssetReader.read("reading-font.json").decodeToString())

internal class HarmonyFontFiles(private val directory: String) : ReadingFontFiles {
    override val source by lazy { harmonyFontSource() }
    private fun path(file: ReadingFontFile) = "$directory/${file.filename}"

    override fun exists(file: ReadingFontFile) = access(path(file), F_OK) == 0

    override fun delete(file: ReadingFontFile) {
        if (exists(file)) check(unlink(path(file)) == 0)
    }

    override fun move(from: ReadingFontFile, to: ReadingFontFile) {
        check(rename(path(from), path(to)) == 0)
    }

    override fun load(file: ReadingFontFile): FontFamily {
        val stream = checkNotNull(fopen(path(file), "rb"))
        val bytes = try {
            ByteArray(source.bytes.toInt()).also { data ->
                data.usePinned {
                    check(fread(it.addressOf(0), 1u, data.size.toULong(), stream) == data.size.toULong())
                    check(fgetc(stream) == -1 && feof(stream) != 0)
                }
            }
        } finally {
            fclose(stream)
        }
        source.checkFont(bytes)
        return family(bytes)
    }

    override suspend fun download(file: ReadingFontFile, progress: (Int) -> Unit): FontFamily {
        val font = source.downloadSegment(progress)
        val stream = checkNotNull(fopen(path(file), "wb"))
        try {
            font.usePinned {
                check(fwrite(it.addressOf(0), 1u, font.size.toULong(), stream) == font.size.toULong())
            }
        } finally {
            check(fclose(stream) == 0)
        }
        return family(font)
    }

    private fun family(bytes: ByteArray) = miSansReadingFamily { weight, axis ->
        Font(
            identity = "MiSans-${source.sha256}-$axis",
            data = bytes,
            weight = weight,
            variationSettings = FontVariation.Settings(FontVariation.weight(axis))
        )
    }
}

private suspend fun ReadingFontManifest.downloadSegment(progress: (Int) -> Unit) = coroutineScope {
    require(url.startsWith("https://hyperos.mi.com/"))
    val call = RcpCall()
    call.start(this, url, "GET", mapOf("Range" to "bytes=$range", "Accept-Encoding" to "identity"), null, 180000u)
    try {
        val header = call.head.await()
        check(accepts(header.status, header.contentRange, header.contentLength ?: -1))
        val compressed = ByteArray(compressedBytes.toInt())
        var offset = 0
        while (true) {
            val chunk = call.read() ?: break
            check(chunk.size <= compressed.size - offset)
            chunk.copyInto(compressed, offset)
            offset += chunk.size
            progress((offset * 100L / compressed.size).toInt())
        }
        check(offset == compressed.size)
        ensureActive()
        decodeSegment(compressed)
    } finally {
        call.cancel()
    }
}

// 清单指向 ZIP 内的原始 DEFLATE 区间。输入或输出未完整消费都拒绝启用。
internal fun ReadingFontManifest.decodeSegment(compressed: ByteArray): ByteArray = memScoped {
    check(compressed.size.toLong() == compressedBytes)
    val output = ByteArray(bytes.toInt())
    val stream = alloc<z_stream>()
    memset(stream.ptr, 0, sizeOf<z_stream>().toULong())
    check(inflateInit2(stream.ptr, -15) == Z_OK)
    try {
        compressed.usePinned { input ->
            output.usePinned { buffer ->
                stream.next_in = input.addressOf(0).reinterpret()
                stream.avail_in = compressed.size.toUInt()
                stream.next_out = buffer.addressOf(0).reinterpret()
                stream.avail_out = output.size.toUInt()
                check(inflate(stream.ptr, Z_FINISH) == Z_STREAM_END)
                check(stream.avail_in == 0u && stream.avail_out == 0u)
            }
        }
    } finally {
        inflateEnd(stream.ptr)
    }
    checkFont(output)
    output
}

private fun ReadingFontManifest.checkFont(data: ByteArray) {
    check(data.size.toLong() == bytes && data.sha256Hex() == sha256)
}
