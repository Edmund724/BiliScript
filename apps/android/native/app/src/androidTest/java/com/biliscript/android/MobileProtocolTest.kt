package com.biliscript.android

import android.util.Log
import com.biliscript.mobile.core.verifyMobileProtocols
import org.junit.Test

class MobileProtocolTest {
    @Test fun libraryDanmakuAndRichMedia() {
        Log.i("BiliScript", verifyMobileProtocols())
    }
}
