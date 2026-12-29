@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class, kotlin.experimental.ExperimentalNativeApi::class)

package com.biliscript.harmony

import com.biliscript.mobile.me.AuthAccountState
import com.biliscript.mobile.reader.TrackPositionTracker
import kotlinx.cinterop.COpaquePointer
import kotlinx.coroutines.*
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

private const val AUTH_REPLAY_DB = "auth-replay.db"
private const val AUTH_ASSET_SLOT = "replay.bili.session"
private const val AUTH_LOOPBACK_ORIGIN = "http://127.0.0.1:19271"

private val AUTH_LOOPBACK_ROUTES = mapOf(
    "https://passport.bilibili.com" to AUTH_LOOPBACK_ORIGIN,
    "https://api.bilibili.com" to AUTH_LOOPBACK_ORIGIN,
    "https://aisubtitle.hdslb.com" to AUTH_LOOPBACK_ORIGIN
)

private suspend fun controlAuthServer(path: String): String = coroutineScope {
    val call = RcpCall()
    try {
        call.start(this, "$AUTH_LOOPBACK_ORIGIN$path", "GET", emptyMap(), null, 10000u)
        val head = call.head.await()
        check(head.status == 200) { "auth ctrl status ${head.status}" }
        buildString {
            while (true) {
                val chunk = call.read() ?: break
                append(chunk.decodeToString())
            }
        }
    } finally {
        call.cancel()
    }
}

private suspend fun waitUntilLateHeld() {
    repeat(40) {
        val raw = controlAuthServer("/_ctrl/has-late")
        val held = Json.parseToJsonElement(raw).jsonObject["held"]?.jsonPrimitive?.booleanOrNull == true
        if (held) return
        delay(50)
    }
    error("挂起请求未抵达测试服务端")
}

private suspend fun openVideoPart(
    url: String,
    segments: COpaquePointer,
    session: HarmonyBiliRequestSession?,
    archive: ArkVideoArchive,
    offline: Boolean = false
): PublicVideo = coroutineScope {
    ReaderVm().use { vm ->
        val reading = PublicReadingSession(
            link = url,
            vm = vm,
            segments = segments,
            fixture = offline,
            scope = this,
            archive = archive,
            biliSession = session,
            loopbackRoutes = AUTH_LOOPBACK_ROUTES
        )
        try {
            val clip = reading.prepare { null }
            val tracker = TrackPositionTracker(archive, clip.clipKey, clip.title, clip.author, clip.url, clip.coverUrl)
            reading.enter(clip, tracker, null)
            archive.refresh()
            clip
        } finally {
            reading.close()
        }
    }
}

