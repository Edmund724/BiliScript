package com.biliscript.android.ui.me

import android.app.Activity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.automirrored.rounded.KeyboardArrowRight
import androidx.compose.material.icons.automirrored.rounded.OpenInNew
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.biliscript.android.libraryEntry
import com.biliscript.android.libraryIntent
import com.biliscript.android.model.PersonalFolderItem
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.navigation.formatTimestampSeconds
import com.biliscript.android.ui.theme.BiliPrimaryButton
import com.biliscript.android.ui.theme.BiliScriptRadius
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliSecondaryButton
import com.biliscript.android.ui.theme.BiliStatusDot
import com.biliscript.android.ui.theme.BiliStatusTone
import com.biliscript.android.ui.theme.BiliSurfaceCard
import com.biliscript.android.ui.theme.BiliTouchIconButton
import com.biliscript.android.ui.theme.tabularNumberStyle

internal fun folderQueryIdentifier(folder: PersonalFolderItem): String = when (folder.kind) {
    "collected_season" -> "https://space.bilibili.com/favlist?season_id=${folder.seasonId ?: folder.id}"
    "created_folder" -> "https://space.bilibili.com/favlist?fid=${folder.id}&ftype=create"
    else -> "https://space.bilibili.com/favlist?fid=${folder.id}&ftype=collect"
}

@Composable
internal fun rememberOfficialLibraryLauncher(
    store: ReaderStore,
    onOpenVideo: (input: String) -> Unit,
    onError: (String) -> Unit
): (page: String) -> Unit {
    val context = LocalContext.current
    val settings by store.settings.collectAsState()
    val latestSettings by rememberUpdatedState(settings)
    val latestOnOpenVideo by rememberUpdatedState(onOpenVideo)
    val latestOnError by rememberUpdatedState(onError)

    val launcher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.StartActivityForResult()
    ) { result ->
        if (result.resultCode != Activity.RESULT_OK) return@rememberLauncherForActivityResult
        val selectedVideo = result.data?.getStringExtra("video")?.takeIf { it.isNotBlank() }
            ?: return@rememberLauncherForActivityResult
        latestOnOpenVideo(selectedVideo)
    }

    return remember(context, launcher) {
        { page: String ->
            if (libraryEntry(page) == null) {
                latestOnError("暂不支持该官方片单入口，请从页面按钮重新打开。")
            } else {
                runCatching {
                    launcher.launch(
                        libraryIntent(
                            context = context,
                            page = page,
                            themeMode = latestSettings.readerTheme,
                            palette = latestSettings.readerPalette
                        )
                    )
                }.onFailure {
                    latestOnError("无法打开官方片单页面，请稍后重试。")
                }
            }
        }
    }
}

@Composable
internal fun MeSubpageTopBar(
    title: String,
    onBack: () -> Unit,
    modifier: Modifier = Modifier,
    backTestTag: String? = null,
    onRefresh: (() -> Unit)? = null,
    refreshing: Boolean = false,
    refreshContentDescription: String = "刷新",
    refreshTestTag: String? = null
) {
    val colors = BiliScriptTheme.colors
    Surface(
        modifier = modifier.fillMaxWidth(),
        color = colors.card,
        tonalElevation = 0.dp,
        shadowElevation = 0.dp
    ) {
        Column(modifier = Modifier.statusBarsPadding()) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = BiliScriptSpacing.xs, vertical = BiliScriptSpacing.xs),
                verticalAlignment = Alignment.CenterVertically
            ) {
                BiliTouchIconButton(
                    onClick = onBack,
                    contentDescription = "返回",
                    modifier = if (backTestTag != null) Modifier.testTag(backTestTag) else Modifier
                ) {
                    Icon(
                        imageVector = Icons.AutoMirrored.Rounded.ArrowBack,
                        contentDescription = null
                    )
                }
                Spacer(modifier = Modifier.width(BiliScriptSpacing.xs))
                Text(
                    text = title,
                    style = MaterialTheme.typography.titleLarge,
                    color = colors.textPrimary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f)
                )
                if (onRefresh != null) {
                    BiliTouchIconButton(
                        onClick = onRefresh,
                        contentDescription = refreshContentDescription,
                        busy = refreshing,
                        tint = colors.textSecondary,
                        modifier = if (refreshTestTag != null) Modifier.testTag(refreshTestTag) else Modifier
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.Refresh,
                            contentDescription = null,
                            modifier = Modifier.size(20.dp)
                        )
                    }
                }
            }
            HorizontalDivider(color = colors.border, thickness = 1.dp)
        }
    }
}

