package com.biliscript.android.ui.navigation

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.automirrored.rounded.KeyboardArrowRight
import androidx.compose.material.icons.rounded.BookmarkBorder
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.Settings
import androidx.compose.material.icons.rounded.WatchLater
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.biliscript.android.model.AuthAccountState
import com.biliscript.android.model.ProviderFamily
import com.biliscript.android.model.ReaderPalette
import com.biliscript.android.model.ReaderThemeMode
import com.biliscript.android.model.SubtitleCue
import com.biliscript.android.openPlayer
import com.biliscript.android.playbackUri
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.theme.BiliPrimaryButton
import com.biliscript.android.ui.theme.BiliScriptRadius
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliScriptTouchMin
import com.biliscript.android.ui.theme.BiliSecondaryButton
import com.biliscript.android.ui.theme.BiliSectionHeader
import com.biliscript.android.ui.theme.BiliSegmentOption
import com.biliscript.android.ui.theme.BiliSegmentedControl
import com.biliscript.android.ui.theme.BiliStatusDot
import com.biliscript.android.ui.theme.BiliStatusTone
import com.biliscript.android.ui.theme.BiliSurfaceCard
import com.biliscript.android.ui.theme.BiliTouchIconButton
import com.biliscript.android.ui.theme.tabularNumberStyle
import kotlinx.coroutines.launch
import org.json.JSONObject
import kotlin.math.floor

internal data class ConversationPreviewMessage(
    val role: String,
    val content: String
)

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

private fun parseConversationMessages(json: JSONObject?): List<ConversationPreviewMessage> {
    val array = json?.optJSONArray("messages") ?: return emptyList()
    return buildList(array.length()) {
        for (index in 0 until array.length()) {
            val item = array.optJSONObject(index) ?: continue
            val content = item.optString("content").trim()
            if (content.isNotEmpty()) {
                add(
                    ConversationPreviewMessage(
                        role = item.optString("role", "assistant"),
                        content = content
                    )
                )
            }
        }
    }
}