private suspend fun seedAuth(
    segments: COpaquePointer,
    workerSource: String,
    account: HarmonyBiliAccount,
    archive: ArkVideoArchive,
    vault: HarmonyBiliVault
): String {
    vault.clear()
    controlAuthServer("/_ctrl/mode?value=normal")

    // 1. 请求首个二维码，验证纯 Kotlin QR 渲染以及等待 -> 已扫码 -> 过期轮询状态机
    val qr1 = requestHarmonyLoginQr(AUTH_LOOPBACK_ORIGIN)
    val bitmap1 = renderHarmonyQrBitmap(qr1)
    check(bitmap1.width > 100 && bitmap1.height == bitmap1.width) { "二维码位图渲染异常" }
    check(pollHarmonyLoginQr(qr1, AUTH_LOOPBACK_ORIGIN) === HarmonyBiliScanResult.Waiting) { "扫码等待态异常" }
    check(pollHarmonyLoginQr(qr1, AUTH_LOOPBACK_ORIGIN) === HarmonyBiliScanResult.Scanned) { "已扫码态异常" }
    check(pollHarmonyLoginQr(qr1, AUTH_LOOPBACK_ORIGIN) === HarmonyBiliScanResult.Expired) { "扫码过期态异常" }

    // 2. 刷新二维码重放风控验证状态
    val qr2 = requestHarmonyLoginQr(AUTH_LOOPBACK_ORIGIN)
    check(pollHarmonyLoginQr(qr2, AUTH_LOOPBACK_ORIGIN) === HarmonyBiliScanResult.Verification) { "扫码风控验证态异常" }

    // 3. 再次刷新二维码并确认登录账号 A（同时核验 Set-Cookie 与官方回调参数一致性）
    val qr3 = requestHarmonyLoginQr(AUTH_LOOPBACK_ORIGIN)
    val approved = pollHarmonyLoginQr(qr3, AUTH_LOOPBACK_ORIGIN) as? HarmonyBiliScanResult.Approved
        ?: error("扫码确认未返回凭据")
    val loginErr = account.login(approved.credentials)
    check(loginErr == null) { "登录账号 A 失败: $loginErr" }
    val authed = account.state as? AuthAccountState.Authenticated ?: error("账号 A 未进入已登录态")
    check(authed.mid == 10086L && authed.uname == "测试账号A") { "账号 A 信息异常: $authed" }

    // 4. 浏览个人库：收藏夹、收藏夹视频、稍后再看、观看历史
    val lib = checkNotNull(account.library) { "账号 A 个人库未就绪" }
    val folders = lib.folders().getOrThrow()
    check(folders.size == 1 && folders.first().title == "账号A收藏夹") { "收藏夹目录异常" }
    val favPage = lib.videos(folders.first(), 1, "").getOrThrow()
    check(favPage.items.single().bvid == "BV1authDemo01") { "收藏夹视频异常" }
    val laterPage = lib.watchLater(1, 20, "").getOrThrow()
    check(laterPage.items.single().bvid == "BV1authDemo02") { "稍后再看视频异常" }
    val historyPage = lib.history(null, 20).getOrThrow()
    check(historyPage.items.single().bvid == "BV1authDemo01") { "观看历史异常" }

    // 5. 登录后打开目标视频 P1 与分 P2
    val session = checkNotNull(account.videoSession()) { "视频会话缺失" }
    val initialCache = archive.derivedMetadata()
    val p1 = openVideoPart("https://www.bilibili.com/video/BV1authDemo01", segments, session, archive)
    check(p1.pages.size == 2 && p1.pageIndex == 1 && p1.choices.first().cues.first().content.contains("分P1")) {
        "登录后打开 P1 异常"
    }
    val p2 = openVideoPart("https://www.bilibili.com/video/BV1authDemo01?p=2", segments, session, archive)
    check(p2.pageIndex == 2 && p2.choices.first().cues.first().content.contains("分P2")) {
        "登录后打开 P2 异常"
    }

    check(archive.derivedMetadata() == initialCache) { "登录会话写入了公开缓存" }
    val guest = openVideoPart("https://www.bilibili.com/video/BV1anonDemo01", segments, null, archive)
    check(openVideoPart(guest.url, segments, null, archive, offline = true).offline) { "匿名目录未保存" }
    check(runCatching { openVideoPart(guest.url, segments, session, archive, offline = true) }.isFailure) {
        "登录会话复用了匿名离线目录"
    }
    controlAuthServer("/_ctrl/mode?value=denied")
    check(runCatching { openVideoPart(guest.url, segments, session, archive) }.isFailure) { "拒绝访问后仍打开了视频" }
    check(runCatching { openVideoPart(guest.url, segments, null, archive, offline = true) }.isFailure) {
        "拒绝访问后仍能离线打开旧目录"
    }
    archive.deleteVideo(guest.clipKey)
    return "ok seed mid=${authed.mid} folders=${folders.size} p2=${p2.pageIndex}"
}

