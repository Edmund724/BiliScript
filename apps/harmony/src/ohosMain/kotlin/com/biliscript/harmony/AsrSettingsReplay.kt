@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class, kotlin.experimental.ExperimentalNativeApi::class)

package com.biliscript.harmony

import com.biliscript.mobile.core.encodeTencentCredentialsJson
import com.biliscript.mobile.reader.SubtitleAvailability
import com.biliscript.mobile.reader.shouldAutoTranscribe
import com.biliscript.mobile.settings.SILICONFLOW_ASR_PRESET_ID
import com.biliscript.mobile.settings.SILICONFLOW_SENSEVOICE_MODEL_ID
import kotlinx.cinterop.COpaquePointer
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.runBlocking

private const val ASR_REPLAY_DB = "asr-replay.db"
private const val ASR_ASSET_PREFIX = "replay.asr"
private const val ASR_SF_KEY = "sf-test-key-1"
private const val ASR_CUSTOM_KEY_1 = "asr-custom-key-1"
private const val ASR_CUSTOM_KEY_2 = "asr-custom-key-2"
private const val ASR_TENCENT_ID = "tc-secret-id-1"
private const val ASR_TENCENT_KEY = "tc-secret-key-1"
private const val GUARD_ORIGIN = "http://127.0.0.1:19271"

private data class RequestCounts(val audio: Int = 0, val recognition: Int = 0, val other: Int = 0) {
    fun record(url: String): RequestCounts {
        val target = url.substringBefore('?').lowercase()
        return when {
            "transcriptions" in target || "asr" in target || "rubick-interface" in target || "speech" in target ->
                copy(recognition = recognition + 1)
            "playurl" in target || "audio" in target || "/bfs/" in target || target.endsWith(".m4s") ->
                copy(audio = audio + 1)
            else -> copy(other = other + 1)
        }
    }
}

// 仅在独立配置回放中阻止 RCP 发包。上报计数，不传地址、请求头或正文。
private suspend fun guardAsrConfiguration(phase: String, configure: () -> String): String = coroutineScope {
    val traffic = MutableStateFlow(RequestCounts())
    check(replayRequestGuard.compareAndSet(null) { url ->
        traffic.update { it.record(url) }
        error("配置语音识别服务时不应发起网络请求")
    })
    val result = try {
        runCatching { RcpCall().start(this, "$GUARD_ORIGIN/x/player/playurl", null, null, 5000u) }
        runCatching { RcpCall().start(this, "$GUARD_ORIGIN/v1/audio/transcriptions", null, byteArrayOf(), 5000u) }
        check(traffic.compareAndSet(RequestCounts(1, 1, 0), RequestCounts())) { "语音请求守卫未生效" }
        configure()
    } finally {
        replayRequestGuard.value = null
    }
    val (audio, recognition, other) = traffic.value
    val report = RcpCall()
    try {
        report.start(this, "$GUARD_ORIGIN/_ctrl/$phase/$audio/$recognition/$other", null, null, 5000u)
        check(report.head.await().status == 200) { "语音请求计数上报失败" }
    } finally {
        report.cancel()
    }
    check(traffic.value == RequestCounts()) { "语音设置发起了网络请求" }
    result
}

