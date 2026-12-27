package com.biliscript.android.ui.settings

import com.biliscript.mobile.settings.SettingsOption
import com.biliscript.mobile.settings.AddQuickSettingsTileButton
import com.biliscript.mobile.settings.SettingsGroupCard
import com.biliscript.mobile.settings.SettingsPickerRow
import android.os.Build
import androidx.activity.compose.LocalActivity
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import com.biliscript.android.LiveCaptionActivity
import com.biliscript.android.LiveCaptionTileService
import com.biliscript.android.model.MobileSettings
import com.biliscript.android.model.ProviderItem
import com.biliscript.android.probeLiveCaption
import com.biliscript.mobile.theme.BiliConfirmDialog
import com.biliscript.mobile.theme.BiliPrimaryButton
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliSecondaryButton
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.net.URI

@Composable
internal fun LiveCaptionSettings(
    settings: MobileSettings,
    providers: List<ProviderItem>,
    presets: List<ProviderItem>,
    onUpdateSettings: (JSONObject) -> Unit
) {
    val context = LocalContext.current
    val activity = LocalActivity.current
    val available = providers.filter { it.enabled && it.streamingProtocol.isNotBlank() }.map { row ->
        // 批量转写预设名称中的免费额度不适用于实时识别。
        val preset = presets.find { it.id == row.presetId }
        if (row.name == preset?.name) row.copy(name = row.name.substringBefore('（')) else row
    }
    val selected = available.find { it.id == settings.liveCaptionPlatformId }
    val confirmed = selected != null && selected.id == settings.liveCaptionCloudConfirmedProviderId
    var pending by remember(available) { mutableStateOf<ProviderItem?>(null) }
    var testing by remember(selected) { mutableStateOf(false) }
    var result by remember(selected) { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()

    fun save(id: String) {
        onUpdateSettings(JSONObject().put("liveCaptionPlatformId", id).put("liveCaptionCloudConfirmedProviderId", id))
    }

    SettingsGroupCard(title = "实时字幕") {
        SettingsPickerRow(
            title = "流式识别平台",
            options = listOf(SettingsOption("", "未选择")) + available.map {
                SettingsOption(it.id, it.name, it.streamingModel.ifBlank { it.streamingProtocol })
            },
            selected = selected?.id.orEmpty(),
            enabled = available.isNotEmpty() && !testing,
            valueBelowTitle = selected?.name ?: "未选择",
            subtitle = if (available.isEmpty()) "请在上方添加并启用腾讯云、阿里云百炼或自定义流式端点。" else null,
            onSelect = { id ->
                if (id.isEmpty()) save("") else if (id != selected?.id || !confirmed) pending = available.find { it.id == id }
            },
            testTag = "settings_live_caption_picker",
            searchKey = "liveCaption.platform"
        )
        if (selected?.streamingIssue != null) {
            Text(selected.streamingIssue, style = MaterialTheme.typography.bodySmall)
        } else if (selected != null) {
            Spacer(Modifier.height(BiliScriptSpacing.item))
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)) {
                BiliPrimaryButton(
                    text = if (confirmed) "开启实时字幕" else "确认上传与计费",
                    onClick = {
                        if (confirmed) context.startActivity(LiveCaptionActivity.intent(context))
                        else pending = selected
                    },
                    enabled = !testing,
                    modifier = Modifier.weight(1f).testTag("live_caption_start")
                )
                BiliSecondaryButton(
                    text = "测试连接",
                    busy = testing,
                    enabled = !testing,
                    modifier = Modifier.testTag("live_caption_probe"),
                    onClick = {
                        testing = true
                        result = null
                        scope.launch {
                            try {
                                probeLiveCaption(context, selected.id)
                                result = "连接成功，未发送音频。"
                            } catch (e: CancellationException) {
                                throw e
                            } catch (e: Exception) {
                                result = e.message ?: "连接失败，请检查网络和平台配置。"
                            } finally {
                                testing = false
                            }
                        }
                    }
                )
            }
            result?.let { Text(it, style = MaterialTheme.typography.bodySmall) }
        }
        Spacer(Modifier.height(BiliScriptSpacing.related))
        if (Build.VERSION.SDK_INT >= 33 && activity != null) {
            AddQuickSettingsTileButton(onClick = { LiveCaptionTileService.add(activity) })
        } else {
            Text(
                text = "下拉系统快捷设置，点「编辑」添加实时字幕。",
                color = BiliScriptTheme.colors.textSecondary,
                style = MaterialTheme.typography.bodySmall
            )
        }
    }

    pending?.let { provider ->
        val host = runCatching { URI(provider.streamingUrl).host }.getOrNull()
        val destination = listOfNotNull(provider.name, host).joinToString(" · ")
        BiliConfirmDialog(
            title = "使用「${provider.name}」识别实时字幕？",
            message = "开启后，B 站播放音频将持续上传至 $destination。平台可能按使用时长收费，请先核对可用额度和价格。",
            confirmLabel = "确认选择",
            onConfirm = {
                save(provider.id)
                pending = null
            },
            onDismiss = { pending = null }
        )
    }
}
