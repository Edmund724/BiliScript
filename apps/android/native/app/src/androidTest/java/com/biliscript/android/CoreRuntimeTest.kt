package com.biliscript.android

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.dokar.quickjs.binding.asyncFunction
import com.dokar.quickjs.binding.function
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class CoreRuntimeTest {
    private val runtime = CoreRuntime(InstrumentationRegistry.getInstrumentation().targetContext) {
        function("__runtimeThread") { android.os.Process.myTid().toString() }
    }

    @After
    fun shutdown() = runBlocking { runtime.close() }

    @Test
    fun loadsCoreAfterUrlAndKeepsSearchParamsInSync() = runBlocking {
        val actual = runtime.evaluate("""
            (() => {
              const url = new URL("../video/av123/?p=2&q=a+b&q=c", "https://m.bilibili.com/a/");
              const query = url.searchParams;
              const target = biliscriptCore.parseBiliTargetInput(url.href).target;
              const values = query.getAll("q").join(",");
              query.set("q", "中 文");
              const normalized = url.href;
              url.search = "?key=new";
              return [target.aid, target.pageIndex, values, normalized, query.get("key")].join("|");
            })()
        """)
        assertEquals("123|2|a b,c|https://m.bilibili.com/video/av123/?p=2&q=%E4%B8%AD+%E6%96%87|new", actual)
    }

    @Test
    fun decodesUtf8AcrossStreamChunksAndRespectsViewOffsets() = runBlocking {
        val actual = runtime.evaluate("""
            (async () => {
              const bytes = new TextEncoder().encode("x中文🙂z");
              const stream = new ReadableStream({
                start(controller) {
                  controller.enqueue(bytes.subarray(1, 3));
                  controller.enqueue(bytes.subarray(3, -1));
                  controller.close();
                }
              });
              const reader = stream.getReader();
              const decoder = new TextDecoder("utf-8", { fatal: true });
              const first = decoder.decode((await reader.read()).value, { stream: true });
              const second = decoder.decode((await reader.read()).value);
              const done = (await reader.read()).done;
              reader.releaseLock();
              return [first, second, done, stream.locked].join("|");
            })()
        """)
        assertEquals("|中文🙂|true|false", actual)
    }

    @Test
    fun matchesSha256AndRfc4231HmacVectors() = runBlocking {
        val actual = runtime.evaluate("""
            (async () => {
              const hex = data => Array.from(new Uint8Array(data), b => b.toString(16).padStart(2, "0")).join("");
              const encoder = new TextEncoder();
              const digest = await crypto.subtle.digest("SHA-256", encoder.encode("abc"));
              const key = await crypto.subtle.importKey("raw", new Uint8Array(20).fill(11),
                { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
              const signature = await crypto.subtle.sign("HMAC", key, encoder.encode("Hi There"));
              return hex(digest) + "|" + hex(signature);
            })()
        """)
        assertEquals(
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad|" +
                "b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7",
            actual
        )
    }

    @Test
    fun segmentsChineseAndEnglishWithUtf16Indices() = runBlocking {
        val actual = runtime.evaluate("""
            (() => {
              const words = language => [...new Intl.Segmenter(language, {granularity: "word"})
                .segment("中国 Hello!")].filter(s => s.isWordLike);
              return words("zh").map(s => s.segment).join("") + "|" + words("en").at(-1).index;
            })()
        """)
        assertEquals("中国Hello|3", actual)
    }

    @Test
    fun propagatesAbortOnceAndCancelsPendingTimers() = runBlocking {
        val actual = runtime.evaluate("""
            (async () => {
              let fires = 0;
              const timer = setTimeout(() => fires++);
              clearTimeout(timer);
              const controller = new AbortController();
              const signal = AbortSignal.any([controller.signal]);
              signal.addEventListener("abort", () => fires++);
              queueMicrotask(() => controller.abort("cancel"));
              await new Promise(resolve => setTimeout(resolve));
              controller.abort("again");
              return [signal.aborted, signal.reason, fires].join("|");
            })()
        """)
        assertEquals("true|cancel|1", actual)
    }

    @Test
    fun preservesBinaryPartsAndHeaderNames() = runBlocking {
        val actual = runtime.evaluate("""
            (async () => {
              const headers = new Headers([["X-Test", "a"]]);
              headers.append("x-test", "b");
              const form = new FormData();
              form.append("file", new Blob(["abc", new Uint8Array([100])]), "test.txt");
              const file = form.get("file");
              const binary = atob(btoa(String.fromCharCode(0, 255)));
              return [headers.get("X-TEST"), file.name, await file.slice(1).text(), binary.charCodeAt(1)].join("|");
            })()
        """)
        assertEquals("a, b|test.txt|bcd|255", actual)
    }

    @Test
    fun rejectedPromiseDoesNotReuseThePreviousResult() = runBlocking {
        assertEquals("first", runtime.evaluate("Promise.resolve('first')"))
        val rejected = runCatching { runtime.evaluate("Promise.reject(new Error('invalid'))") }
        assertEquals(true, rejected.isFailure)
        assertEquals("last", runtime.evaluate("Promise.resolve('last')"))
    }

    @Test
    fun consecutiveTasksReuseTheWorkerWithFreshCoreAndCallbacks() = runBlocking {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val workers = TaskRuntimes<String>(context, null) { current ->
            function("__owner") { current() }
            function("__thread") { android.os.Process.myTid().toString() }
        }
        val script = """
            (() => {
                const previous = biliscriptCore.http.marker;
                biliscriptCore.http.marker = __owner();
                return [__thread(), previous, __owner(), JSON.parse(__winterInput()).text].join("|");
            })()
        """
        try {
            val first = workers.evaluate("one", script, """{"text":"第一段"}""")
            val thread = first.substringBefore('|')
            assertEquals("$thread||one|第一段", first)
            assertEquals("$thread||two|第二段", workers.evaluate("two", script, """{"text":"第二段"}"""))
        } finally {
            workers.close()
        }
    }

    @Test
    fun cancellingBlockedTaskLeavesConcurrentWorkAndNextTaskIndependent() = runBlocking {
        val started = CompletableDeferred<Unit>()
        val blocked = CompletableDeferred<String>()
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val workers = TaskRuntimes<String>(context, null) { current ->
            asyncFunction("__block") {
                started.complete(Unit)
                blocked.await()
            }
            function("__owner") { current() }
        }
        try {
            withTimeout(10_000) {
                val first = async { workers.evaluate("first", "__block()", "null") }
                started.await()
                assertEquals("parallel", workers.evaluate("parallel", "__owner()", "null"))
                first.cancelAndJoin()
                assertEquals("next", workers.evaluate("next", "__owner()", "null"))
            }
        } finally {
            blocked.cancel()
            workers.close()
        }
    }

    private suspend fun submitConcurrently(count: Int) = coroutineScope {
        List(count) {
            async(Dispatchers.Default) {
                runtime.evaluate("""
                    (async () => {
                      const id = __runtimeThread();
                      const n = globalThis.counter || 0;
                      await new Promise(resolve => setTimeout(resolve));
                      globalThis.counter = n + 1;
                      return [id, __runtimeThread(), globalThis.counter].join("|");
                    })()
                """)
            }
        }.awaitAll()
    }

    @Test
    fun serializesSuspendingCallsOnOneThread() = runBlocking {
        val thread = runtime.evaluate("__runtimeThread()")
        val results = submitConcurrently(16)
        assertEquals((1..16).map { "$thread|$thread|$it" }.toSet(), results.toSet())
    }
}
