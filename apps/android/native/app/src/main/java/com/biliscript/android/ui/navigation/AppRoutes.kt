package com.biliscript.android.ui.navigation

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import com.biliscript.android.OPEN_READER_TASK
import com.biliscript.android.READER_TASK_ACTIVITY
import kotlinx.serialization.Serializable
import kotlin.math.floor

internal const val OPEN_MAIN_READER = "com.biliscript.android.OPEN_MAIN_READER"

@Serializable
internal sealed interface MainRoute

@Serializable
internal data object OnboardingRoute : MainRoute

@Serializable
internal data object HomeRoute : MainRoute

internal enum class MainTab(val label: String) {
    COMPANION("伴读"),
    CHAT("对话"),
    ME("我")
}

@Serializable
internal data object WatchHistoryRoute : MainRoute

@Serializable
internal data object FavoritesRoute : MainRoute

@Serializable
internal data object WatchLaterRoute : MainRoute

@Serializable
internal data class ReaderRoute(
    val input: String = "",
    val clipKey: String = "",
    val initialTab: String = "chat",
    val conversationId: String = "",
    val isNewConversation: Boolean = false,
    val skipAutoOverview: Boolean = false
)

@Serializable
internal data class SettingsRoute(
    val initialGroup: String = ""
) : MainRoute

@Serializable
internal data class ProviderEditorRoute(
    val family: String,
    val providerId: String = ""
) : MainRoute

@Serializable
internal data object BiliAuthLoginRoute : MainRoute

internal enum class MainLaunchTarget(val wireValue: String) {
    READER("reader"),
    SETTINGS("settings"),
    AUTH_LOGIN("auth_login");

    companion object {
        fun fromWire(raw: String?): MainLaunchTarget = when (raw?.trim()?.lowercase()) {
            "settings" -> SETTINGS
            "auth_login" -> AUTH_LOGIN
            else -> READER
        }
    }
}

internal data class MainLaunchRequest(
    val requestId: Long,
    val target: MainLaunchTarget = MainLaunchTarget.READER,
    val input: String = "",
    val clipKey: String = "",
    val initialTab: String = "chat",
    val conversationId: String = "",
    val isNewConversation: Boolean = false,
    val settingsGroup: String = "",
    val skipAutoOverview: Boolean = false
)

internal fun taskKindToInitialTab(kind: String?): String = when (kind) {
    "overview" -> "overview"
    "chat" -> "chat"
    else -> "subtitles"
}

internal fun formatTimestampSeconds(seconds: Double): String {
    if (!seconds.isFinite() || seconds < 0.0) return "0:00"
    val total = floor(seconds).toLong()
    val hours = total / 3600L
    val minutes = (total % 3600L) / 60L
    val secs = total % 60L
    return if (hours > 0L) {
        "%d:%02d:%02d".format(hours, minutes, secs)
    } else {
        "%d:%02d".format(minutes, secs)
    }
}

private fun internalMainHandoffIntent(context: Context, target: MainLaunchTarget): Intent =
    Intent(OPEN_MAIN_READER)
        .setComponent(ComponentName(context, READER_TASK_ACTIVITY))
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        .putExtra("target", target.wireValue)

internal fun mainReaderIntent(
    context: Context,
    input: String,
    clipKey: String = "",
    initialTab: String = "subtitles",
    conversationId: String = "",
    isNewConversation: Boolean = false
): Intent = internalMainHandoffIntent(context, MainLaunchTarget.READER)
    .putExtra("input", input)
    .putExtra("clipKey", clipKey)
    .putExtra("initialTab", initialTab)
    .putExtra("isNewConversation", isNewConversation)
    .apply {
        if (!isNewConversation && conversationId.isNotBlank()) putExtra("conversationId", conversationId)
    }

internal fun mainSettingsIntent(
    context: Context,
    initialGroup: String = ""
): Intent = internalMainHandoffIntent(context, MainLaunchTarget.SETTINGS)
    .putExtra("initialGroup", initialGroup)

internal fun mainAuthLoginIntent(
    context: Context
): Intent = internalMainHandoffIntent(context, MainLaunchTarget.AUTH_LOGIN)

internal fun parseMainLaunchIntent(intent: Intent?, requestId: Long): MainLaunchRequest? {
    if (intent == null) return null
    if (intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) return null
    // Restrict internal handoff intents to the non-exported activity-alias so third-party apps cannot spoof them.
    if (intent.component?.className != READER_TASK_ACTIVITY) return null

    return when (intent.action) {
        OPEN_READER_TASK -> {
            val input = intent.getStringExtra("input")?.takeIf { it.isNotBlank() } ?: return null
            MainLaunchRequest(
                requestId = requestId,
                target = MainLaunchTarget.READER,
                input = input,
                clipKey = intent.getStringExtra("clipKey").orEmpty(),
                initialTab = taskKindToInitialTab(intent.getStringExtra("kind")),
                conversationId = intent.getStringExtra("conversationId").orEmpty()
            )
        }
        OPEN_MAIN_READER -> {
            when (MainLaunchTarget.fromWire(intent.getStringExtra("target"))) {
                MainLaunchTarget.SETTINGS -> MainLaunchRequest(
                    requestId = requestId,
                    target = MainLaunchTarget.SETTINGS,
                    settingsGroup = intent.getStringExtra("initialGroup")?.trim().orEmpty()
                )
                MainLaunchTarget.AUTH_LOGIN -> MainLaunchRequest(
                    requestId = requestId,
                    target = MainLaunchTarget.AUTH_LOGIN
                )
                MainLaunchTarget.READER -> {
                    val input = intent.getStringExtra("input").orEmpty().trim()
                    val clipKey = intent.getStringExtra("clipKey").orEmpty().trim()
                    if (input.isEmpty() && clipKey.isEmpty()) return null
                    val explicitTab = intent.getStringExtra("initialTab")?.takeIf { it.isNotBlank() }
                    val isNewConversation = intent.getBooleanExtra("isNewConversation", false)
                    MainLaunchRequest(
                        requestId = requestId,
                        target = MainLaunchTarget.READER,
                        input = input,
                        clipKey = clipKey,
                        initialTab = explicitTab ?: taskKindToInitialTab(intent.getStringExtra("kind")),
                        conversationId = if (isNewConversation) "" else intent.getStringExtra("conversationId").orEmpty(),
                        isNewConversation = isNewConversation
                    )
                }
            }
        }
        else -> null
    }
}
