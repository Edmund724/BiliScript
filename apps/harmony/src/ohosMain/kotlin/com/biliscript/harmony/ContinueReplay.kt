@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class)

package com.biliscript.harmony

import com.biliscript.mobile.chat.ChatComposerDraft
import com.biliscript.mobile.core.BILI_API_ORIGIN
import com.biliscript.mobile.reader.READER_TAB_CHAT
import com.biliscript.mobile.settings.VideoOpenMode
import kotlin.uuid.Uuid
import kotlinx.cinterop.COpaquePointer
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.first

private const val CONTINUE_LOOPBACK = "http://127.0.0.1:19286"
private const val CONTINUE_BVID = "BV1mAam6tEL9"
private const val CONTINUE_LINK = "https://www.bilibili.com/video/$CONTINUE_BVID"
private const val CONTINUE_AI_ORIGIN = "https://continue-ai.replay.test"
private const val CONTINUE_ASR_ORIGIN = "https://continue-asr.replay.test"

private val continueRoutes = mapOf(
    BILI_API_ORIGIN to CONTINUE_LOOPBACK,
    "https://aisubtitle.hdslb.com" to CONTINUE_LOOPBACK,
    "https://audio.bilivideo.com" to CONTINUE_LOOPBACK,
    CONTINUE_AI_ORIGIN to "$CONTINUE_LOOPBACK/ai",
    CONTINUE_ASR_ORIGIN to "$CONTINUE_LOOPBACK/asr"
)

private fun seedContinueModels(models: HarmonyModelStore) {
    models.clearAllProviders()
    check(models.saveProvider(HarmonyProviderInput(
        id = "continue-ai", name = "续接模型", presetId = "custom",
        baseUrl = "$CONTINUE_AI_ORIGIN/v1", protocol = "openai",
        models = listOf("continue-model"), activeModel = "continue-model",
        enabled = true, requiresKey = false
    )))
    models.setCostGuard(false)
    models.writeRawSetting("autoGenerateOverview", "0")
}

private fun seedContinueAsr(asr: HarmonyAsrStore) {
    asr.clearAllProviders()
    check(asr.saveProvider(HarmonyAsrInput(
        id = "continue-asr", name = "续接识别", presetId = "custom",
        type = "openai-transcriptions", baseUrl = "$CONTINUE_ASR_ORIGIN/v1",
        model = "whisper-1", replacementKey = Uuid.random().toString()
    )))
    check(asr.setActiveProvider("continue-asr"))
}

private suspend fun awaitOverviewFinished(analysis: HarmonyAnalysis, expectedSummary: String) = withTimeout(30000) {
    analysis.state.first { it.running == null && it.overview?.summary == expectedSummary }
}

private suspend fun awaitChatTurn(thread: HarmonyChatThread, expectedCount: Int, expectedAnswer: String) = withTimeout(30000) {
    thread.state.first {
        it.requestId == null && it.turns.size == expectedCount && it.turns.last().answer == expectedAnswer
    }
}

