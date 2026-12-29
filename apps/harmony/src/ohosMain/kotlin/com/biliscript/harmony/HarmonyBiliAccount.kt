@file:OptIn(
    kotlinx.coroutines.DelicateCoroutinesApi::class,
    kotlinx.coroutines.ExperimentalCoroutinesApi::class
)

package com.biliscript.harmony

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.biliscript.mobile.core.BILI_API_ORIGIN
import com.biliscript.mobile.core.BILI_LIBRARY_READ_PATHS
import com.biliscript.mobile.me.*
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.serialization.json.*

private const val BILI_CLEAR_PENDING_KEY = "bili_account_clear_pending"
private const val BILI_VAULT_ENDPOINT = BILI_API_ORIGIN

internal class HarmonyBiliVault(
    private val settingsStore: HarmonyModelStore,
    slot: String = "harmony.bili.session"
) {
    private val asset = ServiceAsset(slot, hashed = true)

    fun isClearPending(): Boolean = settingsStore.readRawSetting(BILI_CLEAR_PENDING_KEY) == "1"

    fun setClearPending(pending: Boolean) {
        settingsStore.writeRawSetting(BILI_CLEAR_PENDING_KEY, if (pending) "1" else "0")
    }

    fun save(credentials: HarmonyBiliCredentials, profile: AuthAccountState.Authenticated) {
        asset.save(BILI_VAULT_ENDPOINT, credentials.encode(profile))
        setClearPending(false)
    }

    fun load(): Pair<HarmonyBiliCredentials, AuthAccountState.Authenticated>? {
        val ref = asset.reference(BILI_VAULT_ENDPOINT) ?: return null
        val raw = asset.resolve(BILI_VAULT_ENDPOINT, ref) ?: return null
        return HarmonyBiliCredentials.decode(raw)
    }

    fun clear() {
        asset.remove()
        setClearPending(false)
    }
}

private const val PERSONAL_LIBRARY_JS = """
    switch (input.source) {
        case "profile":
            return JSON.stringify(await biliscriptCore.auth.probeAccount());
        case "history":
            return JSON.stringify(await biliscriptCore.watchHistory.query(input));
        case "preview":
            return JSON.stringify(await biliscriptCore.auth.queryFolderPreview(input.id, input.kind));
        default:
            return JSON.stringify(await biliscriptCore.collections.query(input));
    }
"""

