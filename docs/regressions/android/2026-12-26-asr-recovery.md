# Android 长视频转写与中断恢复

回到同一视频、同一分 P，重新发起转写。应用重新获取并解码音轨，复用已保存的匹配片段，进度中显示复用数量。只打开阅读器不会恢复上传。取消、网络失败和进程退出后，已保存的片段仍可复用。

片段缓存保留识别文字、时间戳和匹配用的摘要。应用核对分 P、起点、时长、WAV 内容和识别配置，包含平台、端点、模型、语言和时间戳模式。缓存不保存音频、下载地址或密钥。成稿保存后清理该分 P 的片段。清理派生缓存或缓存淘汰也会移除恢复进度。请求已发出但结果尚未保存时，重试可能再次上传并产生费用。

## 模拟器记录

2026-12-26 在 `test_phone_37`（Android 17、API 37、x86_64、CE2A.260420.051.A2）使用固定 AAC 音轨。OkHttp 拦截视频、音轨和识别请求，使用系统解码器、QuickJS 和 SQLite。音轨长 601.6 秒，后台与锁屏用例共耗时 33.5 秒。未验证长时间待机或真实网络计费。

| 场景 | 判据与结果 |
| --- | --- |
| 首片完成后重建宿主 | 合计首轮与重试中成功识别的音频，修复前为 614.07 秒，修复后为 601.6 秒。首句从 0.25 秒开始，末句到 601.6 秒 |
| 切后台、锁屏 | Activity 进入 STOPPED 后放行首片，前台服务继续运行。确认屏幕不可交互且系统锁屏生效后放行余片，锁屏期间完成保存，服务退出 |
| 跨进程重试 | 首片完成、下一次请求阻塞时结束仪器进程。再次启动确认 PID 改变、旧任务不再活跃、未请求音轨。重试后已完成时长与新上传时长合计 601.6 秒 |
| 主动取消和片段匹配 | 取消后不把预览写成成稿。OpenRouter 的语音活动检测分片能在新请求复用。由 Groq 切到腾讯云，或同一分 P 的音轨从 48 kHz 换成 44.1 kHz 样本后，均重新识别 |
| SQLite 拒写或拒删 | 片段写入失败时继续识别，成稿写入失败时报告错误，恢复存储后重试无需再次上传。清理失败不改变成稿成功状态 |

## 复测

在仓库根目录按[仪器测试指南](../../../apps/android/README.md#仪器测试)运行。默认使用 `test_phone_37`。真机先用 `adb devices -l` 核对指定测试机，给下列每条 `test:instrument` 命令追加 `--serial $serial`。两次进程测试使用同一设备和同一个新生成的编号，单独运行中断步骤，恢复步骤结束后清理独立测试库与测试密钥。测试不需要真实账号或付费服务。

```powershell
pnpm --dir apps/android build:instrument
$probe = [Guid]::NewGuid().ToString()
pnpm --dir apps/android test:instrument -- --install --classes 'AsrTaskTest#processRestartProbe' --arg 'asrProcess=interrupt' --arg "probeId=$probe"
pnpm --dir apps/android test:instrument -- --install --classes 'AsrTaskTest,NativeAudioTest,NativeStorageTest,SettingsCenterAndBackupTest#settingsWriteFailureRestoresToggleAndAllowsRetry' --arg 'asrProcess=resume' --arg "probeId=$probe"
```

连续中断两次时，另生成一个编号，在同一设备依次运行以下三个阶段。前两次各完成一片。第三次启动从 SQLite 读取两条已完成分片，核对已保存时长与新上传时长之和为 601.6 秒，首句起于 0.25 秒，末句止于 601.6 秒。预览进度限频写入，可能落后于分片记录。

```powershell
$probe = [Guid]::NewGuid().ToString()
pnpm --dir apps/android test:instrument -- --install --classes 'AsrTaskTest#processRestartProbe' --arg 'asrProcess=interrupt' --arg "probeId=$probe"
pnpm --dir apps/android test:instrument -- --install --classes 'AsrTaskTest#processRestartProbe' --arg 'asrProcess=interruptAgain' --arg "probeId=$probe"
pnpm --dir apps/android test:instrument -- --install --classes 'AsrTaskTest#processRestartProbe' --arg 'asrProcess=resumeAgain' --arg "probeId=$probe"
```

锁屏专项要求 Android 14 及以上、亮屏解锁、无安全锁的专用测试设备。若设备禁用了锁屏，用例临时启用滑动锁屏，结束后唤醒并核对设置已恢复。保留有密码设备的安全设置，改用手工验证。检查测试摘要中的跳过数。

```powershell
pnpm --dir apps/android test:instrument -- --install --classes 'ReaderTaskServiceTest#longTranscriptionFinishesWhileBackgroundedAndLocked' --arg 'readerService=asr'
```

## 厂商真机待验

| 系统 | 记录的系统设置 | 长视频 | 切后台 | 锁屏 | 进程回收后重试 |
| --- | --- | --- | --- | --- | --- |
| HyperOS | [小米应用智能省电策略](https://dev.mi.com/xiaomihyperos/documentation/detail?pId=1628) | 待验 | 待验 | 待验 | 待验 |
| ColorOS | [OPPO 省电模式与后台管理](https://support.oppo.com/cn/answer/?aid=SI2105920) | 待验 | 待验 | 待验 | 待验 |
| OriginOS | [vivo 后台耗电管理](https://kefu.vivo.com.cn/robot/imgmsgData/2616a9cd7cd64a5083a264d16e5767da/index_1.html) | 待验 | 待验 | 待验 | 待验 |

1. 记录机型、系统完整版本、应用版本、电量、是否充电、网络、通知权限与原始省电设置。先跑默认策略，再单独改变一项后台限制复测，结束后恢复设置。
2. 用固定响应建立基线。分别确认前台完成、回桌面后进度推进、锁屏后继续落盘。长时间待机另用已获授权的长视频和测试平台，记录实际后台与锁屏时长、最后一条进度和服务状态。
3. 进程退出前后记录 PID、系统退出原因和已完成片段。重新打开同一分 P，确认没有遗留的运行中任务或自动上传。手动重试，核对复用数量、实际上传片段、字幕首尾和时间轴连续性。未观察到系统回收时记录为未触发，仪器进程重启、手动停止和系统回收分别记录。