private suspend fun verifyAuth(
    segments: COpaquePointer,
    account: HarmonyBiliAccount,
    archive: ArkVideoArchive,
    vault: HarmonyBiliVault
): String = coroutineScope {
    controlAuthServer("/_ctrl/mode?value=normal")

    // 1. 冷启动恢复账号 A 登录态
    account.restoreSync()
    val restored = account.state as? AuthAccountState.Authenticated ?: error("冷启动未恢复账号 A")
    check(restored.mid == 10086L && restored.uname == "测试账号A") { "冷启动恢复账号信息异常" }
    val restoredFolders = checkNotNull(account.library).folders().getOrThrow()
    check(restoredFolders.single().title == "账号A收藏夹") { "冷启动后个人库访问失败" }

    // 2. 重放登录过期 (-101)：应立即中止对应访问、撤销会话、清除旧登录态并提示重新登录
    controlAuthServer("/_ctrl/mode?value=expired")
    val expiredResult = checkNotNull(account.library).folders()
    check(expiredResult.isFailure) { "过期响应未被中止" }
    val expiredMsg = expiredResult.exceptionOrNull()?.message.orEmpty()
    check("失效" in expiredMsg || "重新登录" in expiredMsg) { "过期提示异常: $expiredMsg" }
    delay(150)
    check(account.state == AuthAccountState.Anonymous && vault.load() == null) { "过期后旧登录态未清除" }

    // 3. 重新登录账号 A 并重放风控 (412 / -352 v_voucher)：应立即中止访问并暂停会话，匿名请求不受影响
    controlAuthServer("/_ctrl/mode?value=normal")
    val credsA = checkNotNull(
        parseHarmonyManualCredentials("SESSDATA=sessA%2C2026; DedeUserID=10086; bili_jct=jctA2026")
    )
    check(account.login(credsA) == null) { "重登账号 A 失败" }
    controlAuthServer("/_ctrl/mode?value=risk")
    val riskPermitSession = checkNotNull(account.videoSession())
    val riskLibResult = checkNotNull(account.library).folders()
    check(riskLibResult.isFailure && riskLibResult.exceptionOrNull()?.message?.contains("风控") == true) {
        "风控未被中止或缺少提示"
    }
    delay(150)
    check(account.paused && account.state == AuthAccountState.Anonymous) { "风控后会话未暂停" }
    // 旧 permit 在风控后发起视频访问必须立即被拒
    val staleAfterRisk = runCatching {
        openVideoPart("https://www.bilibili.com/video/BV1authDemo01", segments, riskPermitSession, archive)
    }.isFailure
    check(staleAfterRisk) { "风控后旧视频会话未被拦截" }

    // 4. 在途请求期间退出并更换账号 B，验证旧会话立即撤销、迟到结果被彻底丢弃
    controlAuthServer("/_ctrl/mode?value=normal")
    account.logoutSync()
    check(account.login(credsA) == null) { "再次登录账号 A 失败" }
    val oldLibrary = checkNotNull(account.library)
    val oldFolder = oldLibrary.folders().getOrThrow().single()
    controlAuthServer("/_ctrl/mode?value=hold_late")
    val lateDeferred = async(Dispatchers.Default) {
        oldLibrary.videos(oldFolder, 1, "")
    }
    waitUntilLateHeld()

    // 请求挂起在服务端期间，切换至账号 B（扫码确认第 4 枚二维码）
    controlAuthServer("/_ctrl/mode?value=normal")
    val qrB = requestHarmonyLoginQr(AUTH_LOOPBACK_ORIGIN)
    val approvedB = pollHarmonyLoginQr(qrB, AUTH_LOOPBACK_ORIGIN) as? HarmonyBiliScanResult.Approved
        ?: error("账号 B 扫码确认失败")
    check(account.login(approvedB.credentials) == null) { "更换账号 B 失败" }
    val authedB = account.state as? AuthAccountState.Authenticated ?: error("账号 B 未生效")
    check(authedB.mid == 20099L && authedB.uname == "测试账号B") { "更换账号 B 身份异常" }

    // 放行旧账号 A 的迟到响应，核对旧任务返回失败（迟到数据被丢弃），且账号 B 状态与数据完全不受污染
    controlAuthServer("/_ctrl/release-late")
    val lateOutcome = lateDeferred.await()
    check(lateOutcome.isFailure) { "退出/更换账号后的迟到结果未被丢弃" }
    check(oldLibrary.permit.suspension == HarmonyBiliSuspension.CLOSED) { "旧 permit 未标记关闭" }

    val foldersB = checkNotNull(account.library).folders().getOrThrow()
    check(foldersB.single().title == "账号B收藏夹") { "账号 B 收藏夹异常" }
    val favB = checkNotNull(account.library).videos(foldersB.single(), 1, "").getOrThrow()
    check(favB.items.single().bvid == "BV1authDemoB1") { "账号 B 视频异常" }

    // 5. 退出账号 B，核对登录态与安全存储彻底清除
    account.logoutSync()
    check(account.state == AuthAccountState.Anonymous && vault.load() == null && !vault.isClearPending()) {
        "退出账号 B 后凭据未清空"
    }

    // 6. 独立匿名请求在退出后保持独立且不带 Cookie
    val anonVideo = openVideoPart("https://www.bilibili.com/video/BV1anonDemo01", segments, null, archive)
    check(anonVideo.choices.first().cues.first().content.contains("匿名公开字幕")) {
        "独立匿名请求读取失败"
    }
    archive.deleteVideo(anonVideo.clipKey)

    "ok verify restored=1 qr_rendered=1 library=1 video_part=1 expired=1 risk=1 late_dropped=1 switched=1 logout_cleared=1 anonymous_isolated=1"
}

@CName("ReplayAuth")
fun replayAuth(
    segments: COpaquePointer,
    worker: String,
    directory: String,
    bundle: String,
    phase: String
): String {
    harmonyRegisterSegments(segments)
    return try {
        ArkDatabase(directory, bundle, AUTH_REPLAY_DB).use { db ->
            val archive = ArkVideoArchive(db)
            val modelStore = HarmonyModelStore(db, assetPrefix = "replay.auth.ai")
            val vault = HarmonyBiliVault(modelStore, slot = AUTH_ASSET_SLOT)
            runBlocking {
                val account = HarmonyBiliAccount(
                    vault = vault,
                    scope = this,
                    workerSourceProvider = { worker },
                    loopbackRoutes = AUTH_LOOPBACK_ROUTES
                )
                try {
                    when (phase) {
                        "seed" -> seedAuth(segments, worker, account, archive, vault)
                        "verify" -> verifyAuth(segments, account, archive, vault)
                        else -> error("auth phase")
                    }
                } finally {
                    account.close()
                    if (phase == "verify") {
                        runCatching { vault.clear() }
                    }
                }
            }
        }
    } catch (failure: Throwable) {
        val raw = failure.message.orEmpty()
            .replace("sessA%2C2026", "[redacted]")
            .replace("sessB%2C2026", "[redacted]")
            .replace("jctA2026", "[redacted]")
            .replace("jctB2026", "[redacted]")
        val message = raw.takeIf { it.isNotBlank() }?.take(160) ?: failure::class.simpleName
        "failed $phase $message"
    }
}
