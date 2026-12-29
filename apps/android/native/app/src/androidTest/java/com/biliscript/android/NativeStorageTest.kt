package com.biliscript.android

import android.database.sqlite.SQLiteDatabase
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.security.KeyStore
import java.util.UUID

@RunWith(AndroidJUnit4::class)
class NativeStorageTest {
    private val context = InstrumentationRegistry.getInstrumentation().targetContext
    private val database = "storage-${UUID.randomUUID()}.db"

    @After
    fun dispose() {
        context.deleteDatabase(database)
        KeyStore.getInstance("AndroidKeyStore").apply {
            load(null)
            if (containsAlias(database)) deleteEntry(database)
        }
    }

    @Test
    fun credentialsAreSanitizedEncryptedAndRecoveredAfterReopen() {
        val marker = UUID.randomUUID().toString()
        NativeStorage(context, database).use {
            it.writeCredential("provider", "\r\n$marker\u0000\u001F\u007F\u0085")
        }
        val path = context.getDatabasePath(database)
        assertFalse(path.readBytes().decodeToString().contains(marker))
        NativeStorage(context, database).use {
            assertTrue(it.readCredential("provider") == marker)
            it.writeCredential("ephemeral", "temp-secret")
            assertEquals("temp-secret", it.readCredential("ephemeral"))
            it.deleteCredential("ephemeral")
            assertEquals(null, it.readCredential("ephemeral"))
            it.writeCredential("other", UUID.randomUUID().toString())
        }
        SQLiteDatabase.openDatabase(path.path, null, SQLiteDatabase.OPEN_READWRITE).use {
            it.execSQL("UPDATE credentials SET value = (SELECT value FROM credentials WHERE name='other') WHERE name='provider'")
        }
        NativeStorage(context, database).use {
            assertTrue(runCatching { it.readCredential("provider") }.isFailure)
        }
    }

    private fun evaluate(script: String) = runBlocking {
        NativeStorage(context, database).use { storage ->
            val runtime = CoreRuntime(context) { storage.bind(this) }
            try {
                runtime.evaluate("(async () => { const s = biliscriptCore.storage; $script })()")
            } finally {
                runtime.close()
            }
        }
    }

    @Test
    fun encryptedLocalRecordsPreserveNestedPreferencesAndSeparateScopes() {
        val marker = UUID.randomUUID().toString()
        val changes = evaluate(
            """
            const updates = [];
            const stop = s.subscribe(event => updates.push(event.scope));
            await s.set("sync", "palette", "dark");
            stop();
            await s.setMany("local", {
              palette: null,
              aiProviderKeys: { primary: "\r$marker\n" },
              providers: [{ apiKey: "$marker\u0085", label: "a\nb" }]
            });
            return updates.join(",");
            """
        )
        assertEquals("sync", changes)
        assertFalse(context.getDatabasePath(database).readBytes().decodeToString().contains(marker))
        val result = evaluate(
            """
            const row = await s.getMany("local", ["palette", "absent", "aiProviderKeys", "providers"]);
            await s.remove("local", ["palette", "providers"]);
            return JSON.stringify([
              row.aiProviderKeys.primary === "$marker",
              row.providers[0].apiKey === "$marker",
              row.providers[0].label === "a\nb",
              row.palette === null,
              !Object.hasOwn(row, "absent"),
              await s.get("sync", "palette"),
              await s.listKeys("local")
            ]);
            """
        )
        assertEquals("""[true,true,true,true,true,"dark",["aiProviderKeys"]]""", result)
    }

    @Test
    fun conversationLimitKeepsTheCurrentRecordEvenWithAnOlderTimestamp() {
        val before = evaluate(
            """
            const history = biliscriptCore.reader.history;
            const write = (i, updatedAt) => history.saveConversation("clip", {
              id: "conv-" + i, kind: "chat", contextKey: "clip", title: "问题 " + i,
              messages: [{ role: "user", content: "问题 " + i }], createdAt: i, updatedAt
            });
            await Promise.all(Array.from({length:22}, (_, i) => write(i + 1, i + 1)));
            const size = (await history.listConversations("clip")).length;
            await biliscriptCore.settings.saveSettings({chatHistoryMaxCount:20});
            await write(23, 0);
            return String(size);
            """
        )
        assertEquals("22", before)
        val after = evaluate(
            """
            const rows = await biliscriptCore.reader.history.listConversations("clip");
            return JSON.stringify([rows.length, rows[0].id, rows.at(-2).id, rows.at(-1).id]);
            """
        )
        assertEquals("""[20,"conv-22","conv-4","conv-23"]""", after)
    }

    @Test
    fun changingAndImportingCacheBudgetProtectsLeasesAndPersistsAcrossReopen() {
        val before = evaluate(
            """
            const settings = biliscriptCore.settings;
            const write = (key, time, mb) => s.writeCacheEntry(key, key, {
              family: "analysis", clipKey: key, nowMs: time, bytes: mb * 1024 * 1024
            });
            await s.set("user-asset", "draft", "重要草稿");
            const lease = s.acquireActiveClipLock("active");
            await write("active", 1, 30);
            await write("old", 2, 30);
            await write("new", 3, 20);
            await settings.saveSettings({videoCacheMaxMb:50});
            const protectedKeys = await s.listKeys("cache");
            lease.release();
            await settings.saveSettings({videoCacheMaxMb:150});
            await write("extra", 4, 40);
            const size = await s.getCacheTotalBytes();
            await settings.importSettings(JSON.stringify({
              app:"biliscript", schemaVersion:1, includesSecrets:false, settings:{videoCacheMaxMb:50}
            }));
            return JSON.stringify([protectedKeys, size / 1024 / 1024, await s.listKeys("cache")]);
            """
        )
        assertEquals("""[["active","new"],90,["extra"]]""", before)
        val after = evaluate(
            """
            await s.writeCacheEntry("latest", "value", {
              family:"analysis", clipKey:"latest", nowMs:5, bytes:20 * 1024 * 1024
            });
            return JSON.stringify([(await biliscriptCore.settings.getSettings()).videoCacheMaxMb,
              await s.listKeys("cache"), await s.get("user-asset", "draft")]);
            """
        )
        assertEquals("""[50,["latest"],"重要草稿"]""", after)
    }

