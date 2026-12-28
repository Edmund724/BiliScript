package com.biliscript.reader

import com.biliscript.mobile.settings.VideoOpenMode
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.*
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.me.AuthAccountState
import com.biliscript.mobile.onboarding.OnboardingContent
import platform.Foundation.NSUserDefaults

private const val ONBOARDING_COMPLETED = "onboardingCompleted"

internal fun onboardingCompleted() = NSUserDefaults.standardUserDefaults.boolForKey(ONBOARDING_COMPLETED)

@Composable
internal fun AppleOnboarding(
    entry: VideoEntry, account: AppleBiliAccount, revision: Int, onModels: () -> Unit, onStart: () -> Unit
) {
    var login by remember { mutableStateOf(false) }
    if (login) {
        AppleBiliLogin(account) { login = false }
        return
    }
    val models = remember(entry, revision) { entry.models(false).readModels() }
    OnboardingContent(
        configured = models?.current != null,
        hasProviders = !models?.items.isNullOrEmpty(),
        loggedIn = account.state is AuthAccountState.Authenticated,
        loadingPreset = false,
        completing = false,
        errorMessage = account.notice,
        onOpenAiProvider = onModels,
        onOpenAuthLogin = { if (account.paused) account.restore() else login = true },
        onFinish = {
            saveVideoOpenMode(if (models?.current != null) VideoOpenMode.READER else VideoOpenMode.SHARE)
            NSUserDefaults.standardUserDefaults.setBool(true, forKey = ONBOARDING_COMPLETED)
            onStart()
        }
    ) { modifier ->
        Image(
            appleAppIcon(), contentDescription = null,
            modifier = modifier.size(64.dp).clip(MaterialTheme.shapes.large).background(Color.White).padding(2.dp)
        )
    }
}
