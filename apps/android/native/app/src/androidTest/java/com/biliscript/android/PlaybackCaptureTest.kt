package com.biliscript.android

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.KeyguardManager
import android.content.Intent
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioPlaybackCaptureConfiguration
import android.media.AudioRecord
import android.media.AudioTrack
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionConfig
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.ResultReceiver
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.sin
import kotlin.math.sqrt
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class PlaybackCaptureTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val app = instrumentation.targetContext
    private val args = InstrumentationRegistry.getArguments()
    private val rate = args.getString("probeRate", "16000").toInt()
    private val revoked = AtomicBoolean()

    private fun report(details: String) {
        instrumentation.sendStatus(2, Bundle().apply { putString("playbackProbe", details) })
    }

    @Test
    fun trustedClient() {
        val target = args.getString("playbackProbe")
        assumeTrue(target != null && target != "tone")
        check(isTrustedBiliClient(app, requireNotNull(target))) {
            "未找到签名匹配的 B 站客户端 $target，请安装官方客户端并核对包名。"
        }
        val uid = app.packageManager.getPackageUid(target, 0)
        report("target=$target uid=$uid 请授权，然后切回 B 站播放。")
        capture(uid, fixture = false) { recorder ->
            check(observe(recorder, 30, "client") > 0) {
                "30 秒内仅收到静音，请检查播放、静音设置和客户端采集限制。"
            }
        }
    }

    @Test
    fun controlledPlayback() {
        assumeTrue(args.getString("playbackProbe") == "tone")
        check(Build.HARDWARE in setOf("ranchu", "goldfish")) { "合成音源仅用于测试模拟器。" }
        capture(app.applicationInfo.uid, fixture = true) { recorder ->
            withTone(AudioAttributes.ALLOW_CAPTURE_BY_NONE) {
                check(observe(recorder, 2, "denied") == 0) { "采集到了禁止捕获的音频" }
            }
            withTone(AudioAttributes.ALLOW_CAPTURE_BY_ALL) { track ->
                check(observe(recorder, 2, "playing") > 0) { "未采集到测试音" }
                track.pause()
                observe(recorder, 1, "drain")
                check(observe(recorder, 2, "paused") == 0) { "暂停后仍有音频" }
                track.play()
                check(observe(recorder, 2, "resumed") > 0) { "恢复播放后未采集到测试音" }
            }
        }
    }

    private fun withTone(policy: Int, block: (AudioTrack) -> Unit) {
        val samples = ShortArray(4800) { (800 * sin(2 * PI * 440 * it / 48000)).toInt().toShort() }
        val track = AudioTrack.Builder()
            .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA)
                .setAllowedCapturePolicy(policy).build())
            .setAudioFormat(AudioFormat.Builder().setSampleRate(48000)
                .setChannelMask(AudioFormat.CHANNEL_OUT_MONO).setEncoding(AudioFormat.ENCODING_PCM_16BIT).build())
            .setTransferMode(AudioTrack.MODE_STATIC)
            .setBufferSizeInBytes(samples.size * 2)
            .build()
        try {
            check(track.write(samples, 0, samples.size) == samples.size)
            check(track.setLoopPoints(0, samples.size, -1) == AudioTrack.SUCCESS)
            track.play()
            block(track)
        } finally {
            track.release()
        }
    }

    private fun capture(uid: Int, fixture: Boolean, block: (AudioRecord) -> Unit) {
        require(rate == 16000 || rate == 48000)
        val manager = requireNotNull(app.getSystemService(MediaProjectionManager::class.java))
        val service = Intent(app, PlaybackProbeService::class.java)
        ActivityScenario.launch(ComponentActivity::class.java).use { scenario ->
            val consent = authorize(scenario, manager, fixture)
            val ready = CompletableFuture<Unit>()
            service.putExtra("ready", object : ResultReceiver(Handler(Looper.getMainLooper())) {
                override fun onReceiveResult(resultCode: Int, resultData: Bundle?) {
                    ready.complete(Unit)
                }
            })
            scenario.onActivity { it.startForegroundService(service) }
            try {
                ready.get(10, TimeUnit.SECONDS)
                val projection = requireNotNull(manager.getMediaProjection(Activity.RESULT_OK, consent))
                try {
                    projection.registerCallback(object : MediaProjection.Callback() {
                        override fun onStop() { revoked.set(true) }
                    }, Handler(Looper.getMainLooper()))
                    val input = recorder(projection, uid)
                    try {
                        check(input.state == AudioRecord.STATE_INITIALIZED) { "采集器初始化失败" }
                        input.startRecording()
                        check(input.recordingState == AudioRecord.RECORDSTATE_RECORDING) { "采集器未启动" }
                        report("recording uid=$uid rate=${input.sampleRate} channels=${input.channelCount}")
                        if (!fixture) scenario.onActivity { it.moveTaskToBack(true) }
                        block(input)
                    } finally {
                        input.release()
                    }
                } finally {
                    projection.stop()
                }
            } finally {
                app.stopService(service)
            }
        }
    }

    private fun authorize(
        scenario: ActivityScenario<ComponentActivity>,
        manager: MediaProjectionManager,
        fixture: Boolean
    ): Intent {
        val permission = CompletableFuture<Boolean>()
        scenario.onActivity {
            it.activityResultRegistry.register("record", ActivityResultContracts.RequestPermission()) { granted ->
                permission.complete(granted)
            }.launch(Manifest.permission.RECORD_AUDIO)
        }
        if (fixture) confirmFixtureDialog(permission, "com.google.android.permissioncontroller", "permission_allow_one_time_button")
        check(permission.get(45, TimeUnit.SECONDS)) { "未授权录音权限" }
        val consent = CompletableFuture<Intent?>()
        scenario.onActivity {
            val prompt = if (fixture && Build.VERSION.SDK_INT >= 34) {
                manager.createScreenCaptureIntent(MediaProjectionConfig.createConfigForDefaultDisplay())
            } else manager.createScreenCaptureIntent()
            it.activityResultRegistry.register("projection", ActivityResultContracts.StartActivityForResult()) { result ->
                consent.complete(result.data.takeIf { result.resultCode == Activity.RESULT_OK })
            }.launch(prompt)
        }
        if (fixture) confirmFixtureDialog(consent, "com.android.systemui", "android:id/button1")
        return checkNotNull(consent.get(45, TimeUnit.SECONDS)) { "用户取消了播放音频采集授权" }
    }

    private fun confirmFixtureDialog(result: CompletableFuture<*>, owner: String, button: String) {
        val automation = instrumentation.uiAutomation
        val deadline = SystemClock.elapsedRealtime() + 10_000
        val resource = if (':' in button) button else "$owner:id/$button"
        while (!result.isDone && SystemClock.elapsedRealtime() < deadline) {
            val root = automation.rootInActiveWindow ?: continue
            if (root.packageName != owner) continue
            val node = root.findAccessibilityNodeInfosByViewId(resource).singleOrNull() ?: continue
            if (node.isEnabled && node.performAction(AccessibilityNodeInfo.ACTION_CLICK)) return
        }
        check(result.isDone) { "测试模拟器未找到系统授权按钮 $resource" }
    }

    @SuppressLint("MissingPermission")
    private fun recorder(projection: MediaProjection, uid: Int): AudioRecord {
        val config = AudioPlaybackCaptureConfiguration.Builder(projection).addMatchingUid(uid).build()
        val mono = AudioFormat.CHANNEL_IN_MONO
        val pcm = AudioFormat.ENCODING_PCM_16BIT
        val minBytes = AudioRecord.getMinBufferSize(rate, mono, pcm)
        check(minBytes > 0) { "设备不支持 $rate Hz 单声道 PCM16" }
        return AudioRecord.Builder()
            .setAudioFormat(AudioFormat.Builder().setSampleRate(rate).setChannelMask(mono).setEncoding(pcm).build())
            .setBufferSizeInBytes(maxOf(minBytes * 2, rate / 2))
            .setAudioPlaybackCaptureConfig(config)
            .build()
    }

    private fun observe(input: AudioRecord, seconds: Int, stage: String): Int {
        val power = requireNotNull(app.getSystemService(PowerManager::class.java))
        val keyguard = requireNotNull(app.getSystemService(KeyguardManager::class.java))
        val buffer = ShortArray(rate / 20)
        var maximum = 0
        repeat(seconds) { second ->
            val deadline = SystemClock.elapsedRealtime() + 3000
            var samples = 0
            var peak = 0
            var energy = 0.0
            while (samples < rate) {
                check(!revoked.get() && power.isInteractive && !keyguard.isKeyguardLocked) { "授权已撤销或设备已锁定" }
                check(SystemClock.elapsedRealtime() < deadline) { "采样不足，3 秒内仅读到 $samples 个样本" }
                val n = input.read(buffer, 0, minOf(rate - samples, buffer.size))
                check(n >= 0) { "读取音频失败，AudioRecord 错误码 $n" }
                for (i in 0 until n) {
                    val value = buffer[i].toInt()
                    peak = maxOf(peak, abs(value))
                    energy += value * value
                }
                samples += n
            }
            val rms = sqrt(energy / samples).toInt()
            report("stage=$stage second=${second + 1} samples=$samples rms=$rms peak=$peak")
            maximum = maxOf(maximum, rms)
        }
        return maximum
    }
}
