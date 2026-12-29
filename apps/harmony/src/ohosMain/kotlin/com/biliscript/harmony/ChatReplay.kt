package com.biliscript.harmony

import com.biliscript.mobile.chat.ChatComposerDraft
import com.biliscript.mobile.reader.buildSubtitleQuoteDraft
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.first
import kotlinx.serialization.json.*

private const val CHAT_ORIGIN = "https://chat.replay.test"
internal val chatReplayRoutes = mapOf(CHAT_ORIGIN to "http://127.0.0.1:19282")

internal fun seedHarmonyChatModel(store: HarmonyModelStore) {
    store.clearAllProviders()
    check(store.saveProvider(HarmonyProviderInput(
        id = "replay-chat", name = "回放平台", presetId = "custom",
        baseUrl = "$CHAT_ORIGIN/v1", protocol = "openai",
        models = listOf("fixture-model", "fixture-second"),
        activeModel = "fixture-model", enabled = true, requiresKey = false
    )))
    store.setCostGuard(true)
}

internal suspend fun CoroutineScope.seedHarmonyChatWindow(chat: HarmonyChat) {
    chat.newGeneral().join()
    val thread = checkNotNull(chat.general.value)
    thread.draft.value = ChatComposerDraft("窗口提问")
    launch {
        thread.stream.state.first { it?.partialText == "窗口首块" }
        thread.draft.value = ChatComposerDraft("窗口草稿")
    }
}

private fun replayPage(): ReaderPage {
    val track = VideoTrack("zh", "中文", chinese)
    val video = PublicVideo(
        sampleClip, "AI 与幻觉的讨论", "BiliScript",
        "https://www.bilibili.com/video/" + sampleClip.split('|')[1], "", 1,
        emptyList(), listOf(track, VideoTrack("en", "英文", english)), duration = chinese.last().endTime()
    )
    return ReaderPage(video, track, 0, emptySet())
}

private suspend fun HarmonyChatThread.expectFirstDelta(expected: String): String = withTimeout(20000) {
    val id = checkNotNull(state.value.requestId)
    val frame = stream.state.first { it?.partialText == expected }
    check(frame?.requestId == id && frame.conversationId == this@expectFirstDelta.id.key)
    id
}

