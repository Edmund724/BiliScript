@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class, kotlin.experimental.ExperimentalNativeApi::class)

package com.biliscript.harmony

import com.biliscript.mobile.core.buildChatModelPicker
import com.biliscript.mobile.settings.VideoOpenMode
import kotlinx.cinterop.COpaquePointer
import kotlinx.coroutines.*

private const val MODEL_REPLAY_DB = "model-replay.db"
private const val MODEL_ASSET_PREFIX = "replay.ai"

private const val ALPHA_URL = "https://alpha.replay.test/v1"
private const val BETA_URL = "https://beta.replay.test/v1"
private const val ALPHA_NEW_URL = "https://v2.replay.test/v2"

private const val ALPHA_LOOPBACK_STREAM = "http://127.0.0.1:19271/v1/chat/completions"
private const val ALPHA_LOOPBACK_ADVANCE = "http://127.0.0.1:19271/advance"

private val MODEL_LOOPBACK_ROUTES = mapOf(
    "https://alpha.replay.test" to "http://127.0.0.1:19271",
    "https://beta.replay.test" to "http://127.0.0.1:19272",
    "https://v2.replay.test" to "http://127.0.0.1:19272"
)

private const val ALPHA_KEY_1 = "key-alpha-1"
private const val ALPHA_KEY_2 = "key-alpha-2"
private const val BETA_KEY_1 = "key-beta-1"

private fun assertEmptyPicker(store: HarmonyModelStore) {
    val snapshot = store.readSnapshot()
    val picker = buildChatModelPicker(
        providers = snapshot.providerItems,
        preferredId = snapshot.selectedProviderId,
        preferredModel = snapshot.selectedModel,
        thinking = null,
        overridesThinking = false
    )
    check(picker.active == null && picker.choices.isEmpty() && picker.emptyLabel == "未配置平台") {
        "模型 无平台空态断言失败"
    }
}

private suspend fun seedModels(workerSource: String, store: HarmonyModelStore): String {
    store.clearAllProviders()
    assertEmptyPicker(store)
    store.setCostGuard(true)
    store.setSubtitlePrefs(HarmonySubtitlePrefs("vtt", includeDateInFilename = false, includeTimestampInBody = false))
    store.setVideoOpenMode(VideoOpenMode.COPY)

    // 1. 添加平台 A（alpha），拉取模型列表并测试连接
    val alphaDraft = HarmonyProviderInput(
        id = "alpha",
        name = "测试平台 A",
        presetId = "custom",
        baseUrl = ALPHA_URL,
        protocol = "openai",
        models = listOf("alpha-chat"),
        activeModel = "alpha-chat",
        enabled = true,
        requiresKey = true,
        replacementKey = ALPHA_KEY_1
    )
    val alphaDraftAuth = checkNotNull(store.authorityForDraft(alphaDraft, null)) { "模型 alpha 草稿授权失败" }
    val alphaModels = fetchHarmonyModels(workerSource, alphaDraftAuth, loopbackRoutes = MODEL_LOOPBACK_ROUTES)
    check(alphaModels == listOf("alpha-chat", "alpha-reasoner")) { "模型 alpha 列表异常 $alphaModels" }
    check(testHarmonyModelConnection(workerSource, alphaDraftAuth, loopbackRoutes = MODEL_LOOPBACK_ROUTES)) { "模型 alpha 测试失败" }
    check(store.saveProvider(alphaDraft.copy(models = alphaModels, activeModel = "alpha-chat"))) { "模型 alpha 保存失败" }

    // 2. 添加平台 B（beta），拉取模型列表并测试连接
    val betaDraft = HarmonyProviderInput(
        id = "beta",
        name = "测试平台 B",
        presetId = "custom",
        baseUrl = BETA_URL,
        protocol = "openai",
        models = listOf("beta-fast"),
        activeModel = "beta-fast",
        enabled = true,
        requiresKey = true,
        replacementKey = BETA_KEY_1
    )
    val betaDraftAuth = checkNotNull(store.authorityForDraft(betaDraft, null)) { "模型 beta 草稿授权失败" }
    val betaModels = fetchHarmonyModels(workerSource, betaDraftAuth, loopbackRoutes = MODEL_LOOPBACK_ROUTES)
    check(betaModels == listOf("beta-fast", "beta-pro")) { "模型 beta 列表异常 $betaModels" }
    check(testHarmonyModelConnection(workerSource, betaDraftAuth, loopbackRoutes = MODEL_LOOPBACK_ROUTES)) { "模型 beta 测试失败" }
    check(store.saveProvider(betaDraft.copy(models = betaModels, activeModel = "beta-fast"))) { "模型 beta 保存失败" }

    // 3. 切换回平台 A 并持久化，供冷启动验证
    check(store.selectModel("alpha", "alpha-chat")) { "模型 切换 alpha 失败" }
    val snapshot = store.readSnapshot()
    check(snapshot.selected?.id == "alpha" && snapshot.selectedModel == "alpha-chat") { "模型 seed 选择异常" }
    return "ok seed providers=2 selected=alpha/alpha-chat"
}