    @Test
    fun cacheEvictsOldestInactiveEntryAndOnlyExplicitTouchUpdatesRecency() {
        val result = evaluate(
            """
            const first = s.acquireActiveClipLock(" busy ");
            const second = s.acquireActiveClipLock("busy");
            first.release();
            first.release();
            const budget = 150 * 1024 * 1024;
            const write = (key, value, nowMs, bytes) => s.writeCacheEntry(key, value,
              { family: "sub", clipKey: key, nowMs, bytes });
            await write("busy", "x", 1, budget - 9);
            await write("old", "字幕", 2);
            await write("new", "abc", 3);
            const size = await s.getCacheTotalBytes();
            const before = await s.listCacheEntries();
            await s.get("cache", "old");
            await s.getMany("cache", ["new", "old"]);
            await s.listKeys("cache", "n");
            const unchanged = JSON.stringify(before) === JSON.stringify(await s.listCacheEntries("sub"));
            await s.touchCacheEntry("old", 4);
            await s.touchCacheEntry("old", 1);
            await write("next", "文", 5);
            const keys = await s.listKeys("cache");
            const [latest, touched] = await s.listCacheEntries();
            const report = await s.evictCacheToBudget(0);
            const active = [...s.getActiveClipKeys()];
            second.release();
            const final = await s.evictCacheToBudget(0);
            return JSON.stringify([
              size === budget, unchanged, keys, latest.lastUsedAtMs, touched.lastUsedAtMs,
              touched.updatedAtMs, active, report.evictedKeys, report.freedBytes,
              report.remainingBytes === budget - 9, report.protectedClipKeys, final.remainingBytes
            ]);
            """
        )
        assertEquals(
            """[true,true,["busy","next","old"],5,4,2,["busy"],["old","next"],9,true,["busy"],0]""",
            result
        )
    }

    @Test
    fun inferredCacheIdentityProtectsTheActivePartAndSharedArtifacts() {
        val result = evaluate(
            """
            const clip = "bilibili|BV1test|123";
            const lease = s.acquireActiveClipLock(clip);
            const subtitle = "biliscript_subtitle_cache_BV1test_123_id_sub-1_translate-zh-CN";
            const other = "biliscript_subtitle_cache_BV1test_456_id_sub-1";
            const final = "biliscript_lvs_analysis_final_BV1test_123_id_sub-1_sigA";
            const shared = "biliscript_lvs_summary_BV1test__id_sub-1_3";
            await s.set("cache", subtitle, "s");
            await s.setMany("cache", { [other]: "o", [final]: "f", [shared]: "v" });
            const [analysis] = await s.listCacheEntries("biliscript_lvs_analysis_final_");
            await s.writeCacheEntry("pressure", "p", {
              family: "segment", clipKey: clip, bytes: 150 * 1024 * 1024 - 3
            });
            const automatic = await s.listKeys("cache");
            const report = await s.evictCacheToBudget(0);
            const kept = await s.getMany("cache", [subtitle, final, shared]);
            lease.release();
            const cleared = await s.evictCacheToBudget(0);
            return JSON.stringify([
              analysis?.clipKey === clip, automatic.length, automatic.includes(other),
              kept[subtitle], kept[final], kept[shared], report.protectedClipKeys, cleared.remainingBytes
            ]);
            """
        )
        assertEquals("""[true,4,false,"s","f","v",["bilibili|BV1test|123"],0]""", result)
    }

    @Test
    fun restartReclaimsAbandonedLocksAndClearingCachePreservesLargeUserAssets() {
        evaluate(
            """
            const text = "a".repeat(3 * 1024 * 1024);
            await s.setMany("user-asset", { draft: text, highlights: [4], history: ["chat"] });
            s.acquireActiveClipLock("busy");
            await s.writeCacheEntry("busy", 1, {
              family: "segment", clipKey: "busy", bytes: 150 * 1024 * 1024 + 1
            });
            return "";
            """
        )
        NativeStorage(context, database).use { assertEquals(150L * 1024 * 1024 + 1, it.getCacheTotalBytes()) }
        val result = evaluate(
            """
            const recovered = await s.getCacheTotalBytes();
            const draft = await s.get("user-asset", "draft");
            await s.set("cache", "copy", draft);
            return JSON.stringify([recovered, draft.length, draft === await s.get("cache", "copy")]);
            """
        )
        assertEquals("[0,3145728,true]", result)
        NativeStorage(context, database).use {
            assertEquals(3145728L, it.getCacheTotalBytes())
            it.clearCache()
            assertEquals(0L, it.getCacheTotalBytes())
        }
        assertEquals(
            """[[],["draft","highlights","history"],[4],["chat"]]""",
            evaluate(
                """
                return JSON.stringify([
                  await s.listCacheEntries(), await s.listKeys("user-asset"),
                  await s.get("user-asset", "highlights"), await s.get("user-asset", "history")
                ]);
                """
            )
        )
    }
}