@Composable
internal fun MeLoginRequiredCard(
    title: String,
    officialButtonLabel: String,
    onOpenAuthLogin: () -> Unit,
    onOpenOfficialWeb: () -> Unit,
    modifier: Modifier = Modifier,
    officialError: String? = null,
    loginButtonTestTag: String = "me_login_required_button",
    officialButtonTestTag: String = "me_official_web_button"
) {
    val colors = BiliScriptTheme.colors
    BiliSurfaceCard(modifier = modifier.fillMaxWidth()) {
        Text(
            text = title,
            style = MaterialTheme.typography.titleMedium,
            color = colors.textPrimary
        )
        Spacer(modifier = Modifier.height(BiliScriptSpacing.md))
        BiliPrimaryButton(
            text = "登录 B 站",
            onClick = onOpenAuthLogin,
            modifier = Modifier
                .fillMaxWidth()
                .testTag(loginButtonTestTag)
        )
        Spacer(modifier = Modifier.height(BiliScriptSpacing.sm))
        BiliSecondaryButton(
            text = officialButtonLabel,
            onClick = onOpenOfficialWeb,
            leadingIcon = {
                Icon(
                    imageVector = Icons.AutoMirrored.Rounded.OpenInNew,
                    contentDescription = null,
                    modifier = Modifier.size(16.dp)
                )
            },
            modifier = Modifier
                .fillMaxWidth()
                .testTag(officialButtonTestTag)
        )
        if (!officialError.isNullOrBlank()) {
            Spacer(modifier = Modifier.height(BiliScriptSpacing.sm))
            Text(
                text = officialError,
                style = MaterialTheme.typography.bodySmall,
                color = colors.danger
            )
        }
    }
}

@Composable
internal fun MeAccountRefreshingCard(
    modifier: Modifier = Modifier
) {
    BiliSurfaceCard(modifier = modifier.fillMaxWidth()) {
        BiliStatusDot(label = "正在同步账号状态", tone = BiliStatusTone.ACCENT)
    }
}

@Composable
internal fun MeLibrarySearchField(
    value: String,
    onValueChange: (String) -> Unit,
    placeholder: String,
    clearContentDescription: String,
    inputTestTag: String,
    clearTestTag: String,
    modifier: Modifier = Modifier
) {
    val colors = BiliScriptTheme.colors
    OutlinedTextField(
        value = value,
        onValueChange = onValueChange,
        modifier = modifier
            .fillMaxWidth()
            .testTag(inputTestTag),
        singleLine = true,
        textStyle = MaterialTheme.typography.bodyMedium.copy(color = colors.textPrimary),
        placeholder = {
            Text(
                text = placeholder,
                style = MaterialTheme.typography.bodyMedium,
                color = colors.textFaint,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
        },
        leadingIcon = {
            Icon(
                imageVector = Icons.Rounded.Search,
                contentDescription = null,
                tint = colors.textFaint,
                modifier = Modifier.size(20.dp)
            )
        },
        trailingIcon = if (value.isNotEmpty()) {
            {
                BiliTouchIconButton(
                    onClick = { onValueChange("") },
                    contentDescription = clearContentDescription,
                    tint = colors.textSecondary,
                    modifier = Modifier.testTag(clearTestTag)
                ) {
                    Icon(
                        imageVector = Icons.Rounded.Close,
                        contentDescription = null,
                        modifier = Modifier.size(18.dp)
                    )
                }
            }
        } else {
            null
        },
        shape = RoundedCornerShape(BiliScriptRadius.md),
        colors = OutlinedTextFieldDefaults.colors(
            focusedContainerColor = colors.card,
            unfocusedContainerColor = colors.card,
            focusedBorderColor = colors.accent,
            unfocusedBorderColor = colors.border,
            cursorColor = colors.accent
        )
    )
}

@Composable
internal fun MeLibraryVideoCardRow(
    title: String,
    author: String,
    durationSec: Int,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    subtitleMeta: String? = null
) {
    val colors = BiliScriptTheme.colors
    BiliSurfaceCard(
        onClick = onClick,
        modifier = modifier.fillMaxWidth(),
        contentPadding = PaddingValues(0.dp)
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 56.dp)
                .padding(horizontal = BiliScriptSpacing.lg, vertical = BiliScriptSpacing.md),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.md)
        ) {
            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.xs)
            ) {
                Text(
                    text = title,
                    style = MaterialTheme.typography.titleMedium,
                    color = colors.textPrimary,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis
                )
                if (author.isNotBlank() || durationSec > 0) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.md)
                    ) {
                        if (author.isNotBlank()) {
                            Text(
                                text = author,
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.textSecondary,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f, fill = false)
                            )
                        }
                        if (durationSec > 0) {
                            Text(
                                text = formatTimestampSeconds(durationSec.toDouble()),
                                style = tabularNumberStyle(MaterialTheme.typography.bodySmall),
                                color = colors.textFaint
                            )
                        }
                    }
                }
                if (!subtitleMeta.isNullOrBlank()) {
                    Text(
                        text = subtitleMeta,
                        style = tabularNumberStyle(MaterialTheme.typography.bodySmall),
                        color = colors.textFaint,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                }
            }
            Icon(
                imageVector = Icons.AutoMirrored.Rounded.KeyboardArrowRight,
                contentDescription = null,
                tint = colors.textFaint,
                modifier = Modifier.size(20.dp)
            )
        }
    }
}

