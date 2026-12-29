package com.biliscript.mobile.reader

import com.biliscript.mobile.core.JsFunctions
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject

internal class MobileSettings {
    private class Section(val key: String) {
        var revision = 0
    }

    private val config = Section(MobileStorage.CONFIG)
    private val speech = Section(SPEECH)

    fun replaced() {
        config.revision++
        speech.revision++
    }

    fun install(store: MobileStorage, host: JsFunctions) {
        fun bind(section: Section, snapshot: String, save: String) {
            host.function(snapshot) {
                try {
                    store.serialized {
                        val value = store.read("local", section.key)
                        """{"revision":${section.revision},"value":$value}"""
                    }
                } catch (_: Exception) {
                    "本机设置读取失败，请检查系统密钥状态后重试。"
                }
            }
            host.function(save) { args ->
                try {
                    store.serialized {
                        if ((args[0] as Number).toDouble() != section.revision.toDouble()) {
                            return@serialized "设置已被其他任务修改，请重新打开设置后再保存。"
                        }
                        val data = args[1] as String
                        require(Json.parseToJsonElement(data) is JsonObject)
                        // 写入后还可能在裁剪缓存时失败，旧版本不能再覆盖这次写入。
                        section.revision++
                        store.persist("local", listOf(LocalRecord(section.key, data)))
                        section.revision.toDouble()
                    }
                } catch (_: Exception) {
                    "本机设置保存失败，请检查设备存储空间和系统密钥状态。"
                }
            }
        }
        bind(config, "settingsSnapshot", "saveSettings")
        bind(speech, "speechSnapshot", "saveSpeech")
    }

    companion object {
        const val SPEECH = "androidSpeech"
    }
}

internal fun MobileStorage.installSettings(host: JsFunctions) = settings.install(this, host)
