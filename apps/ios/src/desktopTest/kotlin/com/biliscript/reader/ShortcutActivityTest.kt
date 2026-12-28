package com.biliscript.reader

import org.junit.Assert.assertEquals
import org.junit.Test

class ShortcutActivityTest {
    private val host = ShortcutHost()
    private val home = ShortcutTarget(history = false, link = null)
    private val video = ShortcutTarget(history = false, link = "https://www.bilibili.com/video/av42?p=2")
    private val history = ShortcutTarget(history = true, link = null)

    @Test fun coldStartKeepsOnlyTheLastRouteAndRebindingCannotReplayIt() {
        val visits = mutableListOf<ShortcutTarget>()
        host.receive(video)
        host.receive(history)
        host.observe {
            visits.add(it)
            host.observe(null)
            host.observe(visits::add)
        }
        assertEquals(listOf(history), visits)
        host.receive(home)
        assertEquals(listOf(history, home), visits)
    }

    @Test fun aRouteArrivingDuringNavigationWaitsForTheNextPage() {
        val first = mutableListOf<ShortcutTarget>()
        val next = mutableListOf<ShortcutTarget>()
        host.observe {
            first.add(it)
            host.observe(null)
            host.receive(video)
        }
        host.receive(home)
        assertEquals(listOf(home), first)
        host.observe(next::add)
        assertEquals(listOf(video), next)
        host.observe(null)
        host.observe(first::add)
        assertEquals(listOf(home), first)
    }
}
