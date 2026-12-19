# 安卓端上手指南

从 B 站分享视频到 BiliScript，就能把带时间戳的字幕发给常用 AI。也可以直接在 BiliScript 里读字幕、看总结、继续追问。

## 下载安装

1. 用 Android 10 及以上的 `arm64-v8a` 设备打开 [GitHub Releases](https://github.com/Edmund724/BiliScript/releases)。
2. 展开版本下方的 **Assets**，下载 `BiliScript-v<版本号>-Android.apk`。如果最新版本只有 ZIP，往下找最近一个带 APK 的版本。
3. 打开 APK，按系统提示允许当前浏览器或文件管理器安装应用。以后下载相同签名的新版 APK 即可覆盖升级。

## 把字幕发给常用 AI

在 B 站打开有公开字幕的视频，点「分享」，选择 BiliScript。首次使用默认会询问接收应用。选好 AI 应用后，检查内容并发送，在该应用里查看回答。

BiliScript 会附上视频标题、UP 主、链接、当前分 P 的原文字幕和摘要提示词。读取公开字幕无需登录 B 站，复制或转发无需在 BiliScript 配置 API Key。

- **输入框里没有字幕？** 在「设置 → 视频总结」把「交付方式」改为「复制并打开」，切到 AI 应用后手动粘贴。
- **只想复制？** 把「视频打开方式」改为「复制字幕和提示词」。内容过长时，可按提示改用完整的 TXT 文件。

## 在应用内读字幕

在「设置 → 视频总结 → 视频打开方式」选择「应用内打开」，再从 B 站分享视频。临时查看某个视频的字幕，也可以长按 BiliScript 视频列表中的条目。

点顶部的「字幕」，按时间戳对照视频原文。想转发字幕，点搜索框右侧的「字幕选项」，选择「分享到 AI App」。

在平板或折叠屏上调整窗口大小，书架和片单会按可用宽度重新排列，阅读进度、对话草稿和设置状态会保留。外接键盘也可使用快捷键。

以下截图使用同一段关于日落的示例字幕和预设回答。点击图片可查看原图。

<div class="android-screens">
  <a href="../assets/android/transcript.png"><img src="../assets/android/transcript.png" width="280" alt="按时间戳排列的日落视频字幕" /></a>
  <a href="../assets/android/share.png"><img src="../assets/android/share.png" width="280" alt="字幕选项中的复制和分享入口" /></a>
</div>

## 看视频总结，继续追问

在「设置 → AI 模型平台」添加平台并选好模型。应用内总结和对话会使用该平台的额度。

如果电脑上已配置浏览器扩展，可以在安卓端「设置 → 凭据迁移」生成 12 位一次性接收码。在扩展的「设置 → 凭据迁移」输入接收码，核对指纹后生成加密二维码。用安卓端扫码，逐项确认要导入的 AI 和语音转写配置。

在字幕页点顶部的「对话」，看完总结后，点推荐问题或输入自己的问题。例如，了解日落时天空变红的原因后，可以接着问「那为什么中午的天空是蓝色的？」

<div class="android-screens">
  <a href="../assets/android/summary.png"><img src="../assets/android/summary.png" width="280" alt="日落视频的总结和推荐问题" /></a>
  <a href="../assets/android/chat.png"><img src="../assets/android/chat.png" width="280" alt="根据视频内容追问正午天空呈蓝色的原因" /></a>
</div>

## 切回播放器后继续阅读

在「设置 → 外观与排版 → 快捷伴读」开启「伴读悬浮球」，按系统提示允许悬浮显示。分享视频后切回播放器，点悬浮球即可再次打开刚才分享的分 P。
