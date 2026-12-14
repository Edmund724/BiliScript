package com.biliscript.android

import android.os.Build
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.runBlocking
import okhttp3.Dns
import okhttp3.OkHttpClient
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.net.InetAddress
import java.net.Proxy
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.security.KeyStore
import java.util.UUID

@RunWith(AndroidJUnit4::class)
class MobileSettingsTest {
    private val context = InstrumentationRegistry.getInstrumentation().targetContext
    private val database = "settings-${UUID.randomUUID()}.db"
    private val marker = UUID.randomUUID().toString()

    @After
    fun dispose() {
        context.deleteDatabase(database)
        KeyStore.getInstance("AndroidKeyStore").apply {
            load(null)
            if (containsAlias(database)) deleteEntry(database)
        }
    }

    @Test
    fun localNameFailureIsScopedToItsProbeAndDoesNotExposeTheAddress() = runBlocking {
        val client = OkHttpClient.Builder().proxy(Proxy.NO_PROXY).dns(object : Dns {
            override fun lookup(hostname: String): List<InetAddress> = throw UnknownHostException(hostname)
        }).addInterceptor { chain ->
            val request = chain.request()
            if (request.url.host == "public.test") throw SocketTimeoutException(request.url.toString())
            chain.proceed(request)
        }.build()
        val host = ReaderHost(context, NativeStorage(context, database), NativeHttp(client))
        try {
            suspend fun probe(hostname: String, key: String): String {
                val provider = JSONObject().put("id", "demo").put("baseUrl", "https://$hostname/v1")
                    .put("models", JSONArray().put("model")).put("apiKey", key)
                val result = JSONObject(host.dispatch("testProvider", JSONArray().put("ai").put(provider)))
                assertFalse(result.getBoolean("ok"))
                val message = result.getString("error")
                assertFalse(message.contains(hostname) || message.contains(marker))
                return message
            }
            val local = probe("demo.local", marker)
            assertTrue(local.contains("局域网") == (Build.VERSION.SDK_INT >= 37))
            assertFalse(probe("demo.local", "").contains("局域网"))
            assertFalse(probe("public.test", marker).contains("局域网"))
            assertFalse(probe("localhost", marker).contains("局域网"))
        } finally {
            host.close()
        }
    }

    @Test
    fun importedCredentialsSurviveRestartAndStayInsideNativeRequests() = runBlocking {
        val provider = JSONObject()
            .put("id", "demo").put("name", "Demo").put("baseUrl", "https://demo.test/v1")
            .put("models", JSONArray().put("model")).put("apiKey", "\r$marker\u0000\u0085")
        val backup = JSONObject().put("app", "biliscript").put("schemaVersion", 1)
            .put("includesSecrets", true)
            .put("settings", JSONObject().put("defaultModel", "demo").put("apiKey", marker))
            .put("providers", JSONObject().put("ai", JSONArray().put(provider)))
        val first = ReaderHost(context, NativeStorage(context, database))
        try {
            first.dispatch("importSettings", JSONArray().put(backup.toString()))
            first.dispatch("clearCache", JSONArray())
        } finally {
            first.close()
        }
        assertFalse(context.getDatabasePath(database).readBytes().decodeToString().contains(marker))

        val client = OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            check(request.url.toString() == "https://demo.test/v1/models")
            check(request.header("Authorization") == "Bearer $marker")
            check(request.header("Cookie") == null && request.header("Referer") == null)
            request.reply(200, """{"data":[{"id":"model"}]}""".toByteArray())
        }.build()
        val next = ReaderHost(context, NativeStorage(context, database), NativeHttp(client))
        try {
            val settings = next.dispatch("getSettings", JSONArray())
            assertFalse(settings.contains(marker))
            assertTrue(JSONObject(settings).getString("defaultAiModel") == "model")
            val exported = next.dispatch("exportSettings", JSONArray())
            assertFalse(exported.contains(marker))
            val exportedBackup = JSONObject(exported)
            assertTrue(exportedBackup.getString("app") == "biliscript")
            assertTrue(exportedBackup.getInt("schemaVersion") == 1)
            assertFalse(exportedBackup.getBoolean("includesSecrets"))
            val exportedProviders = exportedBackup.getJSONObject("providers")
            assertTrue(exportedProviders.getJSONArray("ai").getJSONObject(0).getString("apiKey").isEmpty())
            assertTrue(exportedProviders.getString("subtitleTranslateSiliconFlowKey").isEmpty())
            val providers = next.dispatch("listProviders", JSONArray().put("ai"))
            assertFalse(providers.contains(marker))
            val row = JSONArray(providers).getJSONObject(0)
            assertTrue(row.getBoolean("hasSavedKey"))
            assertFalse(row.has("apiKey"))
            val models = next.dispatch("listModels", JSONArray().put(row))
            assertTrue(JSONArray(models).getString(0) == "model")
            row.put("baseUrl", "https://other.test/v1")
            val saved = next.dispatch("saveProviders", JSONArray().put("ai").put(JSONArray().put(row)))
            assertFalse(JSONArray(saved).getJSONObject(0).getBoolean("hasSavedKey"))
        } finally {
            next.close()
        }
    }
}
