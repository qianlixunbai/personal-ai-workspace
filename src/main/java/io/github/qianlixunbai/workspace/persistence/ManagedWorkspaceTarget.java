package io.github.qianlixunbai.workspace.persistence;

import io.github.qianlixunbai.workspace.security.WindowsNativeGate;
import io.github.qianlixunbai.workspace.security.WindowsPrivateAcl;
import org.flywaydb.core.Flyway;
import org.postgresql.ds.PGSimpleDataSource;
import org.postgresql.util.PasswordUtil;
import org.springframework.core.env.StandardEnvironment;
import tools.jackson.core.StreamReadFeature;
import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.json.JsonMapper;
import java.io.IOException;
import java.nio.file.*;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.sql.*;
import java.util.*;
import static io.github.qianlixunbai.workspace.persistence.TrustedDatabaseConfiguration.*;

/** Fresh managed clusters only. Invoked in the admitted, one-shot non-Web setup child. */
final class ManagedWorkspaceTarget {
    private ManagedWorkspaceTarget() {}
    private static final JsonMapper JSON = JsonMapper.builder().enable(StreamReadFeature.STRICT_DUPLICATE_DETECTION)
            .enable(DeserializationFeature.FAIL_ON_TRAILING_TOKENS).build();
    static final Map<String,String> PRIVILEGES;
    static {
        var grants = new HashMap<>(NativeProfileRecovery.PREPARED_PRIVILEGES);
        grants.put("knowledge_answers", "SELECT,INSERT,DELETE");
        grants.put("knowledge_answer_scopes", "SELECT,INSERT");
        grants.put("profile_binding", "SELECT");
        grants.put("profile_import_receipts", "");
        PRIVILEGES = Map.copyOf(grants);
    }