private suspend fun verifyModels(workerSource: String, store: HarmonyModelStore): String {
    // 1. 冷启动核对重启恢复
    val restored = store.readSnapshot()
    check(restored.enableCostGuard && store.readVideoOpenMode() == VideoOpenMode.COPY) { "模型 重启费用保护与打开方式" }
    check(store.readSubtitlePrefs() == HarmonySubtitlePrefs("vtt", false, false)) { "模型 重启导出设置" }
    check(restored.items.size == 2) { "模型 重启恢复数量异常 ${restored.items.size}" }
    check(restored.selected?.id == "alpha" && restored.selectedModel == "alpha-chat") { "模型 重启选择异常" }
    val restoredPicker = buildChatModelPicker(
        providers = restored.providerItems,
        preferredId = restored.selectedProviderId,
        preferredModel = restored.selectedModel,
        thinking = null,
        overridesThinking = false
    )
    check(restoredPicker.active?.providerId == "alpha" && restoredPicker.active.model == "alpha-chat") {
        "模型 重启输入栏选择异常"
    }
    check(restoredPicker.choices.size == 4) { "模型 输入栏候选数量异常" }

    // 2. 在进行中的 SSE 流式对话期间，并发执行平台 B 连接测试和模型列表获取，验证互不中断
    coroutineScope {
        val alphaAuth = checkNotNull(store.authorityForSaved("alpha", "alpha-chat")) { "模型 alpha 凭据丢失" }
        val alphaSecret = checkNotNull(alphaAuth.asset?.resolve(ALPHA_URL, alphaAuth.credentialRef)) {
            "模型 alpha 密钥解析失败"
        }
        val streamCall = RcpCall()
        val streamBody = """{"model":"alpha-chat","messages":[{"role":"user","content":"stream"}],"stream":true}"""
            .encodeToByteArray()
        streamCall.start(
            scope = this,
            url = ALPHA_LOOPBACK_STREAM,
            method = "POST",
            headers = mapOf("Authorization" to "Bearer $alphaSecret", "Content-Type" to "application/json"),
            body = streamBody,
            timeout = 15000u
        )
        val head = streamCall.head.await()
        check(head.status == 200) { "模型 进行中对话状态码异常 ${head.status}" }
        val firstChunk = checkNotNull(streamCall.read()) { "模型 对话首块缺失" }.decodeToString()
        check("alpha-part-1" in firstChunk) { "模型 对话首块内容异常" }

        // 对话流保持挂起状态，并发测试平台 B 连接与拉取模型列表
        val betaAuth = checkNotNull(store.authorityForSaved("beta", "beta-pro")) { "模型 beta 授权缺失" }
        val betaList = fetchHarmonyModels(workerSource, betaAuth, loopbackRoutes = MODEL_LOOPBACK_ROUTES)
        check(betaList == listOf("beta-fast", "beta-pro")) { "模型 并发拉取 beta 列表失败" }
        check(testHarmonyModelConnection(workerSource, betaAuth, loopbackRoutes = MODEL_LOOPBACK_ROUTES)) { "模型 并发测试 beta 失败" }

        // 放行并读完进行中对话的剩余分块，验证对话完整收尾未被打断
        val advanceCall = RcpCall()
        advanceCall.start(this, ALPHA_LOOPBACK_ADVANCE, "GET", emptyMap(), null, 10000u)
        check(advanceCall.head.await().status == 200) { "模型 放行对话流失败" }
        while (advanceCall.read() != null) {
            // 排空响应
        }
        val rest = buildString {
            while (true) {
                val chunk = streamCall.read() ?: break
                append(chunk.decodeToString())
            }
        }
        check("alpha-part-2" in rest && "[DONE]" in rest) { "模型 进行中对话被中断" }
    }

    // 3. 切换当前平台到 beta/beta-pro，核对实际请求目标和当前模型
    check(store.selectModel("beta", "beta-pro")) { "模型 切换 beta 失败" }
    val betaAuth = checkNotNull(store.authorityForSaved("beta", "beta-pro")) { "模型 切换后 beta 授权缺失" }
    val betaReply = sendHarmonyChatProbe(workerSource, betaAuth, "switch-check", loopbackRoutes = MODEL_LOOPBACK_ROUTES)
    check(betaReply == "reply-from-beta:beta-pro") { "模型 beta 实际回复异常 $betaReply" }

    // 4. 修改平台 A 服务地址到新目标（https://v2.replay.test/v2 -> 19272/v2），验证：
    //    (a) 不提供新密钥时无法保存启用，也无法构造复用旧密钥的草稿授权
    val alphaOldAuth = checkNotNull(store.authorityForSaved("alpha", "alpha-chat")) { "模型 alpha 旧授权缺失" }
    val changedWithoutKey = HarmonyProviderInput(
        id = "alpha",
        name = "测试平台 A",
        presetId = "custom",
        baseUrl = ALPHA_NEW_URL,
        protocol = "openai",
        models = listOf("alpha-chat", "alpha-reasoner"),
        activeModel = "alpha-chat",
        enabled = true,
        requiresKey = true,
        replacementKey = ""
    )
    check(!store.saveProvider(changedWithoutKey, editingId = "alpha")) { "模型 改地址缺密钥不应允许启用保存" }
    check(store.authorityForDraft(changedWithoutKey, editingId = "alpha") == null) { "模型 改地址不应复用旧密钥草稿" }

    //    (b) 即使强行把旧 reference 指向新目标地址，宿主层也会直接拦截，旧凭据绝不发往新目标
    val forgedNewTarget = alphaOldAuth.copy(baseUrl = ALPHA_NEW_URL)
    val forgedFailed = runCatching {
        testHarmonyModelConnection(workerSource, forgedNewTarget, loopbackRoutes = MODEL_LOOPBACK_ROUTES)
    }.isFailure
    check(forgedFailed) { "模型 旧凭据发往新目标未被拦截" }

    //    (c) 提供新密钥保存新地址后，只发送新密钥且旧 reference 失效
    val changedWithNewKey = changedWithoutKey.copy(replacementKey = ALPHA_KEY_2)
    check(store.saveProvider(changedWithNewKey, editingId = "alpha", selectOnSave = true)) { "模型 改地址带新密钥保存失败" }
    check(store.assetFor("alpha").resolve(ALPHA_URL, alphaOldAuth.credentialRef) == null) { "模型 旧地址凭据未失效" }
    val alphaNewAuth = checkNotNull(store.authorityForSaved("alpha", "alpha-chat")) { "模型 alpha 新地址授权缺失" }
    val v2Reply = sendHarmonyChatProbe(workerSource, alphaNewAuth, "new-target-check", loopbackRoutes = MODEL_LOOPBACK_ROUTES)
    check(v2Reply == "reply-from-alpha-v2:alpha-chat") { "模型 新地址回复异常 $v2Reply" }

    // 5. 禁用平台 B，核对禁用配置不再参与选择
    check(store.setProviderEnabled("beta", false)) { "模型 禁用 beta 失败" }
    val afterDisable = store.readSnapshot()
    val pickerAfterDisable = buildChatModelPicker(
        providers = afterDisable.providerItems,
        preferredId = afterDisable.selectedProviderId,
        preferredModel = afterDisable.selectedModel,
        thinking = null,
        overridesThinking = false
    )
    check(pickerAfterDisable.choices.none { it.providerId == "beta" }) { "模型 禁用平台仍参与选择" }
    check(pickerAfterDisable.active?.providerId == "alpha") { "模型 禁用后选择异常" }

    // 6. 删除全部平台并核对空态与凭据清除
    check(store.deleteProvider("beta")) { "模型 删除 beta 失败" }
    check(store.deleteProvider("alpha")) { "模型 删除 alpha 失败" }
    check(!store.assetFor("alpha").hasKey(ALPHA_NEW_URL) && !store.assetFor("beta").hasKey(BETA_URL)) {
        "模型 删除后凭据未清理"
    }
    assertEmptyPicker(store)
    return "ok verify restored=1 isolated_probe=1 switched=1 revoked_on_url_change=1 disabled_excluded=1 deleted=1"
}