// 个人库请求各自在 JSVM 线程释放 HTTP 状态，账号线程只负责撤销协程。
internal class HarmonyBiliLibrary(
    private val workerSource: String,
    val permit: HarmonyBiliPermit,
    private val loopbackRoutes: Map<String, String> = emptyMap()
) {
    private val librarySession = permit.asSession(HarmonyBiliAccess.LIBRARY)
    private val requests = MutableStateFlow(emptySet<Job>())

    fun cancelAll() {
        requests.value.forEach { it.cancel() }
    }

    private suspend fun <T> read(
        source: String,
        fallback: String,
        params: JsonObjectBuilder.() -> Unit = {},
        parse: (String) -> T
    ): Result<T> = try {
        permit.checkActive()
        val raw = withIsolatedJsvm(
            workerSource = workerSource,
            name = "BiliScript-BiliLib",
            installExtra = { scope, js ->
                val job = scope.coroutineContext.job
                requests.update { it + job }
                job.invokeOnCompletion { requests.update { it - job } }
                permit.checkActive()
                HarmonyHttp(
                    scope = scope,
                    asset = null,
                    responses = null,
                    biliSession = librarySession,
                    allowedPaths = BILI_LIBRARY_READ_PATHS,
                    loopbackRoutes = loopbackRoutes
                ).let { http ->
                    http.install(js)
                    AutoCloseable { http.close() }
                }
            }
        ) { js ->
            js.evaluateWorkerJson(
                buildJsonObject {
                    put("source", source)
                    params()
                },
                PERSONAL_LIBRARY_JS
            )
        }
        permit.checkActive()
        Result.success(parse(raw))
    } catch (failure: Exception) {
        currentCoroutineContext().ensureActive()
        if (failure is CancellationException && permit.suspension == null) throw failure
        Result.failure(IllegalStateException(permit.suspension?.message ?: fallback))
    }

    suspend fun profile(): Result<AuthAccountState.Authenticated> =
        read("profile", "无法核实 B 站账号，请检查网络后重试。") { raw ->
            val obj = Json.parseToJsonElement(raw).jsonObject
            check(obj["isLogin"]?.jsonPrimitive?.booleanOrNull == true) { "账号未登录" }
            check(obj["mid"]?.jsonPrimitive?.longOrNull == permit.mid) { "账号身份不一致" }
            val name = obj["uname"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty().ifEmpty { "UID ${permit.mid}" }
            val face = obj["face"]?.jsonPrimitive?.contentOrNull?.trim()?.ifEmpty { null }
            AuthAccountState.Authenticated(permit.mid, name, face)
        }

    suspend fun folders(): Result<List<PersonalFolderItem>> =
        read("folders", "收藏目录加载失败，请检查网络后重试。", parse = ::parsePersonalFolders)

    suspend fun preview(folder: PersonalFolderItem): Result<List<PersonalLibraryItem>> =
        read("preview", "收藏预览加载失败，请刷新目录。", {
            put("id", folder.id)
            put("kind", folder.kind)
        }) { parsePersonalLibraryPage(it).items }

    suspend fun videos(folder: PersonalFolderItem, page: Int, keyword: String): Result<PersonalLibraryPage> =
        read("folder", "收藏列表加载失败，请检查网络后重试。", {
            put("folder", folderQueryIdentifier(folder))
            put("page", page)
            put("pageSize", 20)
            if (keyword.isNotBlank()) put("keyword", keyword)
        }, ::parsePersonalLibraryPage)

    suspend fun watchLater(page: Int, size: Int, keyword: String): Result<PersonalLibraryPage> =
        read("watchlater", "稍后再看加载失败，请检查网络后重试。", {
            put("page", page)
            put("pageSize", size)
            if (keyword.isNotBlank()) put("keyword", keyword)
        }, ::parsePersonalLibraryPage)

    suspend fun history(cursor: WatchHistoryCursor?, size: Int): Result<WatchHistoryPage> =
        read("history", "观看历史加载失败，请检查网络后重试。", {
            put("pageSize", size)
            cursor?.let {
                put("max", it.max)
                put("viewAt", it.viewAt)
                put("business", it.business)
            }
        }, ::parseWatchHistoryPage)
}

internal class HarmonyAccountWorker(
    credentials: HarmonyBiliCredentials,
    workerSource: String,
    loopbackRoutes: Map<String, String>,
    onStop: (HarmonyAccountWorker, HarmonyBiliSuspension) -> Unit
) {
    val permit = HarmonyBiliPermit(credentials) { cause -> onStop(this, cause) }
    val videoSession: HarmonyBiliRequestSession = permit.asSession(HarmonyBiliAccess.VIDEO)
    val library = HarmonyBiliLibrary(workerSource, permit, loopbackRoutes)

    fun close(cause: HarmonyBiliSuspension = HarmonyBiliSuspension.CLOSED) {
        permit.revoke(cause)
        library.cancelAll()
    }
}

internal class HarmonyBiliAccount(
    private val vault: HarmonyBiliVault,
    private val scope: CoroutineScope,
    private val workerSourceProvider: () -> String?,
    private val loopbackRoutes: Map<String, String> = emptyMap()
) {
    private var worker by mutableStateOf<HarmonyAccountWorker?>(null)
    private var closing = false
    private var refreshing = false
    private var signingIn: HarmonyAccountWorker? = null

    var state by mutableStateOf<AuthAccountState>(AuthAccountState.Anonymous)
        private set
    var notice by mutableStateOf<String?>(null)
        private set
    var paused by mutableStateOf(false)
        private set

    val library: HarmonyBiliLibrary? get() = worker?.library

    fun videoSession(): HarmonyBiliRequestSession? =
        worker?.takeIf { it.permit.suspension == null }?.videoSession

    private fun makeWorker(credentials: HarmonyBiliCredentials, source: String): HarmonyAccountWorker =
        HarmonyAccountWorker(credentials, source, loopbackRoutes) { client, cause ->
            if (cause != HarmonyBiliSuspension.CLOSED) {
                scope.launch {
                    if (worker === client) {
                        if (cause == HarmonyBiliSuspension.EXPIRED) {
                            logoutSync(expired = true)
                        } else {
                            release(cause)
                            state = AuthAccountState.Anonymous
                            paused = true
                            notice = cause.message
                        }
                    }
                }
            }
        }

    private fun release(cause: HarmonyBiliSuspension = HarmonyBiliSuspension.CLOSED) {
        signingIn?.close()
        signingIn = null
        worker?.close(cause)
        worker = null
    }

    suspend fun restoreSync() {
        if (closing || worker != null) return
        if (vault.isClearPending()) {
            logoutSync()
            return
        }
        val source = workerSourceProvider()
        paused = false
        notice = null
        state = AuthAccountState.Refreshing
        try {
            val saved = vault.load()
            if (saved == null) {
                state = AuthAccountState.Anonymous
                return
            }
            if (source.isNullOrBlank()) {
                state = saved.second
                return
            }
            val client = makeWorker(saved.first, source)
            worker = client
            state = saved.second
            refreshSync()
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            state = AuthAccountState.Anonymous
            paused = true
            notice = "无法读取 B 站账号。请解锁设备后重试。"
        }
    }

    fun restore() {
        scope.launch { restoreSync() }
    }

    suspend fun refreshSync() {
        val client = worker ?: return
        if (refreshing) return
        refreshing = true
        try {
            val result = client.library.profile()
            if (worker !== client || client.permit.suspension != null) return
            result.onSuccess { state = it }.onFailure { notice = it.message }
        } finally {
            refreshing = false
        }
    }

    fun refresh() {
        scope.launch { refreshSync() }
    }

    // UI 发起的登录与恢复、退出在同一账号线程提交，保留发起页面的取消信号。
    suspend fun login(credentials: HarmonyBiliCredentials): String? =
        withContext(scope.coroutineContext.minusKey(Job)) { verifyLogin(credentials) }

    private suspend fun verifyLogin(credentials: HarmonyBiliCredentials): String? {
        if (closing) return "账号状态已变化，请返回后重试。"
        if (signingIn != null) return "正在核实 B 站账号，请稍后重试。"
        val source = workerSourceProvider() ?: return "核心运行环境尚未就绪，请稍后重试。"
        val client = makeWorker(credentials, source)
        signingIn = client
        try {
            val profile = client.library.profile().getOrElse {
                return it.message ?: "无法核实 B 站账号，请检查网络后重试。"
            }
            currentCoroutineContext().ensureActive()
            if (closing || signingIn !== client) return "账号状态已变化，请返回后重试。"
            vault.save(credentials, profile)
            worker?.close()
            worker = client
            state = profile
            paused = false
            notice = null
            return null
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            return "B 站账号未保存，请检查系统安全存储后重试。"
        } finally {
            if (signingIn === client) signingIn = null
            if (worker !== client) client.close(HarmonyBiliSuspension.CLOSED)
        }
    }

    suspend fun logoutSync(expired: Boolean = false) {
        release(if (expired) HarmonyBiliSuspension.EXPIRED else HarmonyBiliSuspension.CLOSED)
        state = AuthAccountState.Refreshing
        paused = false
        notice = null
        vault.setClearPending(true)
        try {
            vault.clear()
            if (expired) notice = HarmonyBiliSuspension.EXPIRED.message
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            paused = true
            notice = "已停止账号访问，安全存储中的登录凭据尚未清除。请解锁后重试。"
        } finally {
            state = AuthAccountState.Anonymous
        }
    }

    fun logout(expired: Boolean = false) {
        scope.launch { logoutSync(expired) }
    }

    fun dismissNotice() {
        notice = null
    }

    fun close() {
        closing = true
        release(HarmonyBiliSuspension.CLOSED)
    }
}