private suspend fun seedChat(chat: HarmonyChat, archive: ArkVideoArchive, store: HarmonyModelStore): String {
    seedHarmonyChatModel(store)
    val page = replayPage()
    archive.deleteVideo(sampleClip)
    check(archive.removeChatAssets(archive.chatAssetKeys()))
    checkNotNull(archive.visit(sampleClip, page.clip.title, page.clip.author, page.clip.url, ""))
    val video = chat.video(page)
    val other = chat.video(page.copy(track = page.clip.choices.last()))
    val quote = checkNotNull(buildSubtitleQuoteDraft(sampleClip, listOf(0, 1), chinese) { it.endTime() })
    chat.quote(page, quote).join()
    chat.draftQuestion(page, "video-request").join()
    check(video.draft.value.quote?.text == quote.text)
    other.draft.value = ChatComposerDraft("英文草稿")
    chat.submit(video, page, 0, video.draft.value).join()
    val first = video.expectFirstDelta("视频首块")
    check(video.draft.value.text.isEmpty())
    video.draft.value = ChatComposerDraft("中文草稿")
    chat.openGeneral().join()
    val ordinary = checkNotNull(chat.general.value)
    ordinary.draft.value = ChatComposerDraft("ordinary-request")
    chat.submit(ordinary, null, 0, ordinary.draft.value).join()
    ordinary.session.awaitReply()
    check(ordinary.state.value.turns.single().answer == "普通完成")
    check(chat.video(page) === video && video.state.value.requestId == first)
    check(video.draft.value.text == "中文草稿" && other.draft.value.text == "英文草稿" && other.state.value.turns.isEmpty())
    check(archive.save(sampleClip, "zh", """{"turns":[],"marks":[9]}""", "", false))
    chat.stop(video).join()
    video.session.awaitReply()
    val stopped = video.state.value.turns.single()
    check(stopped.stopped && stopped.answer == "视频首块" && video.state.value.error == null)
    check(store.selectModel("replay-chat", "fixture-second"))
    chat.retry(video, page, 0).join()
    val second = checkNotNull(video.state.value.requestId)
    check(first != second)
    video.session.awaitReply()
    val regenerated = video.state.value.turns.single()
    check(!regenerated.stopped && regenerated.answer == "视频完成" && regenerated.quote == stopped.quote)
    check(video.draft.value.text == "中文草稿")
    chat.ask(page, 1, "follow-request").join()
    video.session.awaitReply()
    val stored = archive.chatTurns(video.id)
    check(stored.size == 2 && stored.last().answer == "追问完成")
    check(stored.last().seconds == chinese[1].from && video.draft.value.text == "中文草稿")
    val record = Json.parseToJsonElement(checkNotNull(archive.read(sampleClip, "zh"))).jsonObject
    check(record["marks"]?.jsonArray?.single()?.jsonPrimitive?.int == 9)
    chat.newGeneral().join()
    val obsolete = checkNotNull(chat.general.value)
    val draft = ChatComposerDraft("delete-request")
    obsolete.draft.value = draft
    chat.submit(obsolete, null, 0, draft).join()
    obsolete.expectFirstDelta("删除首块")
    chat.deleteGeneral(obsolete.id.thread).join()
    check(!obsolete.session.available && archive.readChatAsset(obsolete.id.key) == null)
    check(archive.generalChatEntries().single().id == ordinary.id.thread)
    return "ok seed first=$first retry=$second stopped=1 completed=3 video_messages=4 general_messages=2"
}

private suspend fun verifyChat(chat: HarmonyChat, archive: ArkVideoArchive): String {
    val page = replayPage()
    checkNotNull(archive.visit(sampleClip, page.clip.title, page.clip.author, page.clip.url, ""))
    val video = chat.video(page)
    val restored = video.state.value.turns
    check(restored.size == 2 && restored.first().quote?.text?.contains(chinese.first().content) == true)
    check(restored.first().answer == "视频完成" && restored.last().answer == "追问完成")
    chat.openGeneral().join()
    val ordinary = checkNotNull(chat.general.value)
    check(ordinary.state.value.turns.single().answer == "普通完成")
    chat.ask(page, 0, "reopen-request").join()
    video.expectFirstDelta("重开首块")
    archive.deleteVideo(sampleClip)
    check(archive.error == null)
    chat.forgetVideo(sampleClip)
    checkNotNull(archive.visit(sampleClip, page.clip.title, page.clip.author, page.clip.url, ""))
    video.session.awaitReply()
    check(!video.session.available && archive.read(sampleClip, "zh") == null)
    check(chat.video(page).state.value.turns.isEmpty())
    check(archive.chatTurns(ordinary.id).single().answer == "普通完成")
    chat.deleteGeneral(ordinary.id.thread).join()
    check(archive.generalChatEntries().isEmpty())
    archive.deleteVideo(sampleClip)
    return "ok verify video_messages=4 general_messages=2 isolated=1 deleted=1"
}

internal suspend fun replayHarmonyChat(worker: String, directory: String, bundle: String, phase: String): String =
    coroutineScope {
        ArkDatabase(directory, bundle, "chat-replay.db").use { db ->
            val store = HarmonyModelStore(db, assetPrefix = "replay.chat")
            val archive = ArkVideoArchive(db)
            HarmonyChat(this, archive, store, { worker }, replay = true).use { chat ->
                when (phase) {
                    "seed" -> seedChat(chat, archive, store)
                    "verify" -> verifyChat(chat, archive)
                    else -> error("chat phase")
                }
            }
        }
    }