    static void prepare(byte[] request) throws Exception {
        Path root = WindowsNativeGate.profileRoot();
        ProfileDatabaseIdentity.requireNew(root);
        String id = root.getFileName().toString();
        if (!id.matches("[a-f0-9]{32}")) throw new IOException();
        String database = "paw_w_" + id, owner = "w_owner_" + id, app = "w_app_" + id;
        // No caller-supplied JDBC target or administrator password. The native owner wraps
        // the pinned registration for this admitted child only, after verifying the listener.
        if (request.length > 16384) throw new IOException();
        Path intent = root.resolve("evidence/managed-postgresql.intent");
        String instance = new String(readBounded(intent, 32), StandardCharsets.US_ASCII);
        if (!instance.matches("[a-f0-9]{32}")) throw new IOException();
        Path parent = root.getParent().getParent().resolve("Database/17");
        Path clusterRoot = parent.resolve(instance), directory = clusterRoot.resolve("data");
        var registration = readBounded(parent.resolve(instance + ".dpapi"), 16384);
        String purpose = "PAW-PG17/FRESH/" + ProcessHandle.current().pid();
        if (!Arrays.equals(registration, Protection.unprotect(request, purpose.getBytes(StandardCharsets.US_ASCII))))
            throw new Failure(Reason.DATABASE_IDENTITY_MISMATCH);
        String entropy = "PAW-PG17/1/" + instance + "/" + id + "/" + Identity.read(clusterRoot, true) + "/"
                + Identity.read(directory, true) + "/" + Identity.read(root, true);
        byte[] plain = Protection.unprotect(registration, entropy.getBytes(StandardCharsets.US_ASCII));
        int port;
        String system, password;
        try {
            var stamp = JSON.readTree(plain);
            if (!stamp.isObject() || stamp.size() != 7 || stamp.path("Major").asInt() != 17
                    || !instance.equals(stamp.path("InstanceId").asString()) || !id.equals(stamp.path("ProfileId").asString())
                    || !stamp.path("Port").isIntegralNumber() || !stamp.path("Port").canConvertToInt()) throw new IOException();
            port = stamp.path("Port").intValue();
            system = stamp.path("SystemIdentifier").asString();
            byte[] secret = Base64.getDecoder().decode(stamp.path("Password").asString());
            try { password = new String(secret, StandardCharsets.US_ASCII); }
            finally { Arrays.fill(secret, (byte)0); }
            if (port < 49152 || port > 65535 || !system.matches("[1-9][0-9]{0,19}")
                    || !password.matches("[0-9a-f]{64}")) throw new IOException();
        } finally { Arrays.fill(plain, (byte)0); }
        var admin = new PGSimpleDataSource();
        admin.setServerNames(new String[]{"127.0.0.1"});
        admin.setPortNumbers(new int[]{port});
        admin.setDatabaseName("postgres");
        admin.setUser("paw_admin");
        admin.setPassword(password);
        admin.setRequireAuth("scram-sha-256");
        admin.setConnectTimeout(5);
        admin.setSocketTimeout(30);
        admin.setOptions("-c search_path=pg_catalog -c lock_timeout=3000 -c statement_timeout=30000");
        try (var cluster = admin.getConnection(); var s = cluster.createStatement()) {
            verifyServer(cluster, "postgres", port, system, directory);
            try (var r = s.executeQuery("""
                    SELECT pg_try_advisory_lock(170017,4)
                      AND (SELECT count(*)=3 AND bool_and(datname IN ('postgres','template0','template1')) FROM pg_database)
                      AND (SELECT count(*)=1 AND bool_and(rolname='paw_admin' AND rolsuper) FROM pg_roles WHERE rolname !~ '^pg_')
                      AND NOT EXISTS (SELECT FROM pg_class WHERE relnamespace='public'::regnamespace)
                    """)) {
                if (!r.next() || !r.getBoolean(1)) throw new Failure(Reason.DATABASE_IDENTITY_MISMATCH);
            }
            // First durable reservation. Interrupted creation cannot become a new SQLite Profile.
            ProfileDatabaseIdentity.requireNew(root);
            WindowsPrivateAcl.createFile(root.resolve("data/postgresql.selected"));
            s.execute("REVOKE ALL ON DATABASE postgres, template0, template1 FROM PUBLIC");
            s.execute("CREATE ROLE " + owner + " NOLOGIN NOINHERIT");
            s.execute("CREATE ROLE " + app + " NOLOGIN NOINHERIT");
            s.execute("CREATE DATABASE " + database + " OWNER " + owner + " TEMPLATE template0 ENCODING 'UTF8'");
            s.execute("REVOKE ALL ON DATABASE " + database + " FROM PUBLIC");
            admin.setDatabaseName(database);
            try (var target = admin.getConnection(); var sql = target.createStatement()) {
                verifyServer(target, database, port, system, directory);
                sql.execute("REVOKE ALL ON SCHEMA public FROM PUBLIC");
                sql.execute("CREATE SCHEMA workspace AUTHORIZATION " + owner);
                sql.execute("ALTER DEFAULT PRIVILEGES FOR ROLE " + owner + " REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC");
                // Every physical Flyway connection starts as this domain's NOLOGIN owner.
                admin.setOptions(admin.getOptions() + " -c role=" + owner);
                var flyway = Flyway.configure().dataSource(admin).schemas("workspace").defaultSchema("workspace")
                        .locations("classpath:db/workspace/migration").target("4").createSchemas(false)
                        .baselineOnMigrate(false).cleanDisabled(true).load();
                if (flyway.migrate().migrationsExecuted != 4) throw new SQLException();
                flyway.validate();
                sql.execute("SET search_path=workspace,pg_catalog");
                if (WorkspaceSchema.postgresqlVersion(target) != 4) throw new SQLException();
                sql.execute("GRANT EXECUTE ON FUNCTION pg_catalog.pg_control_system() TO " + app);
                sql.execute("ALTER ROLE " + app + " IN DATABASE " + database + " SET search_path=workspace,pg_catalog");
                sql.execute("GRANT USAGE ON SCHEMA workspace TO " + app);
                for (var entry : PRIVILEGES.entrySet())
                    if (!entry.getValue().isEmpty())
                        sql.execute("GRANT " + entry.getValue() + " ON workspace." + entry.getKey() + " TO " + app);
                sql.execute("GRANT UPDATE(status,result,finished,error_code,error_phase) ON workspace.knowledge_answers TO " + app);
                long databaseOid, appOid;
                try (var insert = target.prepareStatement("""
                        INSERT INTO workspace.profile_binding
                        SELECT 1,?::uuid,c.system_identifier::text,d.oid,d.datdba,a.oid
                        FROM pg_catalog.pg_control_system() c,pg_database d,pg_roles a
                        WHERE d.datname=current_database() AND a.rolname=?
                        RETURNING database_oid, application_oid
                        """)) {
                    insert.setString(1, id);
                    insert.setString(2, app);
                    try (var result = insert.executeQuery()) {
                        if (!result.next()) throw new SQLException();
                        databaseOid = result.getLong(1);
                        appOid = result.getLong(2);
                    }
                }
                var identity = ProfileDatabaseIdentity.managed(root, databaseOid, appOid, system,
                        MaintenanceTarget.managedStructure(target, id));
                String secret = HexFormat.of().formatHex(new SecureRandom().generateSeed(32));
                byte[] configuration = JSON.writeValueAsBytes(Map.of("format",1,"backend","postgresql",
                        "host","127.0.0.1","port",port,"database",database,"username",app,"password",secret));
                try {
                    // No plaintext password in SQL. Only the one-shot child knows the unissued app secret.
                    sql.execute("GRANT CONNECT ON DATABASE " + database + " TO " + app);
                    sql.execute("ALTER ROLE " + app + " LOGIN PASSWORD '" + PasswordUtil.encodeScramSha256(secret.toCharArray()) + "'");
                    var source = managed(configuration, identity);
                    install(new StandardEnvironment(), source);
                    save(configuration, source);
                    reopen(port, system);
                } catch (Exception | LinkageError failure) {
                    // Never drop possibly valuable data. Quarantine the new, unpublished identity.
                    s.execute("ALTER ROLE " + app + " NOLOGIN");
                    throw failure;
                } finally { Arrays.fill(configuration, (byte)0); }
            }
        } finally { admin.setPassword(null); }
    }