@Composable
internal fun DefaultReaderScreen(
    route: ReaderRoute,
    store: ReaderStore,
    onBack: () -> Unit,
    onOpenSettings: (initialGroup: String) -> Unit,
    @Suppress("UNUSED_PARAMETER") onOpenAuthLogin: () -> Unit
) {
    val colors = BiliScriptTheme.colors
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val snapshot by store.snapshot.collectAsState()

    var loadingVideo by remember(route.input, route.clipKey) { mutableStateOf(false) }
    var loadError by remember(route.input, route.clipKey) { mutableStateOf<String?>(null) }
    var playerError by remember { mutableStateOf<String?>(null) }
    var subtitleLoading by remember { mutableStateOf(false) }
    var loadedSubtitles by remember(snapshot?.clipKey) { mutableStateOf<List<SubtitleCue>>(emptyList()) }
    var conversationMessages by remember(route.conversationId, snapshot?.clipKey) {
        mutableStateOf<List<ConversationPreviewMessage>>(emptyList())
    }

    val matchedSnapshot = snapshot?.takeIf { current ->
        route.clipKey.isBlank() || current.clipKey == route.clipKey
    }

    LaunchedEffect(route.input, route.clipKey) {
        if (matchedSnapshot != null || route.input.isBlank()) return@LaunchedEffect
        loadingVideo = true
        loadError = null
        store.openVideo(route.input).onFailure { error ->
            loadError = error.message?.takeIf { it.isNotBlank() } ?: "视频信息加载失败，请检查网络或链接后重试。"
        }
        loadingVideo = false
    }

    LaunchedEffect(matchedSnapshot?.clipKey) {
        val current = matchedSnapshot ?: return@LaunchedEffect
        if (current.clip.subtitleBody.isNotEmpty()) {
            loadedSubtitles = current.clip.subtitleBody
            return@LaunchedEffect
        }
        if (current.clip.subtitleTracks.isEmpty()) return@LaunchedEffect
        subtitleLoading = true
        store.loadSubtitles(current.clipKey, current.clip.selectedSubtitleId)
            .onSuccess { raw ->
                val body = runCatching { JSONObject(raw).optJSONArray("body") }.getOrNull()
                loadedSubtitles = SubtitleCue.listFromJsonArray(body)
            }
        subtitleLoading = false
    }

    LaunchedEffect(matchedSnapshot?.clipKey, route.conversationId) {
        if (matchedSnapshot == null || route.conversationId.isBlank()) return@LaunchedEffect
        store.loadConversation(route.conversationId).onSuccess { json ->
            conversationMessages = parseConversationMessages(json)
        }
    }

    val activeClip = matchedSnapshot?.clip
    val displayCues = activeClip?.subtitleBody?.takeIf { it.isNotEmpty() } ?: loadedSubtitles

    fun jumpToBilibili(seconds: Double?) {
        playerError = null
        val clip = activeClip ?: return
        val uri = playbackUri(clip.rawClipJson, seconds)
        if (uri == null) {
            playerError = "当前视频缺少有效播放定位信息，无法跳转 B 站客户端。"
            return
        }
        val activity = context.findActivity()
        if (activity == null || !activity.openPlayer(uri)) {
            playerError = "未检测到可用的 B 站客户端，请安装或更新后重试。"
        }
    }

    Surface(
        modifier = Modifier
            .fillMaxSize()
            .testTag("reader_screen"),
        color = colors.canvas
    ) {
        Column(modifier = Modifier.fillMaxSize()) {
            Surface(
                color = colors.card,
                tonalElevation = 0.dp,
                shadowElevation = 0.dp
            ) {
                Column(modifier = Modifier.statusBarsPadding()) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = BiliScriptSpacing.sm, vertical = BiliScriptSpacing.xs),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        BiliTouchIconButton(
                            onClick = onBack,
                            contentDescription = "返回"
                        ) {
                            Icon(
                                imageVector = Icons.AutoMirrored.Rounded.ArrowBack,
                                contentDescription = null
                            )
                        }
                        Spacer(modifier = Modifier.width(BiliScriptSpacing.xs))
                        Text(
                            text = activeClip?.title?.ifBlank { "加载中..." }
                                ?: if (loadingVideo) "加载中..." else "阅读器",
                            style = MaterialTheme.typography.titleLarge,
                            color = colors.textPrimary,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier
                                .weight(1f)
                                .testTag("reader_title")
                        )
                        BiliTouchIconButton(
                            onClick = { onOpenSettings("appearance") },
                            contentDescription = "设置"
                        ) {
                            Icon(
                                imageVector = Icons.Rounded.Settings,
                                contentDescription = null
                            )
                        }
                    }
                    HorizontalDivider(color = colors.border, thickness = 1.dp)
                }
            }

            if (loadingVideo && activeClip == null) {
                Box(
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxWidth(),
                    contentAlignment = Alignment.Center
                ) {
                    Column(
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.md)
                    ) {
                        CircularProgressIndicator(
                            modifier = Modifier.size(24.dp),
                            strokeWidth = 2.dp,
                            color = colors.accent
                        )
                        Text(
                            text = "正在加载视频信息...",
                            style = MaterialTheme.typography.bodyMedium,
                            color = colors.textSecondary
                        )
                    }
                }
            } else if (loadError != null && activeClip == null) {
                Box(
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxWidth()
                        .padding(BiliScriptSpacing.lg),
                    contentAlignment = Alignment.Center
                ) {
                    BiliSurfaceCard(modifier = Modifier.fillMaxWidth()) {
                        Text(
                            text = loadError ?: "视频加载失败。",
                            style = MaterialTheme.typography.bodyMedium,
                            color = colors.danger
                        )
                        if (route.input.isNotBlank()) {
                            Spacer(modifier = Modifier.height(BiliScriptSpacing.md))
                            BiliPrimaryButton(
                                text = "重新加载",
                                onClick = {
                                    scope.launch {
                                        loadingVideo = true
                                        loadError = null
                                        store.openVideo(route.input).onFailure { error ->
                                            loadError = error.message ?: "视频加载失败，请重试。"
                                        }
                                        loadingVideo = false
                                    }
                                }
                            )
                        }
                    }
                }
            } else if (activeClip != null) {
                LazyColumn(
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxWidth()
                        .navigationBarsPadding(),
                    contentPadding = PaddingValues(BiliScriptSpacing.lg),
                    verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.md)
                ) {
                    item(key = "video_meta") {
                        BiliSurfaceCard(modifier = Modifier.fillMaxWidth()) {
                            Text(
                                text = activeClip.title.ifBlank { activeClip.bvid },
                                style = MaterialTheme.typography.headlineSmall,
                                color = colors.textPrimary
                            )
                            Spacer(modifier = Modifier.height(BiliScriptSpacing.xs))
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.md)
                            ) {
                                if (activeClip.author.isNotBlank()) {
                                    Text(
                                        text = activeClip.author,
                                        style = MaterialTheme.typography.bodySmall,
                                        color = colors.textSecondary,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.weight(1f, fill = false)
                                    )
                                }
                                if (activeClip.durationSec > 0.0) {
                                    Text(
                                        text = formatTimestampSeconds(activeClip.durationSec),
                                        style = tabularNumberStyle(MaterialTheme.typography.bodySmall),
                                        color = colors.textFaint
                                    )
                                }
                            }
                            Spacer(modifier = Modifier.height(BiliScriptSpacing.md))
                            val (statusLabel, statusTone) = when {
                                subtitleLoading -> "正在加载字幕" to BiliStatusTone.ACCENT
                                displayCues.isNotEmpty() -> "字幕就绪 · ${displayCues.size} 条" to BiliStatusTone.SUCCESS
                                activeClip.subtitleTracks.isNotEmpty() -> "检测到 ${activeClip.subtitleTracks.size} 条字幕轨" to BiliStatusTone.ACCENT
                                else -> (activeClip.noSubtitleReason ?: "暂无可用字幕") to BiliStatusTone.NEUTRAL
                            }
                            BiliStatusDot(label = statusLabel, tone = statusTone)
                            Spacer(modifier = Modifier.height(BiliScriptSpacing.md))
                            BiliPrimaryButton(
                                text = "在 B 站播放",
                                onClick = { jumpToBilibili(null) },
                                leadingIcon = {
                                    Icon(
                                        imageVector = Icons.Rounded.PlayArrow,
                                        contentDescription = null,
                                        modifier = Modifier.size(18.dp)
                                    )
                                }
                            )
                            if (playerError != null) {
                                Spacer(modifier = Modifier.height(BiliScriptSpacing.sm))
                                Text(
                                    text = playerError.orEmpty(),
                                    style = MaterialTheme.typography.bodySmall,
                                    color = colors.danger
                                )
                            }
                        }
                    }

                    if (conversationMessages.isNotEmpty()) {
                        item(key = "restored_chat") {
                            BiliSurfaceCard(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .testTag("reader_chat_messages")
                            ) {
                                BiliSectionHeader(title = "已恢复对话")
                                Spacer(modifier = Modifier.height(BiliScriptSpacing.sm))
                                conversationMessages.forEachIndexed { index, msg ->
                                    if (index > 0) {
                                        HorizontalDivider(
                                            color = colors.border,
                                            modifier = Modifier.padding(vertical = BiliScriptSpacing.sm)
                                        )
                                    }
                                    Text(
                                        text = if (msg.role == "user") "提问" else "回答",
                                        style = MaterialTheme.typography.labelMedium,
                                        color = colors.textSecondary
                                    )
                                    Spacer(modifier = Modifier.height(2.dp))
                                    Text(
                                        text = msg.content,
                                        style = MaterialTheme.typography.bodyMedium,
                                        color = colors.textPrimary
                                    )
                                }
                            }
                        }
                    }

                    item(key = "subtitle_header") {
                        BiliSectionHeader(
                            title = "字幕预览",
                            trailing = if (displayCues.isNotEmpty()) {
                                {
                                    Text(
                                        text = "${displayCues.size}",
                                        style = tabularNumberStyle(MaterialTheme.typography.bodySmall),
                                        color = colors.textFaint
                                    )
                                }
                            } else {
                                null
                            }
                        )
                    }

                    if (displayCues.isEmpty()) {
                        item(key = "subtitle_empty") {
                            BiliSurfaceCard(modifier = Modifier.fillMaxWidth()) {
                                Text(
                                    text = if (subtitleLoading) {
                                        "正在获取字幕内容..."
                                    } else {
                                        activeClip.noSubtitleReason ?: "该视频暂未提供字幕内容。"
                                    },
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = colors.textSecondary
                                )
                            }
                        }
                    } else {
                        items(
                            items = displayCues.take(80),
                            key = { cue -> "${cue.from}_${cue.to}_${cue.content.hashCode()}" }
                        ) { cue ->
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clip(RoundedCornerShape(BiliScriptRadius.md))
                                    .background(colors.card)
                                    .clickable { jumpToBilibili(cue.from) }
                                    .padding(horizontal = BiliScriptSpacing.md, vertical = BiliScriptSpacing.sm),
                                verticalAlignment = Alignment.Top,
                                horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.md)
                            ) {
                                Text(
                                    text = formatTimestampSeconds(cue.from),
                                    style = tabularNumberStyle(MaterialTheme.typography.bodySmall),
                                    color = colors.timeAccent,
                                    modifier = Modifier.padding(top = 2.dp)
                                )
                                Text(
                                    text = cue.content,
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = colors.textPrimary,
                                    modifier = Modifier.weight(1f)
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
internal fun DefaultSettingsScreen(
    @Suppress("UNUSED_PARAMETER") route: SettingsRoute,
    store: ReaderStore,
    onBack: () -> Unit,
    @Suppress("UNUSED_PARAMETER") onOpenProviderEditor: (family: String, providerId: String) -> Unit,
    onOpenAuthLogin: () -> Unit
) {
    val colors = BiliScriptTheme.colors
    val settings by store.settings.collectAsState()
    val scope = rememberCoroutineScope()

    Surface(
        modifier = Modifier
            .fillMaxSize()
            .testTag("settings_screen"),
        color = colors.canvas
    ) {
        Column(modifier = Modifier.fillMaxSize()) {
            Surface(
                color = colors.card,
                tonalElevation = 0.dp,
                shadowElevation = 0.dp
            ) {
                Column(modifier = Modifier.statusBarsPadding()) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = BiliScriptSpacing.sm, vertical = BiliScriptSpacing.xs),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        BiliTouchIconButton(
                            onClick = onBack,
                            contentDescription = "返回"
                        ) {
                            Icon(
                                imageVector = Icons.AutoMirrored.Rounded.ArrowBack,
                                contentDescription = null
                            )
                        }
                        Spacer(modifier = Modifier.width(BiliScriptSpacing.xs))
                        Text(
                            text = "设置",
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
                    .verticalScroll(rememberScrollState())
                    .navigationBarsPadding()
                    .padding(BiliScriptSpacing.lg),
                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.lg)
            ) {
                BiliSurfaceCard(modifier = Modifier.fillMaxWidth()) {
                    BiliSectionHeader(title = "外观与排版")
                    Spacer(modifier = Modifier.height(BiliScriptSpacing.md))
                    Text(
                        text = "明暗模式",
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.textSecondary
                    )
                    Spacer(modifier = Modifier.height(BiliScriptSpacing.xs))
                    BiliSegmentedControl(
                        options = listOf(
                            BiliSegmentOption(ReaderThemeMode.SYSTEM, "跟随系统"),
                            BiliSegmentOption(ReaderThemeMode.LIGHT, "浅色"),
                            BiliSegmentOption(ReaderThemeMode.DARK, "深色")
                        ),
                        selected = settings.readerTheme,
                        onSelect = { mode ->
                            scope.launch {
                                store.updateSettings(JSONObject().put("readerTheme", mode.wireValue))
                            }
                        }
                    )
                    Spacer(modifier = Modifier.height(BiliScriptSpacing.md))
                    Text(
                        text = "外观色板",
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.textSecondary
                    )
                    Spacer(modifier = Modifier.height(BiliScriptSpacing.xs))
                    BiliSegmentedControl(
                        options = listOf(
                            BiliSegmentOption(ReaderPalette.FLYME, "Flyme"),
                            BiliSegmentOption(ReaderPalette.EDITORIAL, "Editorial")
                        ),
                        selected = settings.readerPalette,
                        onSelect = { palette ->
                            scope.launch {
                                store.updateSettings(JSONObject().put("readerPalette", palette.wireValue))
                            }
                        }
                    )
                }

                FeatureSlots.settingsAccountSlot(store, onOpenAuthLogin)
            }
        }
    }
}

@Composable
internal fun DefaultProviderEditorScreen(
    route: ProviderEditorRoute,
    @Suppress("UNUSED_PARAMETER") store: ReaderStore,
    onBack: () -> Unit
) {
    val colors = BiliScriptTheme.colors
    val familyTitle = when (ProviderFamily.fromWire(route.family)) {
        ProviderFamily.AI -> "AI 平台配置"
        ProviderFamily.ASR -> "语音转写平台配置"
        ProviderFamily.SEARCH -> "搜索平台配置"
    }
    Surface(
        modifier = Modifier
            .fillMaxSize()
            .testTag("provider_editor_screen"),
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
                        BiliTouchIconButton(
                            onClick = onBack,
                            contentDescription = "返回"
                        ) {
                            Icon(
                                imageVector = Icons.AutoMirrored.Rounded.ArrowBack,
                                contentDescription = null
                            )
                        }
                        Spacer(modifier = Modifier.width(BiliScriptSpacing.xs))
                        Text(
                            text = familyTitle,
                            style = MaterialTheme.typography.titleLarge,
                            color = colors.textPrimary
                        )
                    }
                    HorizontalDivider(color = colors.border, thickness = 1.dp)
                }
            }
            Box(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth()
                    .navigationBarsPadding()
                    .padding(BiliScriptSpacing.lg),
                contentAlignment = Alignment.TopStart
            ) {
                BiliSurfaceCard(modifier = Modifier.fillMaxWidth()) {
                    Text(
                        text = "平台编辑器将在设置中心模块接入后可用。",
                        style = MaterialTheme.typography.bodyMedium,
                        color = colors.textSecondary
                    )
                }
            }
        }
    }
}

