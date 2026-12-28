package com.biliscript.reader

interface ShortcutEntry {
    fun shortcutHost(): ShortcutHost
}

class ShortcutTarget(val history: Boolean, val link: String?)

// App Intent 和 Compose 均在主线程调用。冷启动只暂存最后一次跳转，回调切换页面前先消费。
class ShortcutHost {
    private var observer: ((ShortcutTarget) -> Unit)? = null
    private var pending: ShortcutTarget? = null

    fun observe(open: ((ShortcutTarget) -> Unit)?) {
        observer = open
        deliver()
    }

    fun receive(target: ShortcutTarget) {
        pending = target
        deliver()
    }

    private fun deliver() {
        val open = observer ?: return
        val target = pending ?: return
        pending = null
        open(target)
    }
}
