package io.github.qianlixunbai.workspace.persistence;

import java.sql.*;

/** Workspace DB version is independent of the unchanged Memory logical backup schema v1. */
public final class WorkspaceSchema {
    public static final int VERSION = 3;
    private WorkspaceSchema() {}

    /** Independent of SQLite user_version, storage_metadata and the backup format. */
    static int postgresqlVersion(Connection db) throws SQLException {
        int version = 0;
        try (var s = db.createStatement(); var r = s.executeQuery(
                "SELECT version,success FROM workspace.flyway_schema_history "
                + "WHERE version IS NOT NULL OR NOT success ORDER BY installed_rank LIMIT 5")) {
            while (r.next()) {
                if (!r.getBoolean(2) || ++version > 4 || !Integer.toString(version).equals(r.getString(1)))
                    throw new SQLException();
            }
        }
        if (version == 0) throw new SQLException();
        if (version < 4) {
            try (var s = db.createStatement(); var r = s.executeQuery("SELECT to_regclass('workspace.profile_binding') IS NULL "
                    + "AND to_regclass('workspace.profile_import_receipts') IS NULL")) {
                if (!r.next() || !r.getBoolean(1)) throw new SQLException();
            }
        }
        if (version < 3) {
            try (var s = db.createStatement(); var r = s.executeQuery("SELECT to_regclass('workspace.knowledge_answers') IS NULL "
                    + "AND to_regclass('workspace.knowledge_answer_scopes') IS NULL")) {
                if (!r.next() || !r.getBoolean(1)) throw new SQLException();
            }
        }
        return version;
    }

    static void verifyPostgresqlHistory(Connection db) throws SQLException {
        execute(db, "SELECT id,question,query,profile,prompt,created,finished,status,result,error_code,error_phase "
                + "FROM workspace.knowledge_answers LIMIT 0");
        execute(db, "SELECT id,document_id,source_revision FROM workspace.knowledge_answer_scopes LIMIT 0");
        try (var s = db.createStatement(); var r = s.executeQuery("""
                SELECT current_setting('server_version_num')::int / 10000 = 17
                  AND current_setting('server_encoding') = 'UTF8'
                  AND has_table_privilege('workspace.knowledge_answers','INSERT')
                  AND has_table_privilege('workspace.knowledge_answers','DELETE')
                  AND has_table_privilege('workspace.knowledge_answer_scopes','INSERT')
                  AND has_table_privilege('workspace.write_lock','UPDATE')
                  AND NOT has_table_privilege('workspace.knowledge_answers','TRUNCATE,TRIGGER')
                  AND NOT has_table_privilege('workspace.knowledge_answer_scopes','DELETE,TRUNCATE,TRIGGER')
                  AND NOT has_any_column_privilege('workspace.knowledge_answer_scopes','UPDATE')
                  AND NOT EXISTS (SELECT FROM pg_attribute a WHERE a.attrelid='workspace.knowledge_answers'::regclass
                    AND a.attnum>0 AND NOT a.attisdropped AND has_column_privilege(a.attrelid,a.attnum,'UPDATE')
                        <> (a.attname IN ('status','finished','result','error_code','error_phase')))
                  AND (SELECT count(*)=2 FROM pg_class WHERE oid IN ('workspace.knowledge_answers'::regclass,
                    'workspace.knowledge_answer_scopes'::regclass) AND relkind='r' AND relpersistence='p' AND NOT relrowsecurity)
                  AND (SELECT count(*)=2 FROM pg_constraint WHERE conrelid IN ('workspace.knowledge_answers'::regclass,
                    'workspace.knowledge_answer_scopes'::regclass) AND contype='p' AND conkey=ARRAY[1]::smallint[])
                  AND EXISTS (SELECT FROM pg_constraint WHERE conrelid='workspace.knowledge_answer_scopes'::regclass
                    AND confrelid='workspace.knowledge_answers'::regclass AND contype='f' AND convalidated
                    AND conkey=ARRAY[1]::smallint[] AND confkey=ARRAY[1]::smallint[] AND confdeltype='c'
                    AND NOT EXISTS (SELECT FROM pg_trigger WHERE tgconstraint=pg_constraint.oid AND tgenabled NOT IN ('O','A')))
                  AND (SELECT count(*)=2 FROM pg_trigger WHERE tgrelid='workspace.knowledge_answers'::regclass
                    AND tgname IN ('knowledge_answer_terminal_immutable','knowledge_answer_pending_retained')
                    AND tgfoid='workspace.reject_immutable_update()'::regprocedure AND tgenabled IN ('O','A'))
                """)) {
            if (!r.next() || !r.getBoolean(1)) throw new SQLException();
        }
    }