private fun seedAsr(store: HarmonyAsrStore, modelStore: HarmonyModelStore): String {
    store.clearAllProviders()

    // 1. 验证无有效服务时的设置引导入口、上传去向与费用说明
    val empty = store.readSnapshot(modelStore.readSnapshot())
    check(!empty.hasUsableService && !empty.canAutoTranscribe) { "ASR 空态可用性异常" }
    val emptyDisclosure = empty.disclosure()
    check(emptyDisclosure.setupGuidance?.contains("设置") == true && emptyDisclosure.setupGuidance.contains("字幕识别")) {
        "ASR 缺少无有效服务设置引导"
    }
    check(
        emptyDisclosure.usageScene.contains("转写") &&
            emptyDisclosure.usageScene.contains("听写") &&
            emptyDisclosure.usageScene.contains("不会上传")
    ) { "ASR 使用场景说明缺失" }
    check(emptyDisclosure.receiverSummary.contains("未配置") && emptyDisclosure.billingSummary.contains("¥0.000168/秒")) {
        "ASR 空态接收服务或费用说明缺失"
    }

    // 2. 添加硅基流动付费 XingChenAGI 模型，验证沿用特定平台计费限制
    val sfPaid = HarmonyAsrInput(
        id = SILICONFLOW_ASR_PRESET_ID,
        name = "硅基流动",
        presetId = SILICONFLOW_ASR_PRESET_ID,
        type = "openai-transcriptions",
        baseUrl = "https://api.siliconflow.cn/v1",
        model = "XingChenAGI/XingChenASR-V3.2",
        models = listOf(SILICONFLOW_SENSEVOICE_MODEL_ID, "XingChenAGI/XingChenASR-V3.2"),
        enabled = true,
        requiresKey = true,
        supportsTimestamps = true,
        replacementKey = ASR_SF_KEY
    )
    check(store.saveProvider(sfPaid)) { "ASR 保存硅基流动付费模型失败" }
    val afterSfPaid = store.readSnapshot()
    check(afterSfPaid.hasUsableService && afterSfPaid.requiresBillingConfirm && !afterSfPaid.canAutoTranscribe) {
        "ASR 硅基流动付费模型未触发计费限制"
    }
    check(afterSfPaid.disclosure().billingSummary.contains("¥0.000168/秒")) { "ASR 计费提示缺失" }

    check("指定" in afterSfPaid.disclosure().billingSummary) { "自动选择付费平台时缺少指定平台提示" }
    store.setSiliconFlowPaidConfirmed(true)
    check(!store.readSnapshot().siliconFlowPaidConfirmed) { "自动选择时错误保存了付费确认" }
    check(store.setActiveProvider(SILICONFLOW_ASR_PRESET_ID)) { "ASR 指定硅基流动失败" }
    store.setSiliconFlowPaidConfirmed(true)
    check(store.readSnapshot().canAutoTranscribe) { "ASR 确认计费后应允许转写" }

    // 切回免费 SenseVoiceSmall 模型：重置确认标志，同时免费模型无需计费门禁即可使用
    check(
        store.saveProvider(
            sfPaid.copy(model = SILICONFLOW_SENSEVOICE_MODEL_ID, replacementKey = ""),
            editingId = SILICONFLOW_ASR_PRESET_ID
        )
    ) { "ASR 切换免费模型失败" }
    val afterSfFree = store.readSnapshot()
    check(!afterSfFree.siliconFlowPaidConfirmed && !afterSfFree.requiresBillingConfirm && afterSfFree.canAutoTranscribe) {
        "ASR 免费模型状态异常"
    }
    check(
        afterSfFree.disclosure().receiverSummary.contains("api.siliconflow.cn") &&
            afterSfFree.disclosure().billingSummary.contains("免费")
    ) { "ASR 接收服务与免费说明异常" }

    // 3. 添加自定义 OpenAI 兼容平台与腾讯云平台（验证修改地址禁止复用旧密钥）
    val custom1 = HarmonyAsrInput(
        id = "custom-asr",
        name = "自定义语音服务",
        presetId = "custom",
        type = "openai-transcriptions",
        baseUrl = "https://asr-one.replay.test/v1",
        model = "whisper-1",
        enabled = true,
        requiresKey = true,
        replacementKey = ASR_CUSTOM_KEY_1
    )
    check(store.saveProvider(custom1)) { "ASR 保存自定义平台失败" }
    // 修改服务地址但不填新密钥时必须拒绝启用保存
    check(
        !store.saveProvider(
            custom1.copy(baseUrl = "https://asr-two.replay.test/v1", replacementKey = ""),
            editingId = "custom-asr"
        )
    ) { "ASR 改地址缺密钥不应保存成功" }
    // 填写新密钥保存新地址，旧地址凭据立即失效
    check(
        store.saveProvider(
            custom1.copy(baseUrl = "https://asr-two.replay.test/v1", replacementKey = ASR_CUSTOM_KEY_2),
            editingId = "custom-asr"
        )
    ) { "ASR 改地址带新密钥保存失败" }
    check(!store.assetFor("custom-asr").hasKey("https://asr-one.replay.test/v1")) { "ASR 旧地址密钥未失效" }

    val tencent = HarmonyAsrInput(
        id = "tencent-asr",
        name = "腾讯云 ASR",
        presetId = "tencent-asr",
        type = "tencent-asr",
        baseUrl = HARMONY_TENCENT_ASR_BASE,
        model = "auto",
        enabled = true,
        requiresKey = true,
        replacementKey = encodeTencentCredentialsJson(ASR_TENCENT_ID, ASR_TENCENT_KEY, "")
    )
    check(store.saveProvider(tencent)) { "ASR 保存腾讯云平台失败" }

    // 4. 切换默认平台（自动 <-> 指定平台）和识别语种，验证转写与听写共用配置
    check(store.setActiveProvider("")) { "ASR 切换自动选择失败" }
    check(store.setLanguage("en")) { "ASR 切换语种 en 失败" }
    val autoSnap = store.readSnapshot()
    check(autoSnap.automaticSelection && autoSnap.effectiveProvider?.id == SILICONFLOW_ASR_PRESET_ID) {
        "ASR 自动选择首个已启用平台异常"
    }
    check(store.setActiveProvider("custom-asr")) { "ASR 切换指定平台 custom-asr 失败" }
    check(store.setLanguage("zh")) { "ASR 切换语种 zh 失败" }
    check(!store.setLanguage("ja")) { "ASR 保存了核心不支持的语种" }
    val selectedSnap = store.readSnapshot()
    val shared = selectedSnap.sharedRecognitionConfig()
    check(
        shared.providerId == "custom-asr" &&
            shared.receiverHost == "asr-two.replay.test" &&
            shared.language == "zh" &&
            !shared.automaticSelection &&
            shared.hasUsableService
    ) { "ASR 转写与听写共用视图异常: $shared" }

    // 5. 验证默认平台自动选择与视频转写触发时机分开处理：
    //    有字幕或字幕抓取失败或需要登录时均不触发转写；仅无字幕且允许转写且有可用服务时才允许触发。
    val fetchFailed = SubtitleAvailability(
        noSubtitleReason = null,
        subtitleFetchState = "error",
        hasCues = false,
        asrEligible = true,
        loggedIn = false
    )
    check(!shouldAutoTranscribe(fetchFailed, selectedSnap.canAutoTranscribe)) { "字幕获取失败不应触发转写" }
    val loginNeeded = SubtitleAvailability(
        noSubtitleReason = "bili-login-required",
        subtitleFetchState = "bili-login-required",
        hasCues = false,
        asrEligible = true,
        loggedIn = false
    )
    check(!shouldAutoTranscribe(loginNeeded, selectedSnap.canAutoTranscribe)) { "登录受限不应静默转写" }
    val noSubtitleEligible = SubtitleAvailability(
        noSubtitleReason = "no-subtitles",
        subtitleFetchState = "empty",
        hasCues = false,
        asrEligible = true,
        loggedIn = false
    )
    check(shouldAutoTranscribe(noSubtitleEligible, selectedSnap.canAutoTranscribe)) { "无字幕且服务就绪应允许按需转写" }
    check(!shouldAutoTranscribe(noSubtitleEligible, empty.canAutoTranscribe)) { "无有效服务不应允许转写" }

    return "ok seed providers=3 active=custom-asr lang=zh"
}

