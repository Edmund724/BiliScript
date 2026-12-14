package com.biliscript.android.ui.navigation

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliSecondaryButton
import com.biliscript.android.ui.theme.BiliSectionHeader
import com.biliscript.android.ui.theme.BiliSurfaceCard
import com.biliscript.android.ui.theme.BiliTouchIconButton
import kotlin.math.floor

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

@Composable
private fun FallbackSlotScaffold(
    title: String,
    screenTag: String,
    onBack: () -> Unit,
    content: @Composable () -> Unit = {}
) {
    val colors = BiliScriptTheme.colors
    Surface(
        modifier = Modifier
            .fillMaxSize()
            .testTag(screenTag),
        color = colors.canvas
    ) {
        Column(modifier = Modifier.fillMaxSize()) {
            Surface(color = colors.card) {
                Column(modifier = Modifier.statusBarsPadding()) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = BiliScriptSpacing.sm, vertical = BiliScriptSpacing.xs),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        BiliTouchIconButton(onClick = onBack, contentDescription = "返回") {
                            Icon(imageVector = Icons.AutoMirrored.Rounded.ArrowBack, contentDescription = null)
                        }
                        Spacer(modifier = Modifier.width(BiliScriptSpacing.xs))
                        Text(
                            text = title,
                            style = MaterialTheme.typography.titleLarge,
                            color = colors.textPrimary
                        )
                    }
                    HorizontalDivider(color = colors.border, thickness = 1.dp)
                }
            }
            Column(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth()
                    .navigationBarsPadding()
                    .padding(BiliScriptSpacing.lg),
                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.md)
            ) {
                content()
            }
        }
    }
}

@Composable
internal fun DefaultReaderScreen(
    @Suppress("UNUSED_PARAMETER") route: ReaderRoute,
    @Suppress("UNUSED_PARAMETER") store: ReaderStore,
    onBack: () -> Unit,
    @Suppress("UNUSED_PARAMETER") onOpenSettings: (initialGroup: String) -> Unit,
    @Suppress("UNUSED_PARAMETER") onOpenAuthLogin: () -> Unit
) {
    FallbackSlotScaffold(title = "阅读器", screenTag = "reader_screen", onBack = onBack)
}

@Composable
internal fun DefaultSettingsScreen(
    @Suppress("UNUSED_PARAMETER") route: SettingsRoute,
    store: ReaderStore,
    onBack: () -> Unit,
    @Suppress("UNUSED_PARAMETER") onOpenProviderEditor: (family: String, providerId: String) -> Unit,
    onOpenAuthLogin: () -> Unit
) {
    FallbackSlotScaffold(title = "设置", screenTag = "settings_screen", onBack = onBack) {
        FeatureSlots.settingsAccountSlot(store, onOpenAuthLogin)
    }
}

@Composable
internal fun DefaultProviderEditorScreen(
    @Suppress("UNUSED_PARAMETER") route: ProviderEditorRoute,
    @Suppress("UNUSED_PARAMETER") store: ReaderStore,
    onBack: () -> Unit
) {
    FallbackSlotScaffold(title = "平台配置", screenTag = "provider_editor_screen", onBack = onBack)
}

@Composable
internal fun DefaultAuthLoginScreen(
    @Suppress("UNUSED_PARAMETER") store: ReaderStore,
    onBack: () -> Unit
) {
    FallbackSlotScaffold(title = "B 站账号", screenTag = "auth_login_screen", onBack = onBack)
}

@Composable
internal fun DefaultOnboardingAccountSlot(
    @Suppress("UNUSED_PARAMETER") store: ReaderStore,
    @Suppress("UNUSED_PARAMETER") onOpenAuthLogin: () -> Unit
) {
    BiliSurfaceCard(modifier = Modifier.fillMaxWidth()) {
        BiliSectionHeader(title = "B 站账号")
    }
}

@Composable
internal fun DefaultSettingsAccountSlot(
    @Suppress("UNUSED_PARAMETER") store: ReaderStore,
    onOpenAuthLogin: () -> Unit
) {
    BiliSurfaceCard(modifier = Modifier.fillMaxWidth()) {
        BiliSectionHeader(title = "B 站账号")
        Spacer(modifier = Modifier.height(BiliScriptSpacing.sm))
        BiliSecondaryButton(text = "账号说明", onClick = onOpenAuthLogin)
    }
}

@Composable
internal fun DefaultHomePersonalLibrarySlot(
    @Suppress("UNUSED_PARAMETER") store: ReaderStore,
    @Suppress("UNUSED_PARAMETER") onOpenVideo: (input: String) -> Unit,
    onOpenOfficialLibrary: (page: String) -> Unit,
    @Suppress("UNUSED_PARAMETER") onOpenAuthLogin: () -> Unit
) {
    Column(verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.sm)) {
        BiliSectionHeader(title = "官方片单")
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.sm)
        ) {
            BiliSecondaryButton(
                text = "稍后再看",
                onClick = { onOpenOfficialLibrary("watchlater") },
                modifier = Modifier
                    .weight(1f)
                    .testTag("home_library_watchlater")
            )
            BiliSecondaryButton(
                text = "收藏与订阅",
                onClick = { onOpenOfficialLibrary("space") },
                modifier = Modifier
                    .weight(1f)
                    .testTag("home_library_space")
            )
        }
    }
}
