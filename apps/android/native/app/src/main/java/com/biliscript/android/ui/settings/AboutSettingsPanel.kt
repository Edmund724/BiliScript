package com.biliscript.android.ui.settings

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import com.biliscript.android.model.AboutInfoModel
import com.biliscript.android.model.ReleaseCheckCandidateModel
import com.biliscript.android.model.ReleaseCheckResultModel
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.theme.BiliAppIcon
import com.biliscript.mobile.settings.AboutDetails
import com.biliscript.mobile.settings.AboutDisclaimer
import com.biliscript.mobile.settings.AboutLink
import com.biliscript.mobile.settings.AboutSettings
import com.biliscript.mobile.settings.AboutUpdate
import kotlinx.coroutines.launch

private val ReleaseCheckCandidateModel.fromCnb: Boolean
    get() = Uri.parse(htmlUrl).host == "cnb.cool"

@Composable
internal fun AboutSettingsPanel(
    store: ReaderStore,
    versionName: String,
    versionCode: Long,
    modifier: Modifier = Modifier
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()

    var aboutInfo by remember { mutableStateOf<AboutInfoModel?>(null) }
    var checkingUpdate by remember { mutableStateOf(false) }
    var updateResult by remember { mutableStateOf<ReleaseCheckResultModel?>(null) }
    var linkError by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(store) {
        store.loadAboutInfo().onSuccess { info -> aboutInfo = info }
    }

    fun openExternalUrl(url: String) {
        linkError = null
        val opened = launchExternalBrowser(context, url)
        if (!opened) {
            linkError = "未找到可用的浏览器打开外部链接。"
        }
    }

    fun copyDiagnosticVersion(): Boolean {
        val clipboard = context.getSystemService(ClipboardManager::class.java) ?: return false
        val diagnostic = formatAndroidDiagnosticInfo(versionName, versionCode)
        clipboard.setPrimaryClip(ClipData.newPlainText("BiliScript Version", diagnostic))
        return true
    }

    fun runUpdateCheck() {
        if (checkingUpdate) return
        checkingUpdate = true
        updateResult = null
        linkError = null
        scope.launch {
            val result = store.checkForUpdates(versionName)
            updateResult = result.getOrElse {
                ReleaseCheckResultModel.Failure(
                    reason = "network",
                    message = "检查更新失败，请稍后重试或前往 Releases 查看。",
                    releasesUrl = ReleaseCheckCandidateModel.DEFAULT_RELEASES_URL
                )
            }
            checkingUpdate = false
        }
    }

    val info = aboutInfo
    AboutSettings(
        appName = info?.appName ?: "BiliScript",
        tagline = info?.tagline ?: "Android 原生视频伴读工作台",
        versionName = versionName,
        info = remember(info) { info?.details() },
        onCopyVersion = ::copyDiagnosticVersion,
        onOpenUrl = ::openExternalUrl,
        appIcon = { BiliAppIcon() },
        modifier = modifier,
        linkError = linkError,
        checkingUpdate = checkingUpdate,
        updateResult = remember(updateResult) { updateResult?.notice() },
        onCheckUpdate = ::runUpdateCheck
    )
}

private fun AboutInfoModel.details() = AboutDetails(
    licenseName = licenseName,
    licenseText = licenseText,
    licenseUrl = licenseUrl,
    links = links.map { AboutLink(it.label, it.subtitle, it.url, it.id) },
    attributions = attributions.map { AboutLink(it.name, it.role, it.url) },
    disclaimers = disclaimers.map { AboutDisclaimer(it.title, it.body) }
)

private fun ReleaseCheckResultModel.notice(): AboutUpdate = when (this) {
    is ReleaseCheckResultModel.UpToDate -> {
        val datePart = latest.publishedDate.takeIf { it.isNotBlank() }?.let { " · $it" }.orEmpty()
        AboutUpdate.Current(
            if (latest.fromCnb) "CNB 暂无更新（当前 v$currentVersion）" else "已是最新版本（v$currentVersion$datePart）"
        )
    }
    is ReleaseCheckResultModel.UpdateAvailable -> {
        val datePart = latest.publishedDate.takeIf { it.isNotBlank() }?.let { " · $it" }.orEmpty()
        AboutUpdate.Available(
            label = "发现新版本 v${latest.version}$datePart",
            title = latest.title,
            summary = latest.summary,
            action = if (latest.fromCnb) "前往 CNB 下载" else "前往 GitHub Releases 下载",
            url = latest.htmlUrl
        )
    }
    is ReleaseCheckResultModel.NoMatchingRelease -> AboutUpdate.Notice(
        label = "未找到可用的 Android 安装包",
        message = message,
        action = "前往 GitHub Releases",
        url = releasesUrl,
        retry = false
    )
    is ReleaseCheckResultModel.Failure -> AboutUpdate.Notice(
        label = "检查更新未完成",
        message = message,
        action = "前往 Releases 手动查看",
        url = releasesUrl,
        retry = true
    )
}

internal fun launchExternalBrowser(context: Context, url: String): Boolean {
    val uri = runCatching { Uri.parse(url) }.getOrNull() ?: return false
    if (uri.scheme != "https" && uri.scheme != "http") return false
    val intent = Intent(Intent.ACTION_VIEW, uri).apply {
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }
    return runCatching {
        context.startActivity(intent)
        true
    }.getOrDefault(false)
}
