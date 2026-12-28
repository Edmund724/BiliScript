package com.biliscript.mobile.me

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.navigation.LocalBottomOverlayPadding
import com.biliscript.mobile.theme.BiliDangerButton
import com.biliscript.mobile.theme.BiliPrimaryButton
import com.biliscript.mobile.theme.BiliScriptRadius
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliSecondaryButton
import com.biliscript.mobile.theme.BiliSectionHeader
import com.biliscript.mobile.theme.BiliStatusDot
import com.biliscript.mobile.theme.BiliStatusTone
import com.biliscript.mobile.theme.BiliSubpageScaffold
import com.biliscript.mobile.theme.BiliSurfaceCard
import com.biliscript.mobile.theme.BiliTouchIconButton
import com.biliscript.mobile.theme.ReaderIcons
import com.biliscript.mobile.theme.biliVerticalScroll
import com.biliscript.mobile.theme.codeTextStyle

@Composable
internal fun BiliLoginPage(
    accountState: AuthAccountState,
    qrState: QrLoginUiState,
    onBack: () -> Unit,
    onRefreshQr: () -> Unit,
    onOpenRiskVerify: (verifyUrl: String?) -> Unit,
    onOpenOfficialWebLogin: () -> Unit,
    onOpenManualCookie: () -> Unit,
    onRequestLogout: () -> Unit,
    webSubtitle: String,
    manualSubtitle: String,
    qrHint: String?,
    avatar: ImageBitmap? = null,
    actionNotice: String? = null,
    actionIsError: Boolean = false,
    webLoginBusy: Boolean = false,
    riskHost: String? = null,
    clientActions: (@Composable (QrLoginUiState.Ready) -> Unit)? = null
) {
    val colors = BiliScriptTheme.colors
    val scrollState = rememberScrollState()
    val isScrolled by remember(scrollState) {
        derivedStateOf { scrollState.value > 0 }
    }

    BiliSubpageScaffold(
        title = "登录 B 站账号",
        isScrolled = isScrolled,
        modifier = Modifier.testTag("auth_login_screen"),
        onBack = onBack,
        backButtonTestTag = "auth_back_button"
    ) { topOverlayPadding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .biliVerticalScroll(scrollState)
                .navigationBarsPadding()
                .padding(
                    start = BiliScriptTheme.pageGutter,
                    end = BiliScriptTheme.pageGutter,
                    top = topOverlayPadding + BiliScriptSpacing.group,
                    bottom = LocalBottomOverlayPadding.current + BiliScriptSpacing.group
                ),
            verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.group)
        ) {
            if (accountState is AuthAccountState.Authenticated) {
                BiliSurfaceCard(
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("auth_already_logged_in_card")
                ) {
                    AccountIdentity(accountState, avatar = avatar)
                    Spacer(modifier = Modifier.height(BiliScriptSpacing.group))
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
                    ) {
                        BiliPrimaryButton(
                            text = "返回",
                            onClick = onBack,
                            modifier = Modifier.weight(1f)
                        )
                        BiliDangerButton(
                            text = "退出登录",
                            onClick = onRequestLogout,
                            modifier = Modifier
                                .weight(1f)
                                .testTag("auth_screen_logout_button")
                        )
                    }
                }
            } else {
                BiliSurfaceCard(modifier = Modifier.fillMaxWidth()) {
                    BiliSectionHeader(
                        title = if (clientActions != null) "客户端确认与扫码登录" else "扫码登录",
                        trailing = {
                            BiliTouchIconButton(
                                onClick = onRefreshQr,
                                contentDescription = "刷新二维码",
                                tint = colors.textSecondary,
                                modifier = Modifier.testTag("auth_refresh_qr_icon")
                            ) {
                                Icon(
                                    imageVector = ReaderIcons.refresh,
                                    contentDescription = null,
                                    modifier = Modifier.size(20.dp)
                                )
                            }
                        }
                    )
                    Spacer(modifier = Modifier.height(BiliScriptSpacing.item))

                    when (qrState) {
                        QrLoginUiState.Loading -> {
                            Box(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .height(212.dp),
                                contentAlignment = Alignment.Center
                            ) {
                                Column(
                                    horizontalAlignment = Alignment.CenterHorizontally,
                                    verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
                                ) {
                                    CircularProgressIndicator(
                                        modifier = Modifier.size(24.dp),
                                        strokeWidth = 2.dp,
                                        color = colors.accent
                                    )
                                    BiliStatusDot(label = "正在生成二维码", tone = BiliStatusTone.ACCENT)
                                }
                            }
                        }

                        is QrLoginUiState.Ready -> {
                            Column(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalAlignment = Alignment.CenterHorizontally
                            ) {
                                Box(
                                    modifier = Modifier
                                        .size(204.dp)
                                        .clip(RoundedCornerShape(BiliScriptRadius.md))
                                        .background(Color.White)
                                        .padding(BiliScriptSpacing.related)
                                        .testTag("auth_qr_image_box"),
                                    contentAlignment = Alignment.Center
                                ) {
                                    Image(
                                        bitmap = qrState.bitmap,
                                        contentDescription = "B 站登录二维码",
                                        modifier = Modifier.fillMaxSize()
                                    )
                                }
                                Spacer(modifier = Modifier.height(BiliScriptSpacing.item))
                                if (qrState.scanned) {
                                    BiliStatusDot(
                                        label = "已扫码，请在 B 站客户端点确认",
                                        tone = BiliStatusTone.SUCCESS
                                    )
                                } else {
                                    BiliStatusDot(
                                        label = if (clientActions != null) "等待客户端确认或扫码" else "等待扫码",
                                        tone = BiliStatusTone.ACCENT
                                    )
                                }
                                if (qrHint != null) {
                                    Spacer(modifier = Modifier.height(BiliScriptSpacing.related))
                                    Text(
                                        text = "当前环境无法访问本机 B 站客户端（如鸿蒙卓易通容器）。请用另一台设备的 B 站扫描上方二维码，或选择下方「官方网页登录」。",
                                        style = MaterialTheme.typography.bodySmall,
                                        color = colors.textSecondary,
                                        modifier = Modifier.testTag("auth_bili_client_unavailable_hint")
                                    )
                                }
                            }

                            clientActions?.invoke(qrState)
                        }

                        QrLoginUiState.Expired -> {
                            Column(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .testTag("auth_qr_expired_box"),
                                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)
                            ) {
                                BiliStatusDot(label = "二维码已过期", tone = BiliStatusTone.WARN)
                                BiliPrimaryButton(
                                    text = "刷新二维码",
                                    onClick = onRefreshQr,
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .testTag("auth_qr_expired_refresh_button")
                                )
                            }
                        }

                        is QrLoginUiState.RiskVerification -> {
                            Column(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clip(RoundedCornerShape(BiliScriptRadius.md))
                                    .background(colors.warnSoft)
                                    .padding(BiliScriptSpacing.item)
                                    .testTag("auth_risk_verification_banner"),
                                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
                            ) {
                                BiliStatusDot(label = "需要安全验证", tone = BiliStatusTone.WARN)
                                Text(
                                    text = qrState.message,
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = colors.textPrimary
                                )
                                if (!riskHost.isNullOrBlank()) {
                                    Text(
                                        text = riskHost,
                                        style = codeTextStyle(MaterialTheme.typography.bodySmall),
                                        color = colors.textSecondary,
                                        maxLines = 2,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.testTag("auth_risk_verify_url")
                                    )
                                }
                                FlowRow(
                                    modifier = Modifier.fillMaxWidth(),
                                    verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related),
                                    horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
                                ) {
                                    BiliPrimaryButton(
                                        text = "前往安全验证",
                                        onClick = { onOpenRiskVerify(qrState.verifyUrl) },
                                        leadingIcon = {
                                            Icon(
                                                imageVector = ReaderIcons.openInNew,
                                                contentDescription = null,
                                                modifier = Modifier.size(16.dp)
                                            )
                                        },
                                        modifier = Modifier
                                            .weight(1f).width(IntrinsicSize.Max)
                                            .testTag("auth_risk_verify_action")
                                    )
                                    BiliSecondaryButton(
                                        text = "刷新二维码",
                                        onClick = onRefreshQr,
                                        modifier = Modifier.weight(1f).width(IntrinsicSize.Max)
                                    )
                                }
                            }
                        }

                        is QrLoginUiState.Error -> {
                            Column(
                                modifier = Modifier.fillMaxWidth(),
                                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)
                            ) {
                                BiliStatusDot(label = qrState.message, tone = BiliStatusTone.DANGER)
                                BiliSecondaryButton(
                                    text = "重新获取二维码",
                                    onClick = onRefreshQr,
                                    modifier = Modifier.fillMaxWidth()
                                )
                            }
                        }
                    }

                    if (!actionNotice.isNullOrBlank()) {
                        Spacer(modifier = Modifier.height(BiliScriptSpacing.item))
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(BiliScriptRadius.sm))
                                .background(if (actionIsError) colors.dangerSoft else colors.surface2)
                                .padding(horizontal = BiliScriptSpacing.item, vertical = BiliScriptSpacing.related)
                                .testTag("auth_action_notice")
                        ) {
                            Text(
                                text = actionNotice,
                                style = MaterialTheme.typography.bodySmall,
                                color = if (actionIsError) colors.danger else colors.textSecondary
                            )
                        }
                    }
                }

                BiliSectionHeader(title = "其他登录方式")
                BiliSurfaceCard(
                    modifier = Modifier.fillMaxWidth(),
                    contentPadding = PaddingValues(0.dp)
                ) {
                    AuthFallbackRow(
                        title = "官方网页登录",
                        subtitle = webSubtitle,
                        icon = {
                            Icon(
                                imageVector = ReaderIcons.language,
                                contentDescription = null,
                                tint = colors.accent,
                                modifier = Modifier.size(20.dp)
                            )
                        },
                        busy = webLoginBusy,
                        onClick = onOpenOfficialWebLogin,
                        modifier = Modifier.testTag("auth_official_web_login_button")
                    )
                    HorizontalDivider(
                        color = colors.border,
                        thickness = 1.dp,
                        modifier = Modifier.padding(horizontal = BiliScriptSpacing.group)
                    )
                    AuthFallbackRow(
                        title = "手动粘贴 Cookie",
                        subtitle = manualSubtitle,
                        icon = {
                            Icon(
                                imageVector = ReaderIcons.code,
                                contentDescription = null,
                                tint = colors.accent,
                                modifier = Modifier.size(20.dp)
                            )
                        },
                        busy = false,
                        onClick = onOpenManualCookie,
                        modifier = Modifier.testTag("auth_manual_cookie_button")
                    )
                }
            }
        }
    }
}

