package com.biliscript.mobile.reader

internal object ChatSchema {
    val messageStatements = listOf(
        """CREATE TABLE IF NOT EXISTS general_messages (
            seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL, segmentId TEXT NOT NULL,
            position INTEGER NOT NULL, role TEXT NOT NULL, pageTitle TEXT NOT NULL, pageOrigin TEXT NOT NULL,
            hasImages INTEGER NOT NULL, value BLOB NOT NULL, assetKey TEXT NOT NULL,
            UNIQUE(assetKey,id), UNIQUE(assetKey,segmentId,position)
        )""",
        "CREATE VIEW IF NOT EXISTS general_stream AS SELECT * FROM general_messages WHERE assetKey='$GENERAL_MAIN_KEY'",
        "CREATE INDEX IF NOT EXISTS general_images ON general_messages(assetKey) WHERE hasImages = 1"
    )

    private const val searchable = "role IN ('user','assistant') AND (assetKey='$GENERAL_MAIN_KEY' OR segmentId GLOB 'video:*')"
    private const val alias = "CASE WHEN assetKey='$GENERAL_MAIN_KEY' AND id NOT GLOB '~*' THEN id ELSE '~'||seq END"
    private const val enqueue = "INSERT OR REPLACE INTO general_pending SELECT id,seq,position FROM history_messages WHERE"

    val recallStatements = listOf(
        "CREATE TABLE IF NOT EXISTS general_pending (id TEXT PRIMARY KEY NOT NULL, seq INTEGER NOT NULL, position INTEGER NOT NULL)",
        "CREATE INDEX IF NOT EXISTS general_pending_seq ON general_pending(seq)",
        "CREATE TABLE IF NOT EXISTS general_state (version TEXT NOT NULL, token INTEGER NOT NULL)",
        "INSERT INTO general_state SELECT '', 0 WHERE NOT EXISTS (SELECT 1 FROM general_state)",
        "CREATE TABLE IF NOT EXISTS general_index (name TEXT PRIMARY KEY NOT NULL, value BLOB NOT NULL)",
        """CREATE VIEW IF NOT EXISTS history_messages AS
            SELECT $alias AS id,seq,segmentId,position,role,pageTitle,pageOrigin,value,assetKey
            FROM general_messages WHERE $searchable""",
        "CREATE UNIQUE INDEX IF NOT EXISTS history_ids ON general_messages($alias) WHERE $searchable",
        "CREATE INDEX IF NOT EXISTS history_visible ON general_messages(seq) WHERE $searchable",
        """CREATE TRIGGER IF NOT EXISTS history_replace BEFORE INSERT ON general_messages
            WHEN NEW.assetKey!='$GENERAL_MAIN_KEY' BEGIN
            $enqueue seq IN (
                SELECT seq FROM general_messages WHERE assetKey=NEW.assetKey AND id=NEW.id
                UNION ALL
                SELECT seq FROM general_messages WHERE assetKey=NEW.assetKey AND segmentId=NEW.segmentId AND position=NEW.position
            );
        END""",
        """CREATE TRIGGER IF NOT EXISTS history_delete BEFORE DELETE ON general_messages BEGIN
            $enqueue seq=OLD.seq;
        END""",
        """CREATE TRIGGER IF NOT EXISTS history_add AFTER INSERT ON general_messages BEGIN
            $enqueue seq=NEW.seq;
        END"""
    )

    val topicStatements = listOf(
        """CREATE TABLE IF NOT EXISTS general_topics (
            assetKey TEXT NOT NULL, segmentId TEXT NOT NULL, clip TEXT NOT NULL, track TEXT NOT NULL, topic TEXT NOT NULL,
            updated INTEGER NOT NULL, preview TEXT NOT NULL, messageCount INTEGER NOT NULL,
            metadata TEXT NOT NULL DEFAULT '{}', summaryAnchor TEXT NOT NULL DEFAULT '',
            PRIMARY KEY(assetKey,segmentId)
        )""",
        "CREATE INDEX IF NOT EXISTS general_topics_recent ON general_topics(updated DESC,assetKey,segmentId)",
        "CREATE INDEX IF NOT EXISTS general_topics_asset ON general_topics(assetKey,updated DESC,segmentId)",
        "CREATE INDEX IF NOT EXISTS general_topics_video ON general_topics(clip,track,updated DESC)"
    )

    val statements = messageStatements + recallStatements + topicStatements
}
