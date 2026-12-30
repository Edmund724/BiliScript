package com.biliscript.android

import com.biliscript.mobile.core.CNB_RELEASES_URL
import com.biliscript.mobile.core.GITHUB_RELEASES_LIST_API_URL
import com.biliscript.mobile.core.GITHUB_RELEASE_ACCEPT_HEADER
import com.biliscript.mobile.core.ReleaseCheckResult
import com.biliscript.mobile.core.buildCnbReleaseResult
import com.biliscript.mobile.core.classifyGitHubReleaseFetchFailure
import com.biliscript.mobile.core.classifyGitHubReleaseHttpFailure
import com.biliscript.mobile.core.evaluateGitHubReleasesJson
import com.biliscript.mobile.core.parseCnbLatestTag
import java.io.InterruptedIOException
import java.net.URI
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.withTimeout

private const val RELEASE_CHECK_TIMEOUT_MS = 10_000L
private const val GITHUB_TIMEOUT_MS = 6_000L

private suspend fun checkGitHubRelease(http: NativeHttp, currentVersion: String): ReleaseCheckResult = try {
    val response = http.requestRaw(
        url = GITHUB_RELEASES_LIST_API_URL,
        method = "GET",
        headers = mapOf("Accept" to GITHUB_RELEASE_ACCEPT_HEADER),
        credentials = "omit",
        timeoutMs = GITHUB_TIMEOUT_MS,
        readBody = true
    )
    if (response.status !in 200..299) {
        classifyGitHubReleaseHttpFailure(response.status, response.headers)
    } else {
        evaluateGitHubReleasesJson(
            payloadText = response.body.decodeToString(),
            currentVersion = currentVersion,
            requireApkAsset = true
        )
    }
} catch (cancelled: CancellationException) {
    throw cancelled
} catch (error: Exception) {
    val isTimeout = error is InterruptedIOException ||
        (error.message?.contains("timeout", ignoreCase = true) == true) ||
        (error.message?.contains("timed out", ignoreCase = true) == true)
    classifyGitHubReleaseFetchFailure(isTimeout)
}

private suspend fun checkCnbRelease(http: NativeHttp, currentVersion: String): ReleaseCheckResult.UpdateStatus? {
    val latest = http.requestRaw(
        url = "$CNB_RELEASES_URL/latest",
        method = "HEAD",
        credentials = "omit",
        redirect = "error",
        timeoutMs = RELEASE_CHECK_TIMEOUT_MS,
        readBody = false
    )
    val location = latest.headers["location"] ?: return null
    if (latest.status !in setOf(301, 302, 303, 307, 308)) return null
    val htmlUrl = URI(CNB_RELEASES_URL).resolve(location).toString()
    val tagName = parseCnbLatestTag(htmlUrl) ?: return null
    val result = buildCnbReleaseResult(tagName, htmlUrl, currentVersion) ?: return null

    val apk = http.requestRaw(
        url = "$CNB_RELEASES_URL/download/$tagName/BiliScript-$tagName-Android.apk",
        method = "HEAD",
        credentials = "omit",
        redirect = "error",
        timeoutMs = RELEASE_CHECK_TIMEOUT_MS,
        readBody = false
    )
    val mime = apk.headers["content-type"]?.substringBefore(';')?.trim()?.lowercase()
    if (apk.status != 200 ||
        mime != "application/vnd.android.package-archive" ||
        apk.headers["content-length"] == "0"
    ) {
        return null
    }
    return result
}

internal suspend fun checkAndroidUpdate(http: NativeHttp, currentVersion: String?, fallbackVersion: String): String {
    val normalizedCurrent = currentVersion?.trim()?.takeIf { it.isNotEmpty() } ?: fallbackVersion
    val result = try {
        withTimeout(RELEASE_CHECK_TIMEOUT_MS) {
            val github = checkGitHubRelease(http, normalizedCurrent)
            if (github is ReleaseCheckResult.UpdateStatus) return@withTimeout github
            val cnb = try {
                checkCnbRelease(http, normalizedCurrent)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                null
            }
            val retryCode = when (github) {
                is ReleaseCheckResult.Failure -> (github.statusCode ?: github.reason).toString()
                else -> null
            }
            if (cnb != null) return@withTimeout cnb.withRetryCode(retryCode)
            val fallbackMessage = if (github is ReleaseCheckResult.NoMatchingRelease) {
                "GitHub 最近 30 条发布中未找到正式 APK，CNB 也未能确认安装包。请手动查看发行页。"
            } else {
                "暂时无法从 GitHub 和 CNB 确认最新版本，请稍后重试或手动查看发行页。"
            }
            github.withRetryCode(retryCode, fallbackMessage)
        }
    } catch (_: TimeoutCancellationException) {
        classifyGitHubReleaseFetchFailure(isTimeout = true)
    }
    return result.toJson()
}