@Composable
internal fun DefaultAuthLoginScreen(
    @Suppress("UNUSED_PARAMETER") store: ReaderStore,
    onBack: () -> Unit
) {
    val colors = BiliScriptTheme.colors
    Surface(
        modifier = Modifier
            .fillMaxSize()
            .testTag("auth_login_screen"),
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
                        BiliTouchIconButton(
                            onClick = onBack,
                            contentDescription = "返回"
                        ) {
                            Icon(
                                imageVector = Icons.AutoMirrored.Rounded.ArrowBack,
                                contentDescription = null
                            )
                        }
                        Spacer(modifier = Modifier.width(BiliScriptSpacing.xs))
                        Text(
                            text = "B 站账号",
                            style = MaterialTheme.typography.titleLarge,
                            color = colors.textPrimary
                        )
                    }
                    HorizontalDivider(color = colors.border, thickness = 1.dp)
                }
            }
            Box(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth()
                    .navigationBarsPadding()
                    .padding(BiliScriptSpacing.lg),
                contentAlignment = Alignment.TopStart
            ) {
                BiliSurfaceCard(modifier = Modifier.fillMaxWidth()) {
                    Text(
                        text = "当前可通过主页「官方片单」入口在隔离网页中登录并选取视频。",
                        style = MaterialTheme.typography.bodyMedium,
                        color = colors.textSecondary
                    )
                }
            }
        }
    }
}