    /** Called inside the existing BEGIN IMMEDIATE migration transaction, after Memory v1 initialization. */
    public static void upgrade(Connection db, long version) throws SQLException {
        if (version < 2) {
            execute(db, """
                CREATE TABLE conversations (
                  id TEXT PRIMARY KEY NOT NULL, title TEXT NOT NULL,
                  status TEXT NOT NULL CHECK(status IN ('ACTIVE','ARCHIVED')),
                  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL CHECK(updated_at >= created_at)
                )
                """);
            execute(db, "CREATE INDEX conversations_order ON conversations(status,updated_at DESC,id ASC)");
            execute(db, """
                CREATE TABLE conversation_turns (
                  id TEXT PRIMARY KEY NOT NULL,
                  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
                  sequence INTEGER NOT NULL CHECK(sequence > 0),
                  status TEXT NOT NULL CHECK(status IN ('PENDING','SUCCEEDED','FAILED','CANCELLED','TIMED_OUT')),
                  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL CHECK(updated_at >= created_at),
                  UNIQUE(conversation_id,sequence)
                )
                """);
            execute(db, """
                CREATE TABLE conversation_messages (
                  id TEXT PRIMARY KEY NOT NULL,
                  turn_id TEXT NOT NULL REFERENCES conversation_turns(id) ON DELETE CASCADE,
                  role TEXT NOT NULL CHECK(role IN ('USER','ASSISTANT')),
                  content TEXT NOT NULL, created_at INTEGER NOT NULL,
                  UNIQUE(turn_id,role)
                )
                """);
            execute(db, """
                CREATE TRIGGER conversation_message_immutable BEFORE UPDATE ON conversation_messages
                BEGIN SELECT RAISE(ABORT,'immutable message'); END
                """);
            execute(db, "PRAGMA user_version=2");
        }
        if (version < 3) {
            execute(db, "ALTER TABLE conversation_turns ADD COLUMN task_id TEXT");
            execute(db, "CREATE UNIQUE INDEX conversation_task_id ON conversation_turns(task_id)");
            execute(db, "ALTER TABLE conversation_turns ADD COLUMN failure_code TEXT CHECK(failure_code IN ('EXECUTION_INTERRUPTED','PROVIDER_UNAVAILABLE','MODEL_UNAVAILABLE','QUEUE_FULL','POLICY_DENIED','EXECUTION_FAILED','STORAGE_UNAVAILABLE'))");
            execute(db, """
                CREATE TABLE conversation_memory_selections (
                  turn_id TEXT NOT NULL REFERENCES conversation_turns(id) ON DELETE CASCADE,
                  position INTEGER NOT NULL CHECK(position BETWEEN 0 AND 3),
                  memory_id TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision > 0),
                  PRIMARY KEY(turn_id,position), UNIQUE(turn_id,memory_id)
                )
                """);
            execute(db, """
                CREATE TRIGGER conversation_selection_immutable BEFORE UPDATE ON conversation_memory_selections
                BEGIN SELECT RAISE(ABORT,'immutable selection'); END
                """);
            execute(db, """
                CREATE TRIGGER conversation_terminal_immutable BEFORE UPDATE ON conversation_turns
                WHEN old.status != 'PENDING'
                BEGIN SELECT RAISE(ABORT,'terminal turn'); END
                """);
            execute(db, "PRAGMA user_version=3");
        }
        verify(db);
    }
    public static void verify(Connection db) throws SQLException {
        execute(db, "SELECT id,title,status,created_at,updated_at FROM conversations LIMIT 0");
        execute(db, "SELECT id,conversation_id,sequence,status,created_at,updated_at,task_id,failure_code FROM conversation_turns LIMIT 0");
        execute(db, "SELECT turn_id,position,memory_id,revision FROM conversation_memory_selections LIMIT 0");
        execute(db, "SELECT id,turn_id,role,content,created_at FROM conversation_messages LIMIT 0");
    }
    private static void execute(Connection db, String sql) throws SQLException {
        try (var statement = db.createStatement()) { statement.execute(sql); }
    }
}
