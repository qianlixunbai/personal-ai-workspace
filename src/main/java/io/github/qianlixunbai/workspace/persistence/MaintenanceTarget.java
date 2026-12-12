package io.github.qianlixunbai.workspace.persistence;

import java.sql.*;
import javax.sql.DataSource;
import java.io.IOException;
import java.util.List;

/** Durable identity plus a once-only receipt committed with both domains. No DDL or grants.
 * Physical cluster clones can share system identifiers: this is not remote attestation.
 * Missing identity privileges or target extension fail closed, never fall back to names. */
public final class MaintenanceTarget {
    private MaintenanceTarget() {}
    public record Binding(String systemIdentifier, long databaseOid, long roleOid, long ownerOid,
                          long schemaOid, long receiptOid, String operation) {
        public Binding {
            if (systemIdentifier == null || !systemIdentifier.matches("[1-9][0-9]{0,19}")
                    || databaseOid <= 0 || roleOid <= 0 || ownerOid <= 0 || schemaOid <= 0 || receiptOid <= 0
                    || operation == null || !operation.matches("[0-9a-f]{32}")) throw new IllegalArgumentException();
        }
        @Override public String toString() { return "MaintenanceTarget[private]"; }
    }

    /** V4 is issued only after trusted Flyway validation. Pin definitions and ACLs, never row
     * data or planner statistics. The older maintenance_import contract stays independent. */
    static String managedStructure(Connection db, String id) throws SQLException {
        try (var check = db.prepareStatement("""
                SELECT replace(b.profile_id::text,'-',''), o.rolname
                FROM workspace.profile_binding b, pg_catalog.pg_database d, pg_catalog.pg_roles o,
                     pg_catalog.pg_roles a, pg_catalog.pg_namespace n, pg_catalog.pg_control_system() c
                WHERE d.datname=current_database() AND b.database_oid=d.oid AND b.system_identifier=c.system_identifier::text
                  AND b.application_oid=a.oid AND a.rolname=? AND b.owner_oid=d.datdba AND o.oid=d.datdba
                  AND NOT (o.rolcanlogin OR o.rolsuper OR o.rolcreatedb OR o.rolcreaterole OR o.rolreplication OR o.rolbypassrls)
                  AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member=o.oid OR roleid IN (o.oid,a.oid))
                  AND n.nspname='workspace' AND n.nspowner=o.oid
                  AND NOT EXISTS (SELECT FROM pg_namespace WHERE has_schema_privilege(a.oid,oid,'CREATE'))
                  AND NOT EXISTS (SELECT FROM pg_class WHERE relnamespace=n.oid AND relowner<>o.oid)
                  AND NOT EXISTS (SELECT FROM pg_proc WHERE pronamespace=n.oid AND proowner<>o.oid)
                  AND NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid IN
                    ('workspace.profile_binding'::regclass,'workspace.profile_import_receipts'::regclass) AND attacl IS NOT NULL)
                """)) {
            check.setString(1, "w_app_" + id);
            try (var r = check.executeQuery()) {
                if (!r.next() || !id.equals(r.getString(1)) || !("w_owner_" + id).equals(r.getString(2)) || r.next())
                    throw new SQLException();
            }
        }
        try (var s = db.createStatement(); var r = s.executeQuery("""
                WITH objects AS (SELECT * FROM pg_class WHERE relnamespace='workspace'::regnamespace),
                entries(value) AS (
                    SELECT json_build_array('object',oid,relname,relkind,relpersistence,relrowsecurity,relforcerowsecurity,relacl)::text FROM objects
                    UNION ALL SELECT json_build_array('column',attrelid,attnum,attname,atttypid,atttypmod,attnotnull,attcollation,attacl)::text
                      FROM pg_attribute WHERE attrelid IN (SELECT oid FROM objects) AND attnum>0
                    UNION ALL SELECT json_build_array('default',adrelid,adnum,pg_get_expr(adbin,adrelid))::text
                      FROM pg_attrdef WHERE adrelid IN (SELECT oid FROM objects)
                    UNION ALL SELECT json_build_array('constraint',conrelid,conname,convalidated,pg_get_constraintdef(oid))::text
                      FROM pg_constraint WHERE connamespace='workspace'::regnamespace
                    UNION ALL SELECT json_build_array('index',indexrelid,indisvalid,indisready,pg_get_indexdef(indexrelid))::text
                      FROM pg_index WHERE indrelid IN (SELECT oid FROM objects)
                    UNION ALL SELECT json_build_array('trigger',tgrelid,tgenabled,pg_get_triggerdef(oid))::text
                      FROM pg_trigger WHERE tgrelid IN (SELECT oid FROM objects)
                    UNION ALL SELECT json_build_array('function',oid,proacl,pg_get_functiondef(oid))::text
                      FROM pg_proc WHERE pronamespace='workspace'::regnamespace
                    UNION ALL SELECT json_build_array('migration',installed_rank,version,type,script,checksum,success)::text
                      FROM workspace.flyway_schema_history)
                SELECT encode(sha256(convert_to(string_agg(value,chr(10) ORDER BY value COLLATE "C"),'UTF8')),'hex') FROM entries
                """)) {
            if (!r.next()) throw new SQLException();
            return r.getString(1);
        }
    }