@Composable
internal fun DefaultOnboardingAccountSlot(
    store: ReaderStore,
    @Suppress("UNUSED_PARAMETER") onOpenAuthLogin: () -> Unit
) {
    val colors = BiliScriptTheme.colors
    val accountState by store.accountState.collectAsState()
    BiliSurfaceCard(modifier = Modifier.fillMaxWidth()) {
        BiliSectionHeader(title = "B 站账号")
        Spacer(modifier = Modifier.height(BiliScriptSpacing.sm))
        val (statusText, tone) = when (val state = accountState) {
            is AuthAccountState.Authenticated -> "已登录：${state.uname}" to BiliStatusTone.SUCCESS
            AuthAccountState.Refreshing -> "正在同步账号状态" to BiliStatusTone.ACCENT
            AuthAccountState.Anonymous -> "未登录 · 可直接使用公开视频与官方片单" to BiliStatusTone.NEUTRAL
        }
        BiliStatusDot(label = statusText, tone = tone)
        Spacer(modifier = Modifier.height(BiliScriptSpacing.sm))
        Text(
            text = "主页提供隔离网页片单入口，需要访问个人收藏或稍后再看时可按需登录。",
            style = MaterialTheme.typography.bodyMedium,
            color = colors.textSecondary
        )
    }
}

