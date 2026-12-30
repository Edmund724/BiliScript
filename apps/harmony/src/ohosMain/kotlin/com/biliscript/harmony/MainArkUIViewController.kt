package com.biliscript.harmony

import androidx.compose.ui.window.ComposeArkUIViewController
import com.biliscript.mobile.theme.ReaderThemeMode
import kotlinx.cinterop.COpaquePointer
import kotlinx.cinterop.ExperimentalForeignApi
import kotlinx.coroutines.initMainHandler
import kotlin.experimental.ExperimentalNativeApi
import platform.ArkTS.ArkTS_Napi_NativeModule.napi_env
import platform.ArkTS.ArkTS_Napi_NativeModule.napi_value

@OptIn(ExperimentalNativeApi::class, ExperimentalForeignApi::class)
@CName("MainArkUIViewController")
fun MainArkUIViewController(
    env: napi_env, mode: String, directory: String, bundle: String, segments: COpaquePointer
): napi_value {
    initMainHandler(env)
    return ComposeArkUIViewController(env) {
        when (mode) {
            "light", "dark" -> FormulaSample(ReaderThemeMode.fromWire(mode))
            "sample" -> OfflineReader()
            "media" -> RichMediaReplay()
            else -> HarmonyReader(directory, bundle, segments, mode)
        }
    }
}
