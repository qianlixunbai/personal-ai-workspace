package io.github.qianlixunbai.workspace.persistence;

import io.github.qianlixunbai.workspace.memory.PrivateMemoryDirectory;
import io.github.qianlixunbai.workspace.security.WindowsNativeGate;
import io.github.qianlixunbai.workspace.security.WindowsPrivateAcl;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.sql.*;
import java.util.Arrays;
import static io.github.qianlixunbai.workspace.persistence.TrustedDatabaseConfiguration.*;

/** Device-local evidence independent of database.dpapi. Never part of the portable data. */
final class ProfileDatabaseIdentity {
    private record Target(long databaseOid, long roleOid, String systemIdentifier, boolean syntheticHistory) {
        Target {
            if (databaseOid <= 0 || roleOid <= 0 || systemIdentifier == null
                    || !systemIdentifier.matches("[1-9][0-9]{0,19}")) throw new IllegalArgumentException();
        }
    }
    private final Path root;
    private final String digest;
    private final Target expected;
    private Target observed;
    private volatile boolean bound;
    private static Path marker(Path root) { return root.resolve("evidence/workspace-postgresql.dpapi"); }

    private static Path selection(Path root) { return root.resolve("data/postgresql.selected"); }

    static ProfileDatabaseIdentity candidate(Path root) {
        return new ProfileDatabaseIdentity(root, null, null);
    }

    private ProfileDatabaseIdentity(Path root, String digest, Target expected) {
        this.root = root;
        this.digest = digest;
        this.expected = expected;
    }

    static String withoutConfiguration(Path root) throws IOException {
        Path data = root.resolve("data");
        if (!Files.notExists(marker(root), LinkOption.NOFOLLOW_LINKS)
                || !Files.notExists(selection(root), LinkOption.NOFOLLOW_LINKS)
                || !Files.notExists(root.resolve("evidence/sqlite-activation"), LinkOption.NOFOLLOW_LINKS)
                || !Files.notExists(root.getParent().getParent().resolve("Recovery/synthetic-targets").resolve(root.getFileName()), LinkOption.NOFOLLOW_LINKS)
                || WindowsNativeGate.maintenanceRuntime() != null)
            throw new Failure(Reason.POSTGRESQL_NOT_CONFIGURED);

        Path memory = data.resolve("memory.db"), knowledge = data.resolve("knowledge/knowledge.db");
        if (Files.notExists(memory, LinkOption.NOFOLLOW_LINKS)) {
            // Only a pristine development Profile may use the existing first-start SQLite path.
            try (var entries = Files.list(data)) {
                if (entries.findAny().isEmpty() && Files.notExists(root.resolve("credentials/client-token"), LinkOption.NOFOLLOW_LINKS)
                        && Files.notExists(root.resolve("evidence/workspace-sqlite.dpapi"), LinkOption.NOFOLLOW_LINKS))
                    return "NEW_PROFILE";
            }
            throw new Failure(Reason.CONFIGURATION_MISSING);
        }
        sqlite(memory, WorkspaceSchema.VERSION);
        // Pre-Knowledge Profiles have no Knowledge directory. Never recreate a missing DB inside one.
        if (!Files.notExists(knowledge.getParent(), LinkOption.NOFOLLOW_LINKS)) sqlite(knowledge, 1);
        return "LEGACY_SQLITE";
    }

    static void checkHistory(Path root) throws IOException {
        Path directory = root.resolve("data/knowledge-answer-history");
        if (!Files.notExists(directory, LinkOption.NOFOLLOW_LINKS)) sqlite(directory.resolve("history.db"), 2);
    }

    boolean syntheticHistory() { return expected != null && expected.syntheticHistory; }

    boolean allowsHistory(int version) {
        if (version != 3) return !syntheticHistory();
        // Only the fresh PG17 development fixture issues this protected binding. An old binding,
        // a missing file, or an empty table alone says nothing about the original history.
        return syntheticHistory() && WindowsNativeGate.maintenanceRuntime() == null
                && Files.notExists(root.resolve("data/knowledge-answer-history"), LinkOption.NOFOLLOW_LINKS)
                && Files.notExists(root.resolve("evidence/workspace-sqlite.dpapi"), LinkOption.NOFOLLOW_LINKS)
                && Files.notExists(root.getParent().getParent().resolve("Recovery/synthetic-targets").resolve(root.getFileName()), LinkOption.NOFOLLOW_LINKS);
    }

    // Before this contract, a completed PostgreSQL switch could leave both SQLite files behind.
    // Existing files alone cannot authorize going back to them after loss of database.dpapi.
    static void admitSqlite(Path root, String kind, LegacyConsent consent) throws IOException {
        Path receipt = root.resolve("evidence/workspace-sqlite.dpapi");
        byte[] identity = ("SQLite/1/" + root.getFileName() + "/" + Identity.read(root, true)).getBytes(StandardCharsets.US_ASCII);
        SqliteSourceLease.absent(root.resolve("data/database.dpapi"));
        if (!kind.equals(withoutConfiguration(root))) throw new Failure(Reason.DATABASE_IDENTITY_MISMATCH);
        if (Files.notExists(receipt, LinkOption.NOFOLLOW_LINKS)) {
            if ("LEGACY_SQLITE".equals(kind) && (consent == null || !consent.confirm()))
                throw new Failure(Reason.CONFIGURATION_MISSING);
            SqliteSourceLease.absent(root.resolve("data/database.dpapi"));
            SqliteSourceLease.absent(selection(root));
            MaintenanceConfiguration.writeNew(receipt, Protection.protect(identity));
        }
        try (var pin = new SqliteSourceLease.FilePin(receipt)) {
            if (!Arrays.equals(identity, Protection.unprotect(MaintenanceConfiguration.read(pin))))
                throw new Failure(Reason.DATABASE_IDENTITY_MISMATCH);
        }
    }

