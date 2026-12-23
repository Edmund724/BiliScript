package com.biliscript.android

import android.content.Context
import android.content.ContextWrapper
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.nio.file.Files
import java.security.MessageDigest
import java.util.UUID
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class OcrModelManagerTest {
    private val context = InstrumentationRegistry.getInstrumentation().targetContext

    private fun sha256Hex(bytes: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(bytes).toHexString()

    private fun spec(files: Map<String, ByteArray>): JSONObject {
        val entries = JSONArray()
        for ((name, bytes) in files) {
            entries.put(
                JSONObject()
                    .put("name", name)
                    .put("bytes", bytes.size.toLong())
                    .put("sha256", sha256Hex(bytes))
                    .put(
                        "remotePath",
                        JSONObject()
                            .put("modelscope", "release/$name")
                            .put("hf-mirror", "release/$name")
                            .put("huggingface", "release/$name")
                    )
            )
        }
        return JSONObject()
            .put("id", "pp-ocrv6-tiny")
            .put("name", "PP-OCRv6 tiny")
            .put("files", entries)
    }

    private fun client(status: (String) -> Int, files: Map<String, ByteArray>): OkHttpClient =
        OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            val bytes = files[request.url.pathSegments.last()]
            val code = if (bytes == null) 404 else status(request.url.host)
            val body = if (code == 200 && bytes != null) {
                bytes.toResponseBody("application/octet-stream".toMediaType())
            } else {
                ByteArray(0).toResponseBody(null)
            }
            Response.Builder()
                .request(request)
                .protocol(Protocol.HTTP_1_1)
                .code(code)
                .message("test")
                .body(body)
                .build()
        }.build()

    private fun isolatedContext(root: File): Context =
        object : ContextWrapper(context) {
            override fun getApplicationContext(): Context = this
            override fun getNoBackupFilesDir(): File = root
        }

    @Test
    fun fallsBackAcrossSourcesThenRejectsDeleteWhileInUse() = runBlocking {
        val files = mapOf(
            "det.onnx" to ByteArray(64 * 1024) { (it % 251).toByte() },
            "tiny.yml" to "dictionary".toByteArray()
        )
        val modelSpec = spec(files)
        val root = Files.createTempDirectory(context.cacheDir.toPath(), "ocr-manager-${UUID.randomUUID()}").toFile()
        val http = NativeHttp(
            client(
                status = { host ->
                    when (host) {
                        "www.modelscope.cn" -> 500
                        "hf-mirror.com" -> 404
                        "huggingface.co" -> 200
                        else -> 404
                    }
                },
                files = files
            )
        )
        val manager = OcrModelManager(isolatedContext(root), http)
        try {
            manager.configure(modelSpec)
            manager.refresh()
            assertEquals(OcrModelPhase.NOT_INSTALLED, manager.state.value.phase)
            assertEquals("PP-OCRv6 tiny", manager.state.value.name)
            assertEquals(files.values.sumOf { it.size.toLong() }, manager.state.value.totalBytes)

            manager.startDownload(OcrModelSource.MODELSCOPE.id)
            val ready = withTimeout(10_000) { manager.state.first { it.phase == OcrModelPhase.READY } }
            assertEquals(OcrModelSource.HUGGINGFACE.id, ready.sourceId)
            assertEquals(ready.totalBytes, ready.installedBytes)
            assertTrue(files.entries.all { (name, bytes) ->
                root.resolve("ocr").resolve(name).readBytes().contentEquals(bytes)
            })

            manager.refresh()
            assertEquals(OcrModelPhase.READY, manager.state.value.phase)
            val directory = manager.acquire(modelSpec)
            assertEquals(root.resolve("ocr").canonicalFile, directory.canonicalFile)
            val failure = runCatching { manager.delete() }.exceptionOrNull()
            assertTrue(failure is IllegalStateException)
            assertNotNull(failure?.message)
            assertTrue(root.resolve("ocr").isDirectory)

            manager.release()
            manager.delete()
            assertEquals(OcrModelPhase.NOT_INSTALLED, manager.state.value.phase)
            assertFalse(root.resolve("ocr").exists())
        } finally {
            manager.close()
            http.close()
            root.deleteRecursively()
        }
    }

    @Test
    fun reportsErrorWhenAllSourcesFailAndRetriesWithSelectedSource() = runBlocking {
        val files = mapOf("det.onnx" to ByteArray(32 * 1024) { (it % 239).toByte() })
        val modelSpec = spec(files)
        var allowDownload = false
        val root = Files.createTempDirectory(context.cacheDir.toPath(), "ocr-manager-${UUID.randomUUID()}").toFile()
        val http = NativeHttp(
            client(
                status = { host ->
                    when {
                        !allowDownload -> 503
                        host == "huggingface.co" -> 200
                        else -> 502
                    }
                },
                files = files
            )
        )
        val manager = OcrModelManager(isolatedContext(root), http)
        try {
            manager.configure(modelSpec)
            manager.startDownload(OcrModelSource.MODELSCOPE.id)
            val failed = withTimeout(10_000) { manager.state.first { it.phase == OcrModelPhase.ERROR } }
            assertFalse(failed.error.isNullOrBlank())
            assertEquals(0L, failed.installedBytes)

            allowDownload = true
            manager.startDownload(OcrModelSource.HUGGINGFACE.id)
            val ready = withTimeout(10_000) { manager.state.first { it.phase == OcrModelPhase.READY } }
            assertEquals(OcrModelSource.HUGGINGFACE.id, ready.sourceId)
            assertTrue(root.resolve("ocr").resolve("det.onnx").isFile)
        } finally {
            manager.close()
            http.close()
            root.deleteRecursively()
        }
    }
}
