package com.biliscript.android.ui.navigation

import android.content.Context
import android.content.Intent
import com.biliscript.android.MainActivity
import kotlinx.serialization.Serializable

internal const val OPEN_MAIN_READER = "com.biliscript.android.OPEN_MAIN_READER"

@Serializable
internal data object OnboardingRoute

@Serializable
internal data object HomeRoute

@Serializable
internal data class ReaderRoute(
    val input: String = "",
    val clipKey: String = "",
    val initialTab: String = "subtitles",
    val conversationId: String = ""
)

@Serializable
internal data class SettingsRoute(
    val initialGroup: String = "appearance"
)

@Serializable
internal data class ProviderEditorRoute(
    val family: String,
    val providerId: String = ""
)

@Serializable
internal data object BiliAuthLoginRoute

internal data class MainLaunchRequest(
    val requestId: Long,
    val input: String,
    val clipKey: String = "",
    val initialTab: String = "subtitles",
    val conversationId: String = ""
)

internal fun taskKindToInitialTab(kind: String?): String = when (kind) {
    "overview" -> "overview"
    "chat" -> "chat"
    "notes" -> "notes"
    else -> "subtitles"
}

internal fun mainReaderIntent(
    context: Context,
    input: String,
    clipKey: String = "",
    initialTab: String = "subtitles",
    conversationId: String = ""
): Intent = Intent(context, MainActivity::class.java)
    .setAction(OPEN_MAIN_READER)
    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    .putExtra("input", input)
    .putExtra("clipKey", clipKey)
    .putExtra("initialTab", initialTab)
    .apply {
        if (conversationId.isNotBlank()) putExtra("conversationId", conversationId)
    }