    private static void sqlite(Path file, int supported) throws IOException {
        PrivateMemoryDirectory.noLinks(file);
        if (Files.notExists(file, LinkOption.NOFOLLOW_LINKS)) throw new Failure(Reason.CONFIGURATION_MISSING);
        WindowsPrivateAcl.verify(file, false);
        // Read only the SQLite header. The owning stores still check schema and handle journals.
        try (var input = Files.newInputStream(file, LinkOption.NOFOLLOW_LINKS)) {
            byte[] header = input.readNBytes(64);
            if (header.length != 64 || !Arrays.equals(header, 0, 16, "SQLite format 3\0".getBytes(StandardCharsets.US_ASCII), 0, 16))
                throw new Failure(Reason.CONFIGURATION_UNTRUSTED);
            int version = ByteBuffer.wrap(header).getInt(60);
            if (version < 1 || version > supported) throw new Failure(Reason.SCHEMA_INCOMPATIBLE);
        }
    }

    static ProfileDatabaseIdentity load(Path root, String digest) throws IOException {
        Path file = marker(root);
        // A separate selection survives loss of the protected binding file. Never auto-rebind.
        if (Files.notExists(file, LinkOption.NOFOLLOW_LINKS)) {
            if (!Files.notExists(selection(root), LinkOption.NOFOLLOW_LINKS)) throw new Failure(Reason.CONFIGURATION_MISSING);
            return new ProfileDatabaseIdentity(root, digest, null);
        }
        WindowsPrivateAcl.verify(selection(root), false);
        try (var pin = new SqliteSourceLease.FilePin(file)) {
            byte[] plain = Protection.unprotect(MaintenanceConfiguration.read(pin));
            try {
                String[] parts = new String(plain, StandardCharsets.US_ASCII).split("/", -1);
                boolean synthetic = parts.length == 7 && "B2-EMPTY".equals(parts[0])
                        && parts[6].equals(Identity.read(root, true));
                if (!synthetic && (parts.length != 6 || !"1".equals(parts[0]))) throw new Failure(Reason.CONFIGURATION_UNTRUSTED);
                if (!root.getFileName().toString().equals(parts[1]) || !digest.equals(parts[2]))
                    throw new Failure(Reason.DATABASE_IDENTITY_MISMATCH);
                var target = new Target(Long.parseLong(parts[3]), Long.parseLong(parts[4]), parts[5], synthetic);
                return new ProfileDatabaseIdentity(root, digest, target);
            } finally { Arrays.fill(plain, (byte) 0); }
        }
    }

    // Reserve the selection first. An interrupted SAVE must not expose a previous SQLite store.
    void publish(Path admitted, String ciphertextDigest) throws IOException {
        if (!root.equals(admitted) || observed == null) throw new Failure(Reason.DATABASE_IDENTITY_MISMATCH);
        SqliteSourceLease.absent(marker(root));
        String record = "1/" + root.getFileName() + "/" + ciphertextDigest + "/" + observed.databaseOid + "/" + observed.roleOid + "/" + observed.systemIdentifier;
        WindowsPrivateAcl.createFile(selection(root));
        MaintenanceConfiguration.writeNew(marker(root), Protection.protect(record.getBytes(StandardCharsets.US_ASCII)));
    }

    // The first successful V1/V2 preflight binds a legacy configuration. A status GET cannot publish.
    void bind() throws IOException {
        if (observed == null) throw new Failure(Reason.DATABASE_IDENTITY_MISMATCH);
        try (var config = new SqliteSourceLease.FilePin(root.resolve("data/database.dpapi"))) {
            if (config.channel.size() > 16384 || !digest.equals(config.digest())) throw new Failure(Reason.DATABASE_IDENTITY_MISMATCH);
            if (expected == null) publish(root, digest);
            if (!observed.equals(load(root, digest).expected)) throw new Failure(Reason.DATABASE_IDENTITY_MISMATCH);
            bound = true;
        }
    }

    void requireCurrent() throws IOException {
        if (!bound) return;
        Path file = root.resolve("data/database.dpapi");
        if (Files.notExists(file, LinkOption.NOFOLLOW_LINKS)) throw new Failure(Reason.POSTGRESQL_NOT_CONFIGURED);
        try (var config = new SqliteSourceLease.FilePin(file)) {
            if (config.channel.size() > 16384 || !digest.equals(config.digest()) || !observed.equals(load(root, digest).expected))
                throw new Failure(Reason.DATABASE_IDENTITY_MISMATCH);
        }
    }

    synchronized boolean matches(Connection db, String database, String username, int port) throws SQLException {
        try (var statement = db.createStatement(); var row = statement.executeQuery(
                "SELECT d.oid,r.oid,d.datname,r.rolname,pg_catalog.inet_server_port(),c.system_identifier::text "
                + "FROM pg_catalog.pg_control_system() c,pg_catalog.pg_database d,pg_catalog.pg_roles r "
                + "WHERE d.datname=current_database() AND r.rolname=session_user AND current_user=session_user "
                + "AND pg_catalog.inet_server_addr()='127.0.0.1'")) {
            if (!row.next() || !database.equals(row.getString(3)) || !username.equals(row.getString(4)) || port != row.getInt(5))
                return false;
            // OIDs can repeat in another cluster. Never downgrade if system identity is unavailable.
            var target = new Target(row.getLong(1), row.getLong(2), row.getString(6), syntheticHistory());
            if (row.next() || expected != null && !expected.equals(target)
                    || observed != null && !observed.equals(target)) return false;
            observed = target;
            return true;
        }
    }
}
