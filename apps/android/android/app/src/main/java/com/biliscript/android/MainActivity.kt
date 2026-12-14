package com.biliscript.android

import android.app.Application
import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONArray
import org.json.JSONObject

class ReaderApplication : Application() {
    internal val keepAlive by lazy { AndroidKeepAlive(this) }
    internal val reader by lazy { ReaderHost(this, keepAlive = keepAlive) }
    internal val navigation = Mutex()
}

class ShareActivity : MainActivity()

open class MainActivity : ComponentActivity() {
    private val renderedTitle = MutableStateFlow("")
    private val renderedConversationText = MutableStateFlow("")

    internal val activeTitle = renderedTitle.asStateFlow()
    internal val activeConversationText = renderedConversationText.asStateFlow()

    override fun onStart() {
        super.onStart()
        (application as ReaderApplication).keepAlive.started()
    }

    override fun onStop() {
        (application as ReaderApplication).keepAlive.stopped()
        super.onStop()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        handleLaunchIntent(intent)
        setContent {
            val title by activeTitle.collectAsState()
            MaterialTheme {
                Surface(modifier = Modifier.fillMaxSize()) {
                    Box(
                        modifier = Modifier.fillMaxSize(),
                        contentAlignment = Alignment.Center
                    ) {
                        Text(text = title.ifEmpty { "BiliScript" })
                    }
                }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleLaunchIntent(intent)
    }

    private fun handleLaunchIntent(intent: Intent?) {
        if (intent == null || this is ShareActivity) return
        if (intent.action != OPEN_READER_TASK ||
            intent.component?.className != READER_TASK_ACTIVITY ||
            intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0
        ) return
        val input = intent.getStringExtra("input")?.takeIf { it.isNotBlank() } ?: return
        val kind = intent.getStringExtra("kind")
        val conversationId = intent.getStringExtra("conversationId")
        setIntent(Intent(this, MainActivity::class.java).setAction(Intent.ACTION_MAIN))
        val app = application as ReaderApplication
        lifecycleScope.launch(Dispatchers.Default) {
            runCatching {
                app.navigation.withLock {
                    val event = app.reader.open(input)
                    val title = JSONObject(event.json)
                        .getJSONObject("snapshot")
                        .getJSONObject("clip")
                        .optString("title")
                    renderedTitle.value = title
                    if (kind == "chat" && !conversationId.isNullOrBlank()) {
                        renderedConversationText.value = app.reader.dispatch(
                            "loadConversation",
                            JSONArray().put(conversationId)
                        )
                    }
                }
            }
        }
    }
}