@Composable
internal fun DefaultSettingsAccountSlot(
    store: ReaderStore,
    onOpenAuthLogin: () -> Unit
) {
    val colors = BiliScriptTheme.colors
    val accountState by store.accountState.collectAsState()
    BiliSurfaceCard(modifier = Modifier.fillMaxWidth()) {
        BiliSectionHeader(title = "B 站账号")
        Spacer(modifier = Modifier.height(BiliScriptSpacing.sm))
        val (statusText, tone) = when (val state = accountState) {
            is AuthAccountState.Authenticated -> "已登录：${state.uname}" to BiliStatusTone.SUCCESS
            AuthAccountState.Refreshing -> "正在检查账号状态" to BiliStatusTone.ACCENT
            AuthAccountState.Anonymous -> "未登录" to BiliStatusTone.NEUTRAL
        }
        BiliStatusDot(label = statusText, tone = tone)
        Spacer(modifier = Modifier.height(BiliScriptSpacing.md))
        BiliSecondaryButton(
            text = "账号说明",
            onClick = onOpenAuthLogin
        )
        Spacer(modifier = Modifier.height(BiliScriptSpacing.xs))
        Text(
            text = "登录凭据与官方片单缓存彼此隔离。",
            style = MaterialTheme.typography.bodySmall,
            color = colors.textFaint
        )
    }
}

