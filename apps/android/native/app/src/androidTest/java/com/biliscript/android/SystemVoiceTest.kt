package com.biliscript.android

import android.speech.tts.TextToSpeech
import android.speech.tts.Voice
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.biliscript.android.ui.settings.systemVoiceCatalog
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.util.Locale

@RunWith(AndroidJUnit4::class)
class SystemVoiceTest {
    private val english = Voice("A", Locale.US, 300, 300, false, emptySet())
    private val online = Voice("B", Locale.TAIWAN, 300, 300, true, emptySet())
    private val offline = Voice("Z", Locale.CHINA, 300, 300, false, emptySet())
    private val pending = Voice("C", Locale.CHINA, 300, 300, false, setOf(TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED))

    @Test
    fun chineseVoicesKeepEngineIdsAndDisplayDownloadAndNetworkRequirements() {
        val catalog = systemVoiceCatalog(setOf(english, online, pending, offline), online, TextToSpeech.LANG_AVAILABLE, "tts")
        val options = catalog.options
        assertEquals(listOf("", "Z", "B", "C", "A"), options.map { it.value })
        assertTrue(options[0].description.orEmpty().contains("需联网"))
        assertTrue(options[1].description.orEmpty().contains("可离线"))
        assertTrue(options[2].description.orEmpty().contains("需联网"))
        assertTrue(options[3].description.orEmpty().contains("待下载"))
        assertNull(catalog.notice)
    }

    @Test
    fun installationIsOfferedForMissingDataButNotForUnsupportedLanguages() {
        val missing = systemVoiceCatalog(setOf(english), english, TextToSpeech.LANG_MISSING_DATA, "tts")
        val incomplete = systemVoiceCatalog(setOf(pending), null, TextToSpeech.LANG_AVAILABLE, "tts")
        val unsupported = systemVoiceCatalog(setOf(english), english, TextToSpeech.LANG_NOT_SUPPORTED, "tts")
        assertEquals("tts", missing.installPackage)
        assertEquals("tts", incomplete.installPackage)
        assertTrue(missing.notice.orEmpty().contains("下载中文语音包"))
        assertTrue(unsupported.notice.orEmpty().contains("切换引擎"))
        assertNull(unsupported.installPackage)
    }
}