@CName("ReplayModel")
fun replayModel(
    segments: COpaquePointer,
    worker: String,
    directory: String,
    bundle: String,
    phase: String
): String {
    harmonyRegisterSegments(segments)
    val stage = phase
    return try {
        ArkDatabase(directory, bundle, MODEL_REPLAY_DB).use { db ->
            val store = HarmonyModelStore(db, assetPrefix = MODEL_ASSET_PREFIX)
            try {
                runBlocking {
                    when (phase) {
                        "seed" -> seedModels(worker, store)
                        "verify" -> verifyModels(worker, store)
                        else -> error("model phase")
                    }
                }
            } finally {
                if (phase == "verify") {
                    runCatching { store.clearAllProviders() }
                    store.setCostGuard(false)
                    store.setVideoOpenMode(VideoOpenMode.READER)
                    store.setSubtitlePrefs(HarmonySubtitlePrefs())
                }
            }
        }
    } catch (failure: Throwable) {
        val raw = failure.message.orEmpty()
            .replace(ALPHA_KEY_1, "[redacted]")
            .replace(ALPHA_KEY_2, "[redacted]")
            .replace(BETA_KEY_1, "[redacted]")
        val message = raw.takeIf { it.isNotBlank() }?.take(160) ?: failure::class.simpleName
        "failed $stage $message"
    }
}
