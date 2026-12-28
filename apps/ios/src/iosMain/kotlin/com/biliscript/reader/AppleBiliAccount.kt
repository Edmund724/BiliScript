package com.biliscript.reader

import androidx.compose.runtime.*
import com.biliscript.mobile.me.AuthAccountState
import kotlinx.coroutines.*
import platform.Foundation.NSUserDefaults

private class AppleBiliRead(private val permit: BiliPermit, private val access: BiliAccess) : BiliRequestSession {
    override fun cookieFor(url: String, method: String) = permit.cookieFor(url, method, access)
    override fun checkActive() = permit.checkActive()
    override fun inspect(status: Int, body: ByteArray) = permit.inspect(status, body)
}

// 同一账号的目录、预览和历史共用一个引擎。账号变更时连同 WBI 缓存和在途请求一起释放。
@OptIn(DelicateCoroutinesApi::class, ExperimentalCoroutinesApi::class)
private class AccountWorker(credentials: BiliCredentials, onStop: (AccountWorker, BiliSuspension) -> Unit) {
    val permit = BiliPermit(credentials) { cause -> onStop(this, cause) }
    val videoSession: BiliRequestSession = AppleBiliRead(permit, BiliAccess.VIDEO)
    private val source = PublicVideo(biliSession = AppleBiliRead(permit, BiliAccess.LIBRARY))
    private val thread = newSingleThreadContext("BiliScript-Account")
    private val reader = CoreReader(thread, source, ::installAppleBindings)
    val library = BiliAccountLibrary(reader, permit)

    fun close() {
        permit.revoke(BiliSuspension.CLOSED)
        source.close()
        CoroutineScope(Dispatchers.Default).launch {
            try {
                reader.close()
            } finally {
                thread.close()
            }
        }
    }
}

private const val CLEAR_PENDING = "biliAccountClearPending"

internal class AppleBiliAccount {
    private val scope = MainScope()
    private val preferences = NSUserDefaults.standardUserDefaults
    private var worker by mutableStateOf<AccountWorker?>(null)
    private var closing = false
    private var refreshing = false
    private var signingIn = false
    var state by mutableStateOf<AuthAccountState>(AuthAccountState.Refreshing)
        private set
    var notice by mutableStateOf<String?>(null)
        private set
    var paused by mutableStateOf(false)
        private set
    val library get() = worker?.library

    init { restore() }

    fun videoSession(): BiliRequestSession? = worker?.takeIf { it.permit.suspension == null }?.videoSession

    private fun makeWorker(credentials: BiliCredentials) = AccountWorker(credentials) { client, cause ->
        if (cause != BiliSuspension.CLOSED) scope.launch {
            if (worker === client) {
                if (cause == BiliSuspension.EXPIRED) logout(expired = true) else {
                    release()
                    state = AuthAccountState.Anonymous
                    paused = true
                    notice = cause.message
                }
            }
        }
    }

    private fun release() {
        worker?.close()
        worker = null
    }

    fun restore() {
        if (closing || worker != null) return
        if (preferences.boolForKey(CLEAR_PENDING)) {
            logout()
            return
        }
        paused = false
        notice = null
        state = AuthAccountState.Refreshing
        scope.launch {
            try {
                val saved = withContext(Dispatchers.Default) { AppleBiliVault.load() }
                if (saved == null) {
                    state = AuthAccountState.Anonymous
                } else {
                    worker = makeWorker(saved.first)
                    state = saved.second
                    refresh()
                }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                state = AuthAccountState.Anonymous
                paused = true
                notice = "无法读取 B 站账号。请解锁设备后重试。"
            }
        }
    }

    fun refresh() {
        val client = worker ?: return
        if (refreshing) return
        refreshing = true
        scope.launch {
            try {
                val result = client.library.profile()
                if (worker !== client || client.permit.suspension != null) return@launch
                result.onSuccess { state = it }.onFailure { notice = it.message }
            } finally {
                refreshing = false
            }
        }
    }

    suspend fun login(credentials: BiliCredentials): String? {
        if (closing || state != AuthAccountState.Anonymous || paused) return "账号状态已变化，请返回后重试。"
        if (signingIn) return "正在核实 B 站账号，请稍后重试。"
        val client = makeWorker(credentials)
        signingIn = true
        try {
            val profile = client.library.profile().getOrElse {
                return it.message ?: "无法核实 B 站账号，请检查网络后重试。"
            }
            currentCoroutineContext().ensureActive()
            if (closing || worker != null) return "账号状态已变化，请返回后重试。"
            // 完成显式提交后，钥匙串写入与界面身份切换不可被页面销毁拆开。
            withContext(NonCancellable) {
                withContext(Dispatchers.Default) { AppleBiliVault.save(credentials, profile) }
                if (!closing) {
                    worker = client
                    state = profile
                    notice = null
                }
            }
            return null
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            return "B 站账号未保存，请解锁设备并检查钥匙串权限后重试。"
        } finally {
            signingIn = false
            if (worker !== client) client.close()
        }
    }

    fun logout(expired: Boolean = false) {
        release()
        state = AuthAccountState.Refreshing
        paused = false
        notice = null
        // 设备锁定可能阻止删除。重启时优先重试清除，不能恢复用户已退出的账号。
        preferences.setBool(true, forKey = CLEAR_PENDING)
        scope.launch {
            try {
                withContext(Dispatchers.Default) { AppleBiliVault.clear() }
                preferences.removeObjectForKey(CLEAR_PENDING)
                if (expired) notice = BiliSuspension.EXPIRED.message
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                paused = true
                notice = "已停止账号访问，钥匙串中的登录凭据尚未清除。请解锁后重试。"
            } finally {
                state = AuthAccountState.Anonymous
            }
        }
    }

    fun dismissNotice() { notice = null }

    fun close() {
        closing = true
        release()
        scope.cancel()
    }
}
