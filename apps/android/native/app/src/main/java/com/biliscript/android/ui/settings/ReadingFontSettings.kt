package com.biliscript.android.ui.settings

import android.content.Context
import android.content.Intent
import android.graphics.BitmapFactory
import android.widget.Toast
import androidx.compose.runtime.Composable
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.core.content.FileProvider
import androidx.core.net.toUri
import com.biliscript.android.ReadingFontStore
import com.biliscript.android.export.ArtifactExporter
import com.biliscript.android.ui.theme.readingFontStore
import com.biliscript.mobile.settings.ReadingFontSettings
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@Composable
internal fun ReadingFontSettings(store: ReadingFontStore = readingFontStore()) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    ReadingFontSettings(
        store,
        previewImage = { size ->
            context.assets.open("reading-font/sample-$size.webp").use { BitmapFactory.decodeStream(it).asImageBitmap() }
        },
        onLicense = { scope.launch { openLicense(context, store.source.licenseUrl) } }
    )
}

private suspend fun openLicense(context: Context, officialUrl: String) {
    try {
        val uri = withContext(Dispatchers.IO) {
            val name = "MiSans-LICENSE.pdf"
            val bytes = context.assets.open("reading-font/$name").use { it.readBytes() }
            val file = ArtifactExporter.writeTempExportFile(context, name, bytes)
            FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
        }
        val intent = Intent(Intent.ACTION_VIEW)
            .setDataAndType(uri, "application/pdf")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        ArtifactExporter.launchIntentSafely(context, intent)
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (_: Exception) {
        try {
            ArtifactExporter.launchIntentSafely(context, Intent(Intent.ACTION_VIEW, officialUrl.toUri()))
        } catch (_: Exception) {
            Toast.makeText(context, "无法打开 MiSans 许可协议，请安装 PDF 阅读器后重试。", Toast.LENGTH_LONG).show()
        }
    }
}
