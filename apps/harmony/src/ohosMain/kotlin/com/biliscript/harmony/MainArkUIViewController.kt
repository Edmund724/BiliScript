package com.biliscript.harmony

import androidx.compose.ui.window.ComposeArkUIViewController
import com.biliscript.mobile.theme.ReaderThemeMode
import kotlinx.cinterop.ExperimentalForeignApi
import kotlinx.coroutines.initMainHandler
import kotlin.experimental.ExperimentalNativeApi
import platform.ArkTS.ArkTS_Napi_NativeModule.napi_env
import platform.ArkTS.ArkTS_Napi_NativeModule.napi_value

@OptIn(ExperimentalNativeApi::class, ExperimentalForeignApi::class)
@CName("MainArkUIViewController")
fun MainArkUIViewController(env: napi_env, formulaMode: String): napi_value {
    initMainHandler(env)
    val mode = ReaderThemeMode.fromWire(formulaMode)
    return ComposeArkUIViewController(env) {
        if (mode == ReaderThemeMode.SYSTEM) HarmonyReader() else FormulaSample(mode)
    }
}
