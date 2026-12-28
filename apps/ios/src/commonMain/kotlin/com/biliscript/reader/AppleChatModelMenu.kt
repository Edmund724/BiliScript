package com.biliscript.reader

import androidx.compose.runtime.*
import com.biliscript.mobile.chat.*
import com.biliscript.mobile.settings.ProviderItem
import com.biliscript.mobile.theme.BiliConfirmDialog
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.*

internal class AppleChatChoices(val vault: ModelVault, val onChanged: () -> Unit)
internal val LocalAppleChatChoices = staticCompositionLocalOf<AppleChatChoices?> { null }

@Serializable
private data class ModelMenu(val providers: List<ProviderItem>, val thinking: ThinkingView)

private val menuJson = Json { ignoreUnknownKeys = true }

internal suspend fun CoreReader.chatModelPicker(active: ChatModel): ChatModelPicker {
    val input = buildJsonObject {
        put("providers", active.menuProviders)
        putJsonObject("selection") {
            put("presetId", active.presetId)
            put("baseUrl", active.baseUrl)
            put("model", active.name)
            put("level", active.thinkingLevel ?: "default")
        }
    }
    // listProviders 统一裁决模型可用性和显示名。只在当前串行调用中投影目录，保留会话原有配置。
    val encoded = evaluateWorker(input, """
        const {storage,settings} = biliscriptCore;
        const before = await storage.get("local", "androidConfig");
        try {
            await storage.set("local", "androidConfig", {...before, ai:input.providers});
            const providers = await settings.listProviders("ai");
            const thinking = await settings.getThinkingView(input.selection);
            return JSON.stringify({providers,thinking});
        } finally {
            if (before === undefined) await storage.remove("local", "androidConfig");
            else await storage.set("local", "androidConfig", before);
        }
    """)
    val menu = menuJson.decodeFromString<ModelMenu>(encoded)
    val choices = menu.providers.filter { it.chatAvailable }.flatMap { row ->
        row.models.map { ChatModelChoice(row, it) }
    }
    val selected = choices.firstOrNull { it.providerId == active.providerId && it.model == active.name }
    return ChatModelPicker(choices, selected, menu.thinking.takeIf { selected != null }, active.thinkingLevel != null)
}

@Composable
internal fun AppleChatModelMenu(
    reader: CoreReader, model: ChatModel, busy: Boolean, onManageModels: () -> Unit
) {
    val host = LocalAppleChatChoices.current
    if (host == null) {
        ChatModelSelector(label = model.name, busy = busy, onClick = onManageModels)
        return
    }
    var picker by remember(reader, model) { mutableStateOf<ChatModelPicker?>(null) }
    var failed by remember { mutableStateOf(false) }
    LaunchedEffect(reader, model) {
        picker = try {
            reader.chatModelPicker(model)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            ChatModelPicker(emptyList(), null, null, false, "无法读取模型")
        }
    }
    fun choose(id: String, name: String, level: String?) {
        if (busy || (id == model.providerId && name == model.name && level == model.thinkingLevel)) return
        failed = !host.vault.selectChatChoice(id, name, level)
        host.onChanged()
    }
    val menu = picker
    if (menu == null) {
        ChatModelSelector(label = model.name, busy = true, onClick = onManageModels)
    } else {
        ChatModelMenu(
            picker = menu, busy = busy,
            onModelSelect = { choose(it.providerId, it.model, model.thinkingLevel) },
            onThinkingLevelChange = { choose(model.providerId, model.name, it) },
            onManageModels = onManageModels
        )
    }
    if (failed) {
        BiliConfirmDialog(
            title = "未能保存模型选择", message = "平台配置已更新或钥匙串不可用，请解锁设备后重新选择。",
            confirmLabel = "管理模型", onConfirm = { failed = false; onManageModels() }, onDismiss = { failed = false }
        )
    }
}
