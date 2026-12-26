# 安卓端上手指南

从 B 站分享视频到 BiliScript，就能把带时间戳的字幕发给常用 AI。也可以直接在 BiliScript 里读字幕、看总结、继续追问。

## 下载安装

<div class="android-download" data-android-download>
<p>用 Android 10 及以上的 <code>arm64-v8a</code> 设备打开 <a href="https://cnb.cool/Edmund724/BiliScript/-/releases">CNB Releases</a>（中国大陆优先）或 <a href="https://github.com/Edmund724/BiliScript/releases">GitHub Releases</a>，展开对应版本的附件，下载 <code>BiliScript-v&lt;版本号&gt;-Android.apk</code>，并核对发行说明中的 SHA-256 校验值。如果最新版本没有 APK，往下找最近一个带 APK 的版本。</p>
</div>

1. 打开 APK，按系统提示允许当前浏览器或文件管理器安装应用。以后下载相同签名的新版 APK 即可覆盖升级。

## 把字幕发给常用 AI

在 B 站打开有公开字幕的视频，点「分享」，选择 BiliScript。首次使用默认会询问接收应用。选好 AI 应用后，检查内容并发送，在该应用里查看回答。

BiliScript 会附上视频标题、UP 主、链接、当前分 P 的原文字幕和摘要提示词。读取公开字幕无需登录 B 站，复制或转发已有字幕无需在 BiliScript 配置 API Key。

- **输入框里没有字幕？** 在「设置 → 总结与对话 → 视频打开方式」把「交付方式」改为「复制并打开」，切到 AI 应用后手动粘贴。
- **只想复制？** 把「视频打开方式」改为「复制字幕」。内容过长时，可按提示改用完整的 TXT 文件。

## 在应用内读字幕

在「设置 → 总结与对话 → 视频打开方式」选择「应用内」，再从 B 站分享视频。临时查看某个视频的字幕，也可以长按 BiliScript 视频列表中的条目。

点顶部的「字幕」，按时间戳对照视频原文。想转发字幕，点搜索框右侧的「字幕选项」，选择「发给 AI」。

在平板或折叠屏上调整窗口大小，书架和片单会按可用宽度重新排列，阅读进度、对话草稿和设置状态会保留。外接键盘也可使用快捷键。

以下截图使用同一段关于日落的示例字幕和预设回答。点击图片可查看原图。

<div class="android-screens">
  <a href="../assets/android/transcript.png"><img src="../assets/android/transcript.png" width="280" alt="按时间戳排列的日落视频字幕" /></a>
  <a href="../assets/android/share.png"><img src="../assets/android/share.png" width="280" alt="字幕选项中的复制和分享入口" /></a>
</div>

## 看视频总结，继续追问

在「设置 → AI 模型平台」添加平台并选好模型。应用内总结和对话会使用该平台的额度。

如果电脑上已配置浏览器扩展，可以在安卓端「设置 → 从电脑导入密钥」点「接收 API Key」，生成 12 位一次性接收码。在扩展的「设置 → 发送密钥到手机」输入接收码，核对指纹后生成加密二维码。用安卓端扫码，逐项核对平台和地址后确认导入。

在字幕页点顶部的「对话」。视频有原生分段或简介时间轴时，可以直接点章节时间跳到 B 站观看，无需配置 AI。生成总结时仍可浏览章节。

看完总结后，点推荐问题或输入自己的问题。例如，了解日落时天空变红的原因后，可以接着问「那为什么中午的天空是蓝色的？」

<div class="android-screens">
  <a href="../assets/android/summary.png"><img src="../assets/android/summary.png" width="280" alt="日落视频的总结和推荐问题" /></a>
  <a href="../assets/android/chat.png"><img src="../assets/android/chat.png" width="280" alt="根据视频内容追问正午天空呈蓝色的原因" /></a>
</div>

## 视频没有字幕时

在「设置 → 字幕识别」选择可用的转写平台。视频确认没有可用字幕时，提问、手动请求总结、转发或复制字幕会将当前分 P 的音频发给该平台，可能产生费用。转写完成后会继续原来的操作。再次使用已有字幕时无需重新转写。

只打开阅读器不会自动转写。视频提问需要字幕，转写失败或取消后可以重新发送问题。

## 切回播放器后继续阅读

在「设置 → 外观与阅读 → 快捷伴读」开启「伴读悬浮球」，按系统提示允许悬浮显示。分享视频后切回播放器，点悬浮球即可再次打开刚才分享的分 P。
