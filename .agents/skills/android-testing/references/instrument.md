# Android 仪器测试与设备释放

所有会话和 worktree 统一在仓库根目录用 `pnpm --dir apps/android test:instrument -- --install`。默认按 AVD 名称复用或后台启动 `test_phone_37`，等待系统就绪和健康预检。同一设备自动排队，禁止绕过锁直接安装、调用 `am instrument` 或运行 Gradle 连接测试。禁止按端口或在线顺序选机，禁止自动回退到登录联调设备 `medium_phone_37`。仅在明确指定其他设备时核对当前序列号并传 `--serial`。详见 [Android 测试指南](../../../../apps/android/README.md#仪器测试)。

调试包和仪器测试包统一用 `pnpm --dir apps/android build:instrument` 构建。测试脚本自动关闭自己启动的模拟器，排队时由最后一个任务关闭。正常退出后无需重复关机。

关闭 Android 模拟器前，核对序列号、AVD 名称和设备占用情况，确认没有其他会话使用或排队后执行 `adb -s $serial emu kill`。保留测试前已运行、用户指定保留或归属不明的资源。禁止按进程名批量终止 Java、模拟器或浏览器进程。
