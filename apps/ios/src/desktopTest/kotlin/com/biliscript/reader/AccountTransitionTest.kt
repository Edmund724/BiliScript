package com.biliscript.reader

import androidx.compose.runtime.*
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.test.*
import androidx.compose.ui.test.v2.runDesktopComposeUiTest
import com.biliscript.mobile.me.*
import com.biliscript.mobile.sample.SampleTheme
import com.biliscript.mobile.theme.ReaderThemeMode
import kotlinx.coroutines.awaitCancellation
import org.junit.Assert.*
import org.junit.Test

@OptIn(ExperimentalTestApi::class)
class AccountTransitionTest {
    private val first = AuthAccountState.Authenticated(41L, "原账号")
    private val next = AuthAccountState.Authenticated(42L, "新账号")
    private var displayed by mutableStateOf<AuthAccountState>(first)
    private var newer: AuthAccountState? = null
    private val loggedOut = mutableListOf<Long>()

    @Composable
    private fun Profile() {
        val logout = rememberAccountLogout(displayed)
        MeTabContent(
            accountState = displayed, onRefreshAccount = {}, onOpenAuthLogin = {}, onOpenWatchHistory = {},
            onOpenFavorites = {}, onOpenWatchLater = {}, onOpenSettings = {}, onRequestLogout = logout::request
        )
        logout.Dialog(current = { newer ?: displayed }) { loggedOut += it }
    }

    private fun withConfirmation(verify: ComposeUiTest.() -> Unit) {
        runDesktopComposeUiTest(width = 320, height = 760) {
            setContent { SampleTheme(ReaderThemeMode.LIGHT) { Profile() } }
            onNodeWithTag("me_item_logout").performScrollTo().performClick()
            onNodeWithText("退出 B 站账号？").assertIsDisplayed()
            verify()
        }
    }

    private fun ComposeUiTest.confirm() {
        onNode(hasText("退出登录") and hasAnyAncestor(isDialog())).performClick()
    }

    @Test fun accountSwitchCancelsTheOldDialogAndTheNewAccountCanAskAgain() = withConfirmation {
        runOnIdle { displayed = next }
        onNodeWithText("退出 B 站账号？").assertDoesNotExist()
        onNodeWithTag("me_item_logout").performScrollTo().performClick()
        confirm()
        runOnIdle { assertEquals(listOf(next.mid), loggedOut) }
    }

    @Test fun expiredAccountCannotKeepAConfirmationAfterRestoringTheSameIdentity() = withConfirmation {
        runOnIdle { displayed = AuthAccountState.Refreshing }
        onNodeWithText("退出 B 站账号？").assertDoesNotExist()
        runOnIdle { displayed = AuthAccountState.Anonymous }
        onNodeWithTag("me_account_login_row").assertExists()
        runOnIdle { displayed = first }
        onNodeWithText("退出 B 站账号？").assertDoesNotExist()
        runOnIdle { assertTrue(loggedOut.isEmpty()) }
    }

    @Test fun profileRefreshForTheSameAccountKeepsConfirmation() = withConfirmation {
        runOnIdle { displayed = first.copy(uname = "更新昵称") }
        confirm()
        runOnIdle { assertEquals(listOf(first.mid), loggedOut) }
    }

    @Test fun cancelKeepsTheAccountAndAllowsANewConfirmation() = withConfirmation {
        onNode(hasText("取消") and hasAnyAncestor(isDialog())).performClick()
        onNodeWithText("退出 B 站账号？").assertDoesNotExist()
        runOnIdle { assertTrue(loggedOut.isEmpty()) }
        onNodeWithTag("me_item_logout").performScrollTo().performClick()
        confirm()
        runOnIdle { assertEquals(listOf(first.mid), loggedOut) }
    }

    @Test fun newerSessionBeforeTheNextFrameCannotBeLoggedOutByTheStaleButton() = withConfirmation {
        runOnIdle { newer = next }
        confirm()
        onNodeWithText("退出 B 站账号？").assertDoesNotExist()
        runOnIdle { assertTrue(loggedOut.isEmpty()) }
    }

    private class Login {
        var account by mutableStateOf<AuthAccountState>(AuthAccountState.Refreshing)
        var paused by mutableStateOf(false)
        var active by mutableStateOf(true)
        var manual by mutableStateOf(false)
        var revision by mutableIntStateOf(0)
        var requests = 0