@Composable
private fun AuthFallbackRow(
    title: String,
    subtitle: String,
    icon: @Composable () -> Unit,
    busy: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    val colors = BiliScriptTheme.colors
    Row(
        modifier = modifier
            .fillMaxWidth()
            .heightIn(min = 56.dp)
            .clickable(enabled = !busy, role = Role.Button, onClick = onClick)
            .padding(horizontal = BiliScriptSpacing.group, vertical = BiliScriptSpacing.item),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)
    ) {
        icon()
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = title,
                style = MaterialTheme.typography.titleMedium,
                color = colors.textPrimary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
            Spacer(modifier = Modifier.height(BiliScriptSpacing.detail))
            Text(
                text = subtitle,
                style = MaterialTheme.typography.bodySmall,
                color = colors.textSecondary
            )
        }
        if (busy) {
            CircularProgressIndicator(
                modifier = Modifier.size(18.dp),
                strokeWidth = 2.dp,
                color = colors.accent
            )
        } else {
            Icon(
                imageVector = ReaderIcons.keyboardArrowRight,
                contentDescription = null,
                tint = colors.textFaint,
                modifier = Modifier.size(20.dp)
            )
        }
    }
}

@Composable
internal fun ManualCookieDialog(
    instructions: String,
    canSubmit: Boolean,
    submitting: Boolean,
    errorMessage: String?,
    onSubmit: () -> Unit,
    onDismiss: () -> Unit,
    fields: @Composable () -> Unit
) {
    val colors = BiliScriptTheme.colors
    AlertDialog(
        onDismissRequest = onDismiss,
        modifier = Modifier.imePadding().testTag("auth_manual_cookie_dialog"),
        shape = RoundedCornerShape(BiliScriptRadius.xl),
        containerColor = colors.elevated,
        titleContentColor = colors.textPrimary,
        textContentColor = colors.textSecondary,
        tonalElevation = 0.dp,
        title = {
            Text(
                text = "手动粘贴 Cookie",
                style = MaterialTheme.typography.titleLarge,
                color = colors.textPrimary
            )
        },
        text = {
            Column(
                modifier = Modifier.biliVerticalScroll(),
                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
            ) {
                Text(
                    text = instructions,
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.textSecondary
                )
                fields()
                if (!errorMessage.isNullOrBlank()) {
                    Text(
                        text = errorMessage,
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.danger,
                        modifier = Modifier.testTag("auth_manual_cookie_error")
                    )
                }
            }
        },
        confirmButton = {
            BiliPrimaryButton(
                text = "验证并保存",
                onClick = onSubmit,
                enabled = canSubmit && !submitting,
                busy = submitting,
                modifier = Modifier.testTag("auth_manual_cookie_submit")
            )
        },
        dismissButton = {
            BiliSecondaryButton(
                text = "取消",
                onClick = onDismiss,
                enabled = !submitting
            )
        }
    )
}
