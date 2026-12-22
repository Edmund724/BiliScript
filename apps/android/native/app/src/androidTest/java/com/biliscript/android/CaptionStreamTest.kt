package com.biliscript.android

import android.net.InetAddresses
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.security.KeyStore
import java.util.UUID
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import okhttp3.Dns
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.toByteString
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

private class CaptionServer : WebSocket.Factory, WebSocket {
    private lateinit var request: Request
    private lateinit var listener: WebSocketListener
    var connections = 0
    var closed = false
    val commands = mutableListOf<String>()
    val received = mutableListOf<ByteString>()

    override fun newWebSocket(request: Request, listener: WebSocketListener): WebSocket {
        connections++
        this.request = request
        this.listener = listener
        val response = Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(101).message("OK").build()
        listener.onOpen(this, response)
        return this
    }

    override fun request() = request
    override fun queueSize() = 0L
    override fun send(text: String): Boolean {
        val command = JSONObject(text).getString("type")
        commands.add(command)
        if (command == "start") listener.onMessage(this, """{"type":"ready"}""")
        return true
    }

    override fun send(bytes: ByteString): Boolean {
        received.add(bytes)
        listener.onMessage(this, """{"type":"interim","text":"你","id":1}""")
        listener.onMessage(this, """{"type":"final","text":"你好","id":1}""")
        listener.onMessage(this, """{"type":"interim","text":"过期","id":1}""")
        return true
    }

    override fun close(code: Int, reason: String?): Boolean {
        closed = true
        return true
    }

    override fun cancel() {
        closed = true
    }
}

@RunWith(AndroidJUnit4::class)
class CaptionStreamTest {
    private val context = InstrumentationRegistry.getInstrumentation().targetContext
    private val server = CaptionServer()
    private val provider = JSONObject()
        .put("id", "stream").put("presetId", "custom-streaming")
        .put("streamingUrl", "wss://caption.example.com/asr").put("streamingProtocol", "pcm-json")

    private suspend fun ReaderHost.saveEndpoint() {
        dispatch("saveProviders", JSONArray().put("asr").put(JSONArray().put(provider)))
    }

    private suspend fun ReaderHost.confirm() {
        dispatch("saveSettings", JSONArray().put(JSONObject()
            .put("liveCaptionPlatformId", "stream").put("liveCaptionCloudConfirmedProviderId", "stream")))
    }

    private fun exercise(block: suspend ReaderHost.() -> Unit) = runBlocking {
        val database = "caption-${UUID.randomUUID()}.db"
        val host = ReaderHost(context, NativeStorage(context, database))
        try {
            host.saveEndpoint()
            withTimeout(30_000L) { host.block() }
        } finally {
            host.close()
            context.deleteDatabase(database)
            KeyStore.getInstance("AndroidKeyStore").apply {
                load(null)
                deleteEntry(database)
            }
        }
    }

    @Test
    fun mixedDnsAnswerRejectsEntireConnectionWithoutRetry() {
        val dns = CaptionDns(object : Dns {
            override fun lookup(hostname: String) = listOf(
                InetAddresses.parseNumericAddress("8.8.8.8"),
                InetAddresses.parseNumericAddress("fd00::42")
            )
        })
        val failure = checkNotNull(runCatching { dns.lookup("caption.example.com") }.exceptionOrNull())
        assertFalse(captionNetworkError(failure).retryable)
    }

    @Test
    fun probeStopsAtReadyWithoutAudio() = exercise {
        connectLiveCaption(context, storage, server, "stream", null, {}, { _, _, _ -> })
        assertEquals(listOf("start"), server.commands)
        assertTrue(server.received.isEmpty())
        assertTrue(server.closed)
    }

    @Test
    fun confirmedStreamSendsPcmAndDiscardsLateRevisions() = exercise {
        confirm()
        val pcm = byteArrayOf(0, 1, 2, 3, 4, -1)
        val events = mutableListOf<String>()
        connectLiveCaption(context, storage, server, "stream", flow {
            assertEquals(listOf("ready"), events)
            emit(pcm)
        }, { events.add("ready") }) { text, final, id ->
            events.add("$id:$text:$final")
        }
        assertEquals(listOf(pcm.toByteString()), server.received)
        assertEquals(listOf("ready", "1:你:false", "1:你好:true"), events)
        assertEquals(listOf("start", "stop"), server.commands)
        assertTrue(server.closed)
    }

    @Test
    fun changedEndpointCannotReceiveAudioOnReconnect() = exercise {
        confirm()
        provider.put("streamingUrl", "wss://other.example.com/asr")
        saveEndpoint()
        val failure = runCatching {
            connectLiveCaption(context, storage, server, "stream", flow { emit(byteArrayOf(1, 2)) }, {}, { _, _, _ -> })
        }.exceptionOrNull() as CaptionStreamException
        assertFalse(failure.retryable)
        assertEquals(0, server.connections)
    }
}
