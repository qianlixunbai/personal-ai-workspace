package io.github.qianlixunbai.workspace.persistence;

import io.github.qianlixunbai.workspace.TestSettings;
import io.github.qianlixunbai.workspace.config.RuntimeProperties;
import io.github.qianlixunbai.workspace.knowledge.KnowledgeConfiguration;
import io.github.qianlixunbai.workspace.security.WindowsNativeGate;
import io.github.qianlixunbai.workspace.security.WindowsPrivateAcl;
import org.postgresql.ds.PGSimpleDataSource;
import org.springframework.context.annotation.AnnotationConfigApplicationContext;
import org.springframework.core.env.MapPropertySource;
import org.springframework.core.env.StandardEnvironment;
import tools.jackson.databind.json.JsonMapper;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import static io.github.qianlixunbai.workspace.persistence.TrustedDatabaseConfiguration.*;
import static org.junit.jupiter.api.Assertions.*;

/** Test-only issuer, after the native host and the single-use PG17 fixture verified both fresh roots. */
public final class SyntheticHistoryProfile {
    private SyntheticHistoryProfile() {}

    public static void bindEmpty(PGSimpleDataSource app, String system) throws Exception {
        var root = WindowsNativeGate.profileRoot();
        assertEquals("NEW_PROFILE", ProfileDatabaseIdentity.withoutConfiguration(root));
        assertEquals("memory_acceptance", app.getDatabaseName());
        assertEquals("memory_fixture_app", app.getUser());
        int port = app.getPortNumbers()[0];
        assertNotEquals(5432, port);
        try (var db = app.getConnection(); var s = db.createStatement(); var r = s.executeQuery("""
                SELECT d.oid,r.oid,c.system_identifier::text FROM pg_database d,pg_roles r,pg_control_system() c
                WHERE d.datname=current_database() AND r.rolname=current_user
                  AND NOT EXISTS (SELECT FROM workspace.memory_items)
                  AND NOT EXISTS (SELECT FROM workspace.conversations)
                  AND NOT EXISTS (SELECT FROM workspace.knowledge_documents)
                  AND NOT EXISTS (SELECT FROM workspace.knowledge_answers)
                """)) {
            assertTrue(r.next());
            assertEquals(system, r.getString(3));
            WorkspaceSchema.verifyPostgresqlHistory(db);
            create(JsonMapper.builder().build().writeValueAsBytes(Map.of("format",1,"backend","postgresql",
                    "host","127.0.0.1","port",port,"database",app.getDatabaseName(),"username",app.getUser(),"password",app.getPassword())));
            // Empty tables and even a valid protected app configuration do not authorize V3.
            assertEquals(Reason.HISTORY_MIGRATION_REQUIRED, assertThrows(Failure.class,
                    () -> installRuntime(new StandardEnvironment(), load(), null)).reason());
            try (var pin = new SqliteSourceLease.FilePin(root.resolve("data/database.dpapi"))) {
                String proof = "B2-EMPTY/" + root.getFileName() + "/" + pin.digest() + "/" + r.getLong(1)
                        + "/" + r.getLong(2) + "/" + system + "/" + Identity.read(root, true);
                WindowsPrivateAcl.createFile(root.resolve("data/postgresql.selected"));
                MaintenanceConfiguration.writeNew(root.resolve("evidence/workspace-postgresql.dpapi"),
                        Protection.protect(proof.getBytes(StandardCharsets.US_ASCII)));
            }
        }
    }

    public static AnnotationConfigApplicationContext open() throws Exception {
        var root = WindowsNativeGate.profileRoot();
        var context = new AnnotationConfigApplicationContext();
        var env = context.getEnvironment();
        installRuntime(env, load(), null);
        env.getPropertySources().addFirst(new MapPropertySource("fixture",Map.of("workspace.data-directory",root.resolve("data").toString())));
        var p = TestSettings.settings(URI.create("http://127.0.0.1:1"));
        context.registerBean(RuntimeProperties.class, () -> new RuntimeProperties(new RuntimeProperties.Security(
                root.resolve("credentials/client-token")), p.ollama(), p.tasks(), p.translate(), p.summarize(), p.ask()));
        context.register(WorkspacePostgresqlConfiguration.class, KnowledgeConfiguration.class, StorageStatusService.class);
        context.refresh();
        var status = context.getBean(StorageStatusService.class).inspect();
        assertEquals("V3_READY", status.workspaceSchema());
        assertEquals("POSTGRESQL_HISTORY", status.historyState());
        return context;
    }
}
