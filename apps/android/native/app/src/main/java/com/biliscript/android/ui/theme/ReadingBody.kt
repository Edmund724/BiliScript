package com.biliscript.android.ui.theme

import androidx.compose.runtime.Composable
import androidx.compose.ui.platform.LocalContext
import com.biliscript.android.ReaderApplication
import com.biliscript.android.ReadingFontStore

@Composable
internal fun readingFontStore(): ReadingFontStore =
    (LocalContext.current.applicationContext as ReaderApplication).readingFont