private fun verifyAsr(store: HarmonyAsrStore): String {
    // 1. 冷启动核对重启一致性
    val restored = store.readSnapshot()
    check(restored.items.size == 3) { "ASR 重启恢复数量异常 ${restored.items.size}" }
    check(restored.activeProviderId == "custom-asr" && restored.language == "zh") {
        "ASR 重启默认平台或语种不一致"
    }
    val shared = restored.sharedRecognitionConfig()
    check(shared.providerId == "custom-asr" && shared.receiverHost == "asr-two.replay.test" && shared.canAutoTranscribe) {
        "ASR 重启共用配置不一致"
    }
    val disclosure = restored.disclosure()
    check(disclosure.receiverSummary.contains("asr-two.replay.test") && disclosure.billingSummary.contains("asr-two.replay.test")) {
        "ASR 重启披露信息不一致"
    }

    // 2. 禁用当前默认平台 -> 回落至自动选择（首个可用平台硅基流动）
    check(store.setProviderEnabled("custom-asr", false)) { "ASR 禁用 custom-asr 失败" }
    val afterDisable = store.readSnapshot()
    check(afterDisable.activeProviderId.isEmpty() && afterDisable.effectiveProvider?.id == SILICONFLOW_ASR_PRESET_ID) {
        "ASR 禁用后自动回落异常"
    }

    // 3. 逐个删除全部平台 -> 核对 Asset 凭据清空并回到无有效服务引导状态
    check(store.deleteProvider(SILICONFLOW_ASR_PRESET_ID)) { "ASR 删除硅基流动失败" }
    check(store.readSnapshot().effectiveProvider?.id == "tencent-asr") { "ASR 删除后未回落到腾讯云" }
    check(store.deleteProvider("custom-asr")) { "ASR 删除 custom-asr 失败" }
    check(store.deleteProvider("tencent-asr")) { "ASR 删除 tencent-asr 失败" }

    check(
        !store.assetFor(SILICONFLOW_ASR_PRESET_ID).hasKey("https://api.siliconflow.cn/v1") &&
            !store.assetFor("custom-asr").hasKey("https://asr-two.replay.test/v1") &&
            !store.assetFor("tencent-asr").hasKey(HARMONY_TENCENT_ASR_BASE)
    ) { "ASR 删除后安全存储凭据未清理" }

    val finalSnap = store.readSnapshot()
    check(!finalSnap.hasUsableService && !finalSnap.canAutoTranscribe) { "ASR 清空后仍显示有可用服务" }
    check(finalSnap.disclosure().setupGuidance?.contains("设置") == true) { "ASR 清空后缺少设置引导" }

    return "ok verify restored=1 billing_guard=1 shared_config=1 fallback=1 deleted=1 zero_upload=1"
}