@Composable
internal fun MeLibraryErrorBanner(
    message: String,
    onRetry: () -> Unit,
    modifier: Modifier = Modifier,
    errorTestTag: String? = null
) {
    val colors = BiliScriptTheme.colors
    Column(
        modifier = modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(BiliScriptRadius.md))
            .background(colors.dangerSoft)
            .padding(BiliScriptSpacing.md),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.sm)
    ) {
        Text(
            text = message,
            style = MaterialTheme.typography.bodyMedium,
            color = colors.danger,
            modifier = if (errorTestTag != null) Modifier.testTag(errorTestTag) else Modifier
        )
        BiliSecondaryButton(
            text = "重试",
            onClick = onRetry
        )
    }
}

@Composable
internal fun MeLibraryLoadingIndicator(
    modifier: Modifier = Modifier
) {
    val colors = BiliScriptTheme.colors
    Box(
        modifier = modifier
            .fillMaxWidth()
            .padding(vertical = BiliScriptSpacing.xl),
        contentAlignment = Alignment.Center
    ) {
        CircularProgressIndicator(
            modifier = Modifier.size(22.dp),
            strokeWidth = 2.dp,
            color = colors.accent
        )
    }
}

@Composable
internal fun MeLibraryEmptyCard(
    message: String,
    modifier: Modifier = Modifier
) {
    val colors = BiliScriptTheme.colors
    BiliSurfaceCard(modifier = modifier.fillMaxWidth()) {
        Text(
            text = message,
            style = MaterialTheme.typography.bodyMedium,
            color = colors.textSecondary
        )
    }
}

@Composable
internal fun MeLibraryLoadMoreFooter(
    statusLabel: String,
    hasMore: Boolean,
    loadingMore: Boolean,
    onLoadMore: () -> Unit,
    modifier: Modifier = Modifier,
    indicatorTestTag: String? = null,
    loadMoreTestTag: String? = null
) {
    val colors = BiliScriptTheme.colors
    Row(
        modifier = modifier
            .fillMaxWidth()
            .padding(vertical = BiliScriptSpacing.xs),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween
    ) {
        Text(
            text = statusLabel,
            style = tabularNumberStyle(MaterialTheme.typography.bodySmall),
            color = colors.textFaint,
            modifier = if (indicatorTestTag != null) Modifier.testTag(indicatorTestTag) else Modifier
        )
        if (hasMore) {
            BiliSecondaryButton(
                text = "加载更多",
                onClick = onLoadMore,
                busy = loadingMore,
                modifier = if (loadMoreTestTag != null) Modifier.testTag(loadMoreTestTag) else Modifier
            )
        }
    }
}