    static Binding identify(Connection db, String operation) throws SQLException {
        try (var s = db.createStatement(); var r = s.executeQuery("""
                SELECT c.system_identifier::text,d.oid,r.oid,d.datdba,n.oid,t.oid,
                  t.relkind='r' AND NOT t.relrowsecurity AND NOT t.relforcerowsecurity
                  AND t.relpersistence='p' AND t.relowner<>r.oid AND n.nspowner<>r.oid
                  AND NOT pg_has_role(r.oid,t.relowner,'MEMBER')
                  AND NOT pg_has_role(r.oid,n.nspowner,'MEMBER')
                  AND NOT pg_has_role(r.oid,d.datdba,'MEMBER')
                  AND NOT has_any_column_privilege(current_user,t.oid,'UPDATE')
                  AND NOT has_table_privilege(current_user,t.oid,'DELETE')
                  AND NOT has_table_privilege(current_user,t.oid,'TRUNCATE')
                  AND has_table_privilege(current_user,t.oid,'SELECT')
                  AND has_table_privilege(current_user,t.oid,'INSERT')
                FROM pg_catalog.pg_control_system() c,pg_catalog.pg_database d,pg_catalog.pg_roles r,
                  pg_catalog.pg_namespace n,pg_catalog.pg_class t
                WHERE d.datname=current_database() AND r.rolname=current_user
                  AND n.nspname='workspace' AND t.relnamespace=n.oid AND t.relname='maintenance_import'
                """)) {
            if (!r.next() || !r.getBoolean(7)) throw new SQLException();
            var binding = new Binding(r.getString(1),r.getLong(2),r.getLong(3),r.getLong(4),
                    r.getLong(5),r.getLong(6),operation);
            if (r.next()) throw new SQLException();
            return binding;
        }
    }

    static void insert(Connection db, Binding binding) throws SQLException {
        if (!binding.equals(identify(db,binding.operation))) throw new SQLException();
        try (var s=db.createStatement(); var r=s.executeQuery("SELECT count(*) FROM workspace.maintenance_import")) {
            if (!r.next() || r.getLong(1)!=0) throw new SQLException();
        }
        try (var s=db.prepareStatement("INSERT INTO workspace.maintenance_import(singleton,operation) VALUES(1,?)")) {
            s.setString(1,binding.operation); if(s.executeUpdate()!=1) throw new SQLException();
        }
    }

    static boolean matches(Connection db, Binding binding) throws SQLException {
        if (!binding.equals(identify(db,binding.operation))) return false;
        try (var s=db.createStatement();var r=s.executeQuery("SELECT singleton,operation FROM workspace.maintenance_import")) {
            return r.next() && r.getInt(1)==1 && binding.operation.equals(r.getString(2)) && !r.next();
        }
    }

    /** Retain table-level write exclusion while local configuration is prepared/published.
     * New connections perform the complete content check; this never imports or alters data. */
    static Connection holdVerified(DataSource target, SqliteCombinedMigration.Expected expected) throws IOException {
        return hold(target,expected,true);
    }
    /** Inspection after a writable Runtime session must preserve later business data. */
    static Connection holdCurrentBinding(DataSource target,SqliteCombinedMigration.Expected expected)throws IOException {
        return hold(target,expected,false);
    }
    private static Connection hold(DataSource target,SqliteCombinedMigration.Expected expected,boolean importedContent)throws IOException {
        Connection db=null;
        try {
            if(expected==null || expected.binding()==null) throw new SQLException();
            db=target.getConnection(); if(!db.getAutoCommit()) throw new SQLException();
            PostgresqlWorkspace.verify(db); db.setAutoCommit(false);
            try(var s=db.createStatement()) {
                s.execute("SET LOCAL lock_timeout='3s'"); s.execute("SET LOCAL statement_timeout='30s'");
                // Table locks include non-cooperating SQL writers; advisory locks alone do not.
                for(String table:List.of("write_lock","knowledge_control","maintenance_import","sqlite_import",
                        "knowledge_sqlite_import","memory_items","conversations","conversation_turns",
                        "conversation_messages","conversation_memory_selections","knowledge_documents",
                        "knowledge_revisions","knowledge_jobs","knowledge_deletes","knowledge_chunks","knowledge_index_metadata"))
                    s.execute("LOCK TABLE workspace."+table+(List.of("maintenance_import","sqlite_import","knowledge_sqlite_import").contains(table)
                            ? " IN ACCESS SHARE MODE" : " IN SHARE MODE"));
            }
            if(importedContent)verifyHeld(db,expected);
            else verifyCurrentHeld(db,expected);
            return db;
        }catch(Exception failure) {
            if(db!=null)try{db.close();}catch(SQLException ignored){}
            throw new IOException("Bound target verification unavailable; no configuration write");
        }
    }

    static void verifyHeld(Connection db,SqliteCombinedMigration.Expected expected)throws Exception {
        if(db.isClosed()||db.getAutoCommit()||!matches(db,expected.binding())
                ||!SqliteWorkspaceMigration.matchesCommitted(db,expected.workspace())
                ||!io.github.qianlixunbai.workspace.knowledge.SqliteKnowledgeMigration.matchesCommitted(db,expected.knowledge()))throw new SQLException();
    }
    static void verifyCurrentHeld(Connection db,SqliteCombinedMigration.Expected expected)throws Exception {
        if(db.isClosed()||db.getAutoCommit()||!matches(db,expected.binding()))throw new SQLException();
        // Import receipts stay immutable; later business rows are deliberately not re-hashed.
        try(var s=db.createStatement();var r=s.executeQuery("SELECT source_digest FROM workspace.sqlite_import WHERE singleton=1")){
            if(!r.next()||!expected.workspace().contentDigest().equals(r.getString(1))||r.next())throw new SQLException();
        }
        try(var s=db.createStatement();var r=s.executeQuery("SELECT content_digest FROM workspace.knowledge_sqlite_import WHERE singleton=1")){
            if(!r.next()||!expected.knowledge().contentDigest().equals(r.getString(1))||r.next())throw new SQLException();
        }
    }
}
