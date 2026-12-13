package com.biliscript.android

import android.app.Application
import android.os.Bundle
import android.view.View
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import com.getcapacitor.BridgeActivity
import kotlinx.coroutines.sync.Mutex

class ReaderApplication : Application() {
    internal val keepAlive by lazy { AndroidKeepAlive(this) }
    internal val reader by lazy { ReaderHost(this, keepAlive = keepAlive) }
    internal val navigation = Mutex()
}

class ShareActivity : MainActivity()

open class MainActivity : BridgeActivity() {
    override fun onStart() {
        super.onStart()
        (application as ReaderApplication).keepAlive.started()
    }

    override fun onStop() {
        (application as ReaderApplication).keepAlive.stopped()
        super.onStop()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        registerPlugin(BiliReaderPlugin::class.java)
        super.onCreate(savedInstanceState)
        WindowCompat.setDecorFitsSystemWindows(window, false)
        val content = findViewById<View>(android.R.id.content)
        ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
            val safe = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout() or
                    WindowInsetsCompat.Type.ime()
            )
            view.setPadding(safe.left, safe.top, safe.right, safe.bottom)
            WindowInsetsCompat.CONSUMED
        }
    }
}