        @Composable
        fun Screen() {
            val qr = rememberAppleLoginQr(
                revision, account, paused, active, manual,
                request = {
                    val id = "test-" + ++requests
                    val session = checkNotNull(QrGenerateResult.parse(
                        "https://passport.bilibili.com/h5-app/passport/login/scan?qrcode_key=$id", id
                    ))
                    QrLoginUiState.Ready(session, ImageBitmap(48, 48))
                },
                poll = { awaitCancellation() }, login = { error("本次没有提交登录") }, onBack = {}
            )
            BiliLoginPage(
                accountState = account, qrState = qr, onBack = {}, onRefreshQr = { revision++ },
                onOpenRiskVerify = {}, onOpenOfficialWebLogin = {}, onOpenManualCookie = {},
                onRequestLogout = {}, webSubtitle = "官方网页登录", manualSubtitle = "手动登录", qrHint = null
            )
        }
    }

    @Test fun restoringAnAnonymousAccountLoadsTheFirstQrWithoutManualRefresh() {
        runDesktopComposeUiTest(width = 360, height = 760) {
            val login = Login()
            setContent { SampleTheme(ReaderThemeMode.LIGHT) { login.Screen() } }
            runOnIdle {
                assertEquals(0, login.requests)
                login.account = AuthAccountState.Anonymous
            }
            onNodeWithTag("auth_qr_image_box").assertIsDisplayed()
            runOnIdle { assertEquals(1, login.requests) }
            onNodeWithTag("auth_refresh_qr_icon").performClick()
            runOnIdle { assertEquals(2, login.requests) }
        }
    }

    @Test fun switchingAccountsCannotReviveAnEarlierCode() {
        runDesktopComposeUiTest(width = 360, height = 760) {
            val login = Login().apply { account = AuthAccountState.Anonymous }
            setContent { SampleTheme(ReaderThemeMode.LIGHT) { login.Screen() } }
            onNodeWithTag("auth_qr_image_box").assertIsDisplayed()
            runOnIdle { login.account = first }
            onNodeWithTag("auth_already_logged_in_card").assertIsDisplayed()
            runOnIdle { login.account = AuthAccountState.Anonymous }
            onNodeWithTag("auth_qr_image_box").assertIsDisplayed()
            runOnIdle { assertEquals(2, login.requests) }
        }
    }

    @Test fun aSuspendedAccountDoesNotIssueCodesUntilAccessResumes() {
        runDesktopComposeUiTest(width = 360, height = 760) {
            val login = Login().apply {
                account = AuthAccountState.Anonymous
                paused = true
            }
            setContent { SampleTheme(ReaderThemeMode.LIGHT) { login.Screen() } }
            onNodeWithText("账号访问已暂停，重试时会先恢复账号状态。").assertIsDisplayed()
            runOnIdle {
                assertEquals(0, login.requests)
                login.paused = false
                login.account = AuthAccountState.Refreshing
            }
            runOnIdle {
                assertEquals(0, login.requests)
                login.account = AuthAccountState.Anonymous
            }
            onNodeWithTag("auth_qr_image_box").assertIsDisplayed()
            runOnIdle { assertEquals(1, login.requests) }
        }
    }

    @Test fun inactiveAndManualLoginScreensDoNotRequestCodes() {
        runDesktopComposeUiTest(width = 360, height = 760) {
            val login = Login().apply { active = false }
            setContent { SampleTheme(ReaderThemeMode.DARK) { login.Screen() } }
            runOnIdle { login.account = AuthAccountState.Anonymous }
            runOnIdle {
                assertEquals(0, login.requests)
                login.active = true
                login.manual = true
            }
            runOnIdle {
                assertEquals(0, login.requests)
                login.manual = false
            }
            onNodeWithTag("auth_qr_image_box").assertIsDisplayed()
            runOnIdle { login.active = false }
            onNodeWithTag("auth_qr_image_box").assertDoesNotExist()
            runOnIdle { login.active = true }
            onNodeWithTag("auth_qr_image_box").assertIsDisplayed()
            runOnIdle { assertEquals(1, login.requests) }
        }
    }
}