@Composable
internal fun DefaultHomePersonalLibrarySlot(
    @Suppress("UNUSED_PARAMETER") store: ReaderStore,
    @Suppress("UNUSED_PARAMETER") onOpenVideo: (input: String) -> Unit,
    onOpenOfficialLibrary: (page: String) -> Unit,
    @Suppress("UNUSED_PARAMETER") onOpenAuthLogin: () -> Unit
) {
    val colors = BiliScriptTheme.colors
    Column(verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.sm)) {
        BiliSectionHeader(title = "官方片单")
        BiliSurfaceCard(
            modifier = Modifier.fillMaxWidth(),
            contentPadding = PaddingValues(0.dp)
        ) {
            OfficialLibraryRow(
                title = "稍后再看",
                icon = {
                    Icon(
                        imageVector = Icons.Rounded.WatchLater,
                        contentDescription = null,
                        tint = colors.accent,
                        modifier = Modifier.size(20.dp)
                    )
                },
                onClick = { onOpenOfficialLibrary("watchlater") },
                modifier = Modifier.testTag("home_library_watchlater")
            )
            HorizontalDivider(
                color = colors.border,
                thickness = 1.dp,
                modifier = Modifier.padding(horizontal = BiliScriptSpacing.lg)
            )
            OfficialLibraryRow(
                title = "收藏与订阅",
                icon = {
                    Icon(
                        imageVector = Icons.Rounded.BookmarkBorder,
                        contentDescription = null,
                        tint = colors.accent,
                        modifier = Modifier.size(20.dp)
                    )
                },
                onClick = { onOpenOfficialLibrary("space") },
                modifier = Modifier.testTag("home_library_space")
            )
        }
    }
}

@Composable
private fun OfficialLibraryRow(
    title: String,
    icon: @Composable () -> Unit,
    onClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    val colors = BiliScriptTheme.colors
    Row(
        modifier = modifier
            .fillMaxWidth()
            .heightIn(min = BiliScriptTouchMin)
            .clickable(onClick = onClick)
            .padding(horizontal = BiliScriptSpacing.lg, vertical = BiliScriptSpacing.md),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.md)
    ) {
        icon()
        Text(
            text = title,
            style = MaterialTheme.typography.bodyLarge,
            color = colors.textPrimary,
            modifier = Modifier.weight(1f)
        )
        Icon(
            imageVector = Icons.AutoMirrored.Rounded.KeyboardArrowRight,
            contentDescription = null,
            tint = colors.textFaint,
            modifier = Modifier.size(20.dp)
        )
    }
}
