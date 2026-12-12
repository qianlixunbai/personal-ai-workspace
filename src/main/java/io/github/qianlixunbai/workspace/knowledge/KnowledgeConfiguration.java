package io.github.qianlixunbai.workspace.knowledge;

import io.github.qianlixunbai.workspace.config.RuntimeProperties;
import io.github.qianlixunbai.workspace.persistence.TrustedDatabaseConfiguration;
import org.springframework.core.env.Environment;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.*;
import java.nio.file.Path;
import javax.sql.DataSource;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Qualifier;

@Configuration
public class KnowledgeConfiguration {
    @Bean(destroyMethod="close") KnowledgeAnswerHistory knowledgeAnswerHistory(@Value("${workspace.data-directory}") Path directory,
            RuntimeProperties p, Environment environment,
            @Qualifier("workspacePostgresqlDataSource") ObjectProvider<DataSource> data) throws java.sql.SQLException {
        if (restricted()) return KnowledgeAnswerHistory.unavailable();
        return switch (environment.getProperty("workspace.persistence.backend","sqlite")) {
            case "sqlite" -> new KnowledgeAnswerHistory(directory, p.security().tokenFile());
            case "postgresql" -> {
                var source = data.getObject();
                if (TrustedDatabaseConfiguration.postgresqlHistory(environment)) yield new KnowledgeAnswerHistory(source);
                // Only a verified legacy PG connection may select the original mixed Profile.
                try (var ignored = source.getConnection()) { }
                yield new KnowledgeAnswerHistory(directory, p.security().tokenFile());
            }
            default -> throw new IllegalArgumentException("Unsupported Knowledge persistence backend");
        };
    }
    @Bean(destroyMethod="close") KnowledgeStore knowledgeStore(@Value("${workspace.data-directory}") Path directory,RuntimeProperties p,
            @Value("${workspace.persistence.backend:sqlite}") String backend,
            @Qualifier("workspacePostgresqlDataSource") ObjectProvider<DataSource> data){
        return switch(backend){case "sqlite"->new KnowledgeStore(directory,p.security().tokenFile());
            case "postgresql"->restricted() ? new KnowledgeStore(data.getObject()) : new KnowledgeStore(data.getObject(),directory,p.security().tokenFile());
            default->throw new IllegalArgumentException("Unsupported Knowledge persistence backend");};
    }
    @Bean(destroyMethod="close") KnowledgeIngestion knowledgeIngestion(KnowledgeStore store){return restricted() ? KnowledgeIngestion.unavailable(store) : new KnowledgeIngestion(store);}
    @Bean KnowledgeBackup knowledgeBackup(KnowledgeStore store,RuntimeProperties p){return new KnowledgeBackup(store,p.security().tokenFile());}
    @Bean(destroyMethod="close") KnowledgeLexicalIndex knowledgeLexicalIndex(KnowledgeStore store){return restricted() ? KnowledgeLexicalIndex.unavailable(store) : new KnowledgeLexicalIndex(store);}
    private static boolean restricted(){return io.github.qianlixunbai.workspace.security.WindowsNativeGate.maintenanceRuntime()!=null;}
}