internal suspend fun replayContinue(
    segments: COpaquePointer,
    worker: String,
    directory: String,
    bundle: String
): String = coroutineScope {
    val guard: (String) -> Unit = { check(it.startsWith("$CONTINUE_LOOPBACK/")) { "non-local request $it" } }
    check(replayRequestGuard.compareAndSet(null, guard))
    try {
        ArkDatabase(directory, bundle, "continue-replay.db").use { db ->
            val archive = ArkVideoArchive(db)
            archive.videos.forEach { archive.deleteVideo(it.clip) }
            check(archive.removeChatAssets(archive.chatAssetKeys()))
            val models = HarmonyModelStore(db, "replay.continue.ai")
            val asr = HarmonyAsrStore(db, models, "replay.continue.asr")
            seedContinueModels(models)
            seedContinueAsr(asr)

            var activePermit: HarmonyBiliPermit? = null
            var copyCount = 0
            var shareCount = 0
            var reusedHits = 0

            val controller = ReadingController(
                archive = archive,
                segments = segments,
                fixture = false,
                scope = this,
                settingsStore = models,
                asrStore = asr,
                biliAccount = null,
                workerSource = { worker },
                chatReplay = false,
                loopbackRoutes = continueRoutes,
                permitOverride = { activePermit?.asSession(HarmonyBiliAccess.VIDEO) },
                onCopySummary = { text ->
                    check(text.isNotBlank())
                    copyCount++
                },
                onShareSummary = { text ->
                    check(text.isNotBlank())
                    shareCount++
                }
            )
            try {
                val chat = checkNotNull(controller.chat)
                val analysis = checkNotNull(controller.analysis)

                // 1. 反向：仅打开无字幕阅读页、开启自动总结、切分 P、字幕获取失败、试看均不触发转写。
                models.writeRawSetting("autoGenerateOverview", "1")
                controller.open("$CONTINUE_LINK?p=12").join()
                controller.awaitIdle()
                check(controller.state.value.page == null && controller.state.value.transcription != null)

                // 有原生字幕 p=13：打开、复制、分享均零上传，随后切到无字幕 p=12 也不触发转写。
                controller.open("$CONTINUE_LINK?p=13").join()
                controller.awaitIdle()
                val nativePage = checkNotNull(controller.state.value.page)
                check(nativePage.track.cues.isNotEmpty())
                // 等待自动总结完成对有原生字幕的 p=13（确认自动总结仅针对已有字幕工作）。
                awaitOverviewFinished(analysis, "总结完成_native-summary")
                val part12 = nativePage.clip.pages.first { it.pageIndex == 12 }
                controller.page(part12).join()
                controller.awaitIdle()
                check(controller.state.value.page == null && controller.state.value.transcription != null)
                models.writeRawSetting("autoGenerateOverview", "0")

                controller.open("$CONTINUE_LINK?p=13", VideoOpenMode.COPY).join()
                controller.awaitIdle()
                check(copyCount == 1)
                controller.open("$CONTINUE_LINK?p=13", VideoOpenMode.SHARE).join()
                controller.awaitIdle()
                check(shareCount == 1)

                // 字幕获取失败（p=14）与试看（ep1）：复制与打开均不启动转写。
                controller.open("$CONTINUE_LINK?p=14", VideoOpenMode.COPY).join()
                controller.awaitIdle()
                check(copyCount == 1 && controller.state.value.transcription == null)
                controller.open("https://www.bilibili.com/bangumi/play/ep1", VideoOpenMode.SHARE).join()
                controller.awaitIdle()
                check(shareCount == 1 && controller.state.value.transcription == null)

                // 2. 反向：模型自行调用工具查找无字幕分 P（p=12）不触发转写。
                chat.newGeneral().join()
                val lookupThread = checkNotNull(chat.general.value)
                chat.submit(lookupThread, null, 0, ChatComposerDraft("model-lookup-only 请查一下那个视频")).join()
                awaitChatTurn(lookupThread, 1, "模型查找完成_无新转写")

                // 3. 正向：主动提问（p=1），缺字幕自动转写，完成后仅续接原提问一次（不附带自动概览）。
                models.writeRawSetting("autoGenerateOverview", "1")
                controller.open("$CONTINUE_LINK?p=1").join()
                controller.awaitIdle()
                controller.askCurrent(ChatComposerDraft("ask-p1-first 请回答核心观点")).join()
                controller.awaitIdle()
                val page1 = checkNotNull(controller.state.value.page)
                val videoThread1 = chat.video(page1)
                awaitChatTurn(videoThread1, 1, "回答完成_ask")
                check(analysis.state.value.overview == null && analysis.state.value.running == null)
                models.writeRawSetting("autoGenerateOverview", "0")

                // 4. 正向：同分 P 不重复启动（p=2），连续触发提问/总结/手动转写，仅一次上传且仅续接原提问一次。
                controller.open("$CONTINUE_LINK?p=2").join()
                controller.awaitIdle()
                controller.askCurrent(ChatComposerDraft("ask-p2-dedupe 去重提问")).join()
                controller.summarizeCurrent().join()
                controller.transcribe().join()
                controller.awaitIdle()
                val page2 = checkNotNull(controller.state.value.page)
                awaitChatTurn(chat.video(page2), 1, "回答完成_dedupe")
                check(analysis.state.value.overview == null)

                // 5. 正向：手动请求总结（p=3），完成后仅触发总结一次。
                controller.open("$CONTINUE_LINK?p=3").join()
                controller.awaitIdle()
                controller.summarizeCurrent().join()
                controller.awaitIdle()
                checkNotNull(controller.state.value.page)
                awaitOverviewFinished(analysis, "总结完成_summary")

                // 6. 正向：复制字幕（p=4）与分享字幕（p=5），完成后分别仅执行原操作一次。
                controller.open("$CONTINUE_LINK?p=4", VideoOpenMode.COPY).join()
                controller.awaitIdle()
                check(copyCount == 2)
                controller.open("$CONTINUE_LINK?p=5", VideoOpenMode.SHARE).join()
                controller.awaitIdle()
                check(shareCount == 2)

                // 7. 正向：普通对话中主动发无字幕视频链接（p=6）。
                chat.newGeneral().join()
                val generalLinkThread = checkNotNull(chat.general.value)
                chat.submit(generalLinkThread, null, 0, ChatComposerDraft("general-link-p6 看看 $CONTINUE_LINK?p=6")).join()
                awaitChatTurn(generalLinkThread, 1, "回答完成_general-link")

                // 8. 正向：视频对话（p=13 有原生字幕）中主动发无字幕视频链接（p=7）。
                controller.open("$CONTINUE_LINK?p=13").join()
                controller.awaitIdle()
                val nativeReaderPage = checkNotNull(controller.state.value.page)
                val nativeVideoThread = chat.video(nativeReaderPage)
                chat.submit(nativeVideoThread, nativeReaderPage, 0, ChatComposerDraft("video-link-p7 对比 $CONTINUE_LINK?p=7")).join()
                awaitChatTurn(nativeVideoThread, 1, "回答完成_video-link")

                // 9. 复用已有成稿与已有原生字幕（零新识别上传）：p=1 再次提问与总结、p=4 再次复制、p=5 再次分享、p=6 普通对话发链接、p=13 普通对话发链接。
                val history = controller.conversations("核心观点").single {
                    it.videoKey == page1.clip.clipKey && it.matchedQuery == "核心观点"
                }
                check(history.videoKey == page1.clip.clipKey && history.videoTopic().track == page1.track.id)
                controller.openVideoConversation(history).join()
                controller.awaitIdle()
                val reusedPage1 = checkNotNull(controller.state.value.page)
                check(reusedPage1.tabRequest?.tab == READER_TAB_CHAT && reusedPage1.track.id == "asr")
                reusedHits++
                controller.askCurrent(ChatComposerDraft("ask-p1-reuse 复用成稿再问")).join()
                awaitChatTurn(chat.video(reusedPage1), 2, "回答完成_ask-reuse")
                controller.summarizeCurrent().join()
                awaitOverviewFinished(analysis, "总结完成_reused-summary")

                controller.open("$CONTINUE_LINK?p=4", VideoOpenMode.COPY).join()
                controller.awaitIdle()
                check(copyCount == 3)
                reusedHits++
                controller.open("$CONTINUE_LINK?p=5", VideoOpenMode.SHARE).join()
                controller.awaitIdle()
                check(shareCount == 3)
                reusedHits++

                chat.newGeneral().join()
                val reuseLinkThread = checkNotNull(chat.general.value)
                chat.submit(reuseLinkThread, null, 0, ChatComposerDraft("general-link-reuse-p6 复用 $CONTINUE_LINK?p=6")).join()
                awaitChatTurn(reuseLinkThread, 1, "回答完成_general-link-reuse")
                reusedHits++

                chat.newGeneral().join()
                val nativeLinkThread = checkNotNull(chat.general.value)
                chat.submit(nativeLinkThread, null, 0, ChatComposerDraft("general-link-native-p13 原生 $CONTINUE_LINK?p=13")).join()
                awaitChatTurn(nativeLinkThread, 1, "回答完成_native-link")

                // 普通对话主动发试看/获取失败链接：均不触发转写。
                chat.newGeneral().join()
                val previewLinkThread = checkNotNull(chat.general.value)
                chat.submit(previewLinkThread, null, 0, ChatComposerDraft("general-link-preview https://www.bilibili.com/bangumi/play/ep1")).join()
                awaitChatTurn(previewLinkThread, 1, "回答完成_preview-link")

                chat.newGeneral().join()
                val failedLinkThread = checkNotNull(chat.general.value)
                chat.submit(failedLinkThread, null, 0, ChatComposerDraft("general-link-failed $CONTINUE_LINK?p=14")).join()
                awaitChatTurn(failedLinkThread, 1, "回答完成_failed-link")

                // 10. 停止后不续接（p=8）。
                controller.open("$CONTINUE_LINK?p=8").join()
                controller.awaitIdle()
                controller.askCurrent(ChatComposerDraft("stopped-p8 不应发送")).join()
                withTimeout(30000) {
                    controller.state.first { (it.transcription?.frame?.completed ?: 0) >= 1 }
                }
                controller.stopTranscription().join()
                controller.awaitIdle()
                check(controller.state.value.page == null)

                // 11. 切换上下文后不续接（p=9）。
                controller.open("$CONTINUE_LINK?p=9").join()
                controller.awaitIdle()
                controller.summarizeCurrent().join()
                withTimeout(30000) {
                    controller.state.first { (it.transcription?.frame?.completed ?: 0) >= 1 }
                }
                controller.back().join()
                controller.awaitIdle()
                check(controller.state.value.page == null)

                // 12. B 站登录凭据失效后不续接（p=10）。
                val creds = checkNotNull(HarmonyBiliCredentials.login(mapOf(
                    "SESSDATA" to Uuid.random().toString(),
                    "DedeUserID" to "20002",
                    "bili_jct" to Uuid.random().toString()
                )))
                val permit = HarmonyBiliPermit(creds) {}
                activePermit = permit
                controller.open("$CONTINUE_LINK?p=10", VideoOpenMode.COPY).join()
                controller.awaitIdle()
                check(permit.suspension == HarmonyBiliSuspension.EXPIRED && copyCount == 3)
                activePermit = null

                // 13. AI 模型凭据失效后不续接（p=11）。
                controller.open("$CONTINUE_LINK?p=11").join()
                controller.awaitIdle()
                controller.askCurrent(ChatComposerDraft("revoked-p11 凭据失效不应发送")).join()
                withTimeout(30000) {
                    controller.state.first { (it.transcription?.frame?.completed ?: 0) >= 1 }
                }
                models.clearAllProviders()
                controller.refreshServices().join()
                controller.awaitIdle()
                check(controller.state.value.page == null)

                // 清理回放数据。
                asr.clearAllProviders()
                models.clearAllProviders()
                archive.videos.forEach { archive.deleteVideo(it.clip) }
                check(archive.removeChatAssets(archive.chatAssetKeys()))
                "ok verify reused=$reusedHits copy=$copyCount share=$shareCount ask=1 dedupe=1 summary=1 general_link=1 video_link=1 stopped=1 switched=1 expired=1 ai_revoked=1"
            } finally {
                controller.close()
            }
        }
    } finally {
        replayRequestGuard.compareAndSet(guard, null)
    }
}
