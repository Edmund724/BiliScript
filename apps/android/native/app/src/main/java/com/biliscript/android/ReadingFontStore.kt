package com.biliscript.android

import android.content.Context
import androidx.compose.ui.text.font.FontFamily
import com.biliscript.android.ui.theme.miSansReadingFamily
import com.biliscript.mobile.settings.ReadingFontController
import com.biliscript.mobile.settings.ReadingFontFile
import com.biliscript.mobile.settings.ReadingFontFiles
import com.biliscript.mobile.settings.ReadingFontManifest
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.security.MessageDigest
import java.util.concurrent.TimeUnit
import java.util.zip.Inflater
import java.util.zip.InflaterInputStream
import kotlinx.coroutines.Dispatchers
import kotlinx.serialization.json.Json
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject

internal class ReadingFontPackage(json: JSONObject) {
    val source = Json.decodeFromString<ReadingFontManifest>(json.toString())

    fun verify(file: File) {
        if (file.length() != source.bytes) throw IOException("MiSans 文件大小不符")
        val digest = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buffer = ByteArray(32 * 1024)
            while (true) {
                val n = input.read(buffer)
                if (n < 0) break
                digest.update(buffer, 0, n)
            }
        }
        if (digest.digest().toHexString() != source.sha256) {
            throw IOException("MiSans 文件校验失败")
        }
    }

    fun download(client: OkHttpClient, target: File, progress: (Int) -> Unit) {
        val request = Request.Builder()
            .url(source.url)
            .header("Range", "bytes=${source.range}")
            .header("Accept-Encoding", "identity")
            .build()
        val restrictedClient = client.newIpv4FirstBuilder()
            .followRedirects(false)
            .followSslRedirects(false)
            .retryOnConnectionFailure(false)
            .callTimeout(3, TimeUnit.MINUTES)
            .build()
        restrictedClient.newCall(request).execute().use { response ->
            if (!source.accepts(response.code, response.header("Content-Range"), response.body.contentLength())) {
                throw IOException("小米字体包未返回指定分段")
            }
            unpack(response.body.byteStream(), target, progress)
        }
        verify(target)
    }

    private fun unpack(compressed: InputStream, target: File, progress: (Int) -> Unit) {
        val inflater = Inflater(true)
        try {
            val input = InflaterInputStream(compressed, inflater, 32 * 1024)
            target.outputStream().use { output ->
                val buffer = ByteArray(32 * 1024)
                var written = 0L
                while (true) {
                    val n = input.read(buffer)
                    if (n < 0) break
                    written += n
                    if (written > source.bytes) throw IOException("MiSans 解压超出预期大小")
                    output.write(buffer, 0, n)
                    progress((inflater.bytesRead * 100 / source.compressedBytes).toInt())
                }
            }
            if (!inflater.finished() || inflater.bytesRead != source.compressedBytes) {
                throw IOException("MiSans 压缩数据不完整")
            }
        } finally {
            inflater.end()
        }
    }
}

internal class ReadingFontStore(
    directory: File,
    readPackage: () -> ReadingFontPackage,
    client: () -> OkHttpClient = { sharedHttpClient }
) : ReadingFontController(AndroidReadingFontFiles(directory, readPackage, client), Dispatchers.IO) {
    constructor(context: Context) : this(context.noBackupFilesDir, {
        val text = context.assets.open("reading-font/reading-font.json").bufferedReader().use { it.readText() }
        ReadingFontPackage(JSONObject(text))
    })
}

private class AndroidReadingFontFiles(
    private val directory: File,
    readPackage: () -> ReadingFontPackage,
    private val client: () -> OkHttpClient
) : ReadingFontFiles {
    private val archive by lazy(readPackage)
    override val source get() = archive.source

    private fun path(file: ReadingFontFile) = File(directory, file.filename)

    override fun exists(file: ReadingFontFile) = path(file).isFile

    override fun delete(file: ReadingFontFile) {
        Files.deleteIfExists(path(file).toPath())
    }

    override fun move(from: ReadingFontFile, to: ReadingFontFile) {
        Files.move(path(from).toPath(), path(to).toPath(), StandardCopyOption.ATOMIC_MOVE)
    }

    override fun load(file: ReadingFontFile): FontFamily {
        val target = path(file)
        archive.verify(target)
        return miSansReadingFamily(target)
    }

    override suspend fun download(file: ReadingFontFile, progress: (Int) -> Unit): FontFamily {
        val target = path(file)
        archive.download(client(), target, progress)
        return miSansReadingFamily(target)
    }
}