@CName("ReplayAsr")
fun replayAsr(
    segments: COpaquePointer,
    directory: String,
    bundle: String,
    phase: String
): String {
    harmonyRegisterSegments(segments)
    return try {
        runBlocking {
            guardAsrConfiguration(phase) {
                ArkDatabase(directory, bundle, ASR_REPLAY_DB).use { db ->
                    val modelStore = HarmonyModelStore(db, assetPrefix = "replay.asr.ai")
                    val asrStore = HarmonyAsrStore(db, modelStore, assetPrefix = ASR_ASSET_PREFIX)
                    try {
                        when (phase) {
                            "seed" -> seedAsr(asrStore, modelStore)
                            "verify" -> verifyAsr(asrStore)
                            else -> error("asr phase")
                        }
                    } finally {
                        if (phase == "verify") asrStore.clearAllProviders()
                    }
                }
            }
        }
    } catch (failure: Throwable) {
        val raw = failure.message.orEmpty()
            .replace(ASR_SF_KEY, "[redacted]")
            .replace(ASR_CUSTOM_KEY_1, "[redacted]")
            .replace(ASR_CUSTOM_KEY_2, "[redacted]")
            .replace(ASR_TENCENT_ID, "[redacted]")
            .replace(ASR_TENCENT_KEY, "[redacted]")
        val message = raw.takeIf { it.isNotBlank() }?.take(160) ?: failure::class.simpleName
        "failed $phase $message"
    }
}
