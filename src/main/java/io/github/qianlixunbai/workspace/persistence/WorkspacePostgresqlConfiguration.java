package io.github.qianlixunbai.workspace.persistence;

import org.postgresql.ds.PGSimpleDataSource;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.annotation.*;
import org.springframework.core.env.Environment;

/** Explicit opt-in only. Credentials come from the existing external configuration mechanism. */
@Configuration(proxyBeanMethods = false)
@ConditionalOnProperty(name = "workspace.persistence.backend", havingValue = "postgresql")
public class WorkspacePostgresqlConfiguration {
    @Bean(name = "workspacePostgresqlDataSource", defaultCandidate = false)
    javax.sql.DataSource runtimeDataSource(Environment environment)throws java.io.IOException {
        var data=workspacePostgresqlDataSource(environment);
        var activation=io.github.qianlixunbai.workspace.security.WindowsNativeGate.maintenanceRuntime();
        if (activation != null) return activation.bindDataSource(data);
        // The preflight connection is not the physical connection used by a store.
        return new org.springframework.jdbc.datasource.AbstractDataSource() {
            public java.sql.Connection getConnection() throws java.sql.SQLException {
                try { TrustedDatabaseConfiguration.requireCurrent(environment); }
                catch (java.io.IOException invalid) { throw new java.sql.SQLException("Profile binding unavailable"); }
                var db = data.getConnection();
                try {
                    if (!TrustedDatabaseConfiguration.matches(environment, db)) throw new java.sql.SQLException("Profile binding changed");
                    int version = WorkspaceSchema.postgresqlVersion(db);
                    if (version < 2 || !TrustedDatabaseConfiguration.allowsHistory(environment, version))
                        throw new java.sql.SQLException("Workspace history binding unavailable");
                    if (version == 3 || version == 4) WorkspaceSchema.verifyPostgresqlHistory(db);
                    return db;
                } catch (java.sql.SQLException | RuntimeException failure) {
                    db.close();
                    throw failure;
                }
            }
            public java.sql.Connection getConnection(String user, String password) throws java.sql.SQLException {
                throw new java.sql.SQLException("Alternate credentials forbidden");
            }
        };
    }
    // Read-only configuration inspection also uses this factory. It must never consume the
    // actual Runtime bean's once-only initialization boundary or release maintenance locks.
    PGSimpleDataSource workspacePostgresqlDataSource(Environment environment) {
        String prefix = "workspace.persistence.postgresql.";
        String url = environment.getRequiredProperty(prefix + "url");
        var match = java.util.regex.Pattern.compile(
                "jdbc:postgresql://(127\\.0\\.0\\.1|localhost|\\[::1\\]):([0-9]{1,5})/([A-Za-z0-9_][A-Za-z0-9_.-]*)").matcher(url);
        if (!match.matches()) throw new IllegalArgumentException("Explicit loopback PostgreSQL URL required");
        int port = Integer.parseInt(match.group(2));
        if (port < 1 || port > 65535) throw new IllegalArgumentException("Invalid PostgreSQL port");
        var data = new PGSimpleDataSource();
        data.setServerNames(new String[]{match.group(1)}); data.setPortNumbers(new int[]{port});
        data.setDatabaseName(match.group(3)); data.setCurrentSchema("workspace,pg_catalog");
        data.setUser(environment.getRequiredProperty(prefix + "username"));
        data.setPassword(environment.getRequiredProperty(prefix + "password"));
        if (TrustedDatabaseConfiguration.managed(environment)) data.setRequireAuth("scram-sha-256");
        data.setConnectTimeout(5); data.setSocketTimeout(30);
        return data;
    }
}