    private static byte[] readBounded(Path path, int limit) throws IOException {
        String key = Identity.read(path, false);
        try (var in = Files.newInputStream(path, LinkOption.NOFOLLOW_LINKS)) {
            byte[] bytes = in.readNBytes(limit + 1);
            if (bytes.length == 0 || bytes.length > limit || !key.equals(Identity.read(path, false))) throw new IOException();
            return bytes;
        }
    }

    private static void verifyServer(Connection db, String database, int port, String system, Path directory) throws Exception {
        try (var s = db.createStatement(); var r = s.executeQuery("""
                SELECT current_database(), inet_server_port(), system_identifier::text, current_setting('data_directory'),
                       current_setting('cluster_name')
                FROM pg_catalog.pg_control_system() WHERE current_user=session_user AND session_user='paw_admin'
                  AND inet_server_addr()='127.0.0.1' AND current_setting('listen_addresses')='127.0.0.1'
                  AND current_setting('server_version_num')::int/10000=17 AND current_setting('server_encoding')='UTF8'
                  AND current_setting('data_checksums')='on' AND current_setting('password_encryption')='scram-sha-256'
                """)) {
            if (!r.next() || !database.equals(r.getString(1)) || port != r.getInt(2) || !system.equals(r.getString(3))
                    || !directory.equals(Path.of(r.getString(4))) || !("paw_" + directory.getParent().getFileName()).equals(r.getString(5))
                    || r.next()) throw new Failure(Reason.DATABASE_IDENTITY_MISMATCH);
        }
    }

    static void reopen(int port, String system) throws Exception {
        var env = new StandardEnvironment();
        var source = load();
        if (!("jdbc:postgresql://127.0.0.1:" + port + "/paw_w_" + WindowsNativeGate.profileRoot().getFileName())
                .equals(source.getProperty("workspace.persistence.postgresql.url"))) throw new Failure(Reason.DATABASE_IDENTITY_MISMATCH);
        installRuntime(env, source, null);
        if (!managed(env)) throw new Failure(Reason.DATABASE_IDENTITY_MISMATCH);
        try (var db = new WorkspacePostgresqlConfiguration().runtimeDataSource(env).getConnection();
             var s = db.createStatement(); var r = s.executeQuery("SELECT system_identifier FROM workspace.profile_binding")) {
            if (!r.next() || !system.equals(r.getString(1)) || r.next()) throw new Failure(Reason.DATABASE_IDENTITY_MISMATCH);
        }
    }
}
