@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class)

package com.biliscript.reader

import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.toComposeImageBitmap
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontVariation
import androidx.compose.ui.text.platform.Font
import androidx.compose.ui.uikit.LocalUIViewController
import com.biliscript.mobile.settings.ReadingFontController
import com.biliscript.mobile.settings.ReadingFontFile
import com.biliscript.mobile.settings.ReadingFontFiles
import com.biliscript.mobile.settings.ReadingFontManifest
import com.biliscript.mobile.settings.ReadingFontSettings
import com.biliscript.mobile.theme.miSansReadingFamily
import kotlinx.cinterop.addressOf
import kotlinx.cinterop.usePinned
import kotlinx.coroutines.Dispatchers
import kotlinx.serialization.json.Json
import org.jetbrains.skia.Image
import platform.Foundation.*
import platform.QuickLook.QLPreviewController
import platform.QuickLook.QLPreviewControllerDataSourceProtocol
import platform.QuickLook.QLPreviewItemProtocol
import platform.darwin.NSObject
import platform.posix.fclose
import platform.posix.feof
import platform.posix.fgetc
import platform.posix.fopen
import platform.posix.fread
import platform.posix.fwrite
import platform.posix.rename

internal object AppleReadingFont : ReadingFontController(AppleFontFiles, Dispatchers.Default) {
    private val licenseSource = FontLicense()

    @Composable
    fun Settings() {
        val controller = LocalUIViewController.current
        ReadingFontSettings(
            this,
            previewImage = { size -> Image.makeFromEncoded(sampleBytes("sample-$size.webp")).toComposeImageBitmap() },
            onLicense = {
                val host = generateSequence(controller) { it.presentedViewController }.last()
                val sheet = QLPreviewController().apply { dataSource = licenseSource }
                host.presentViewController(sheet, animated = true, completion = null)
            }
        )
    }
}

private class FontLicense : NSObject(), QLPreviewControllerDataSourceProtocol, QLPreviewItemProtocol {
    override fun numberOfPreviewItemsInPreviewController(controller: QLPreviewController) = 1L
    override fun previewController(controller: QLPreviewController, previewItemAtIndex: Long) = this
    override fun previewItemTitle() = "MiSans 许可协议"
    override fun previewItemURL() = NSBundle.mainBundle.URLForResource("MiSans-LICENSE", "pdf", "sample")
}

private object AppleFontFiles : ReadingFontFiles {
    override val source by lazy {
        Json.decodeFromString<ReadingFontManifest>(sampleBytes("reading-font.json").decodeToString())
    }
    private val manager = NSFileManager.defaultManager
    private val directory by lazy {
        val root = checkNotNull(manager.URLForDirectory(
            NSApplicationSupportDirectory, NSUserDomainMask, appropriateForURL = null, create = true, error = null
        ))
        val folder = checkNotNull(root.URLByAppendingPathComponent("ReadingFont", isDirectory = true))
        check(manager.createDirectoryAtURL(folder, withIntermediateDirectories = true, attributes = null, error = null))
        check(folder.setResourceValue(true, forKey = NSURLIsExcludedFromBackupKey, error = null))
        checkNotNull(folder.path)
    }

    private fun path(file: ReadingFontFile) = "$directory/${file.filename}"

    override fun exists(file: ReadingFontFile) = manager.fileExistsAtPath(path(file))

    override fun delete(file: ReadingFontFile) {
        if (exists(file)) check(manager.removeItemAtPath(path(file), error = null))
    }

    override fun move(from: ReadingFontFile, to: ReadingFontFile) {
        check(rename(path(from), path(to)) == 0)
    }

    override fun load(file: ReadingFontFile): FontFamily {
        val bytes = ByteArray(source.bytes.toInt())
        val stream = checkNotNull(fopen(path(file), "rb"))
        try {
            bytes.usePinned {
                check(fread(it.addressOf(0), 1u, bytes.size.toULong(), stream) == bytes.size.toULong())
            }
            check(fgetc(stream) == -1 && feof(stream) != 0)
        } finally {
            fclose(stream)
        }
        source.verify(bytes)
        return family(bytes)
    }

    override suspend fun download(file: ReadingFontFile, progress: (Int) -> Unit): FontFamily {
        val bytes = source.downloadFont(progress)
        val stream = checkNotNull(fopen(path(file), "wb"))
        try {
            bytes.usePinned {
                check(fwrite(it.addressOf(0), 1u, bytes.size.toULong(), stream) == bytes.size.toULong())
            }
        } finally {
            check(fclose(stream) == 0)
        }
        return family(bytes)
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
