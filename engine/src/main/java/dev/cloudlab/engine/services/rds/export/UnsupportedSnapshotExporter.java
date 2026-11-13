package dev.cloudlab.engine.services.rds.export;

import dev.cloudlab.engine.services.rds.model.ExportTask;
import jakarta.enterprise.context.ApplicationScoped;

@ApplicationScoped
public class UnsupportedSnapshotExporter implements SnapshotExporter {

    static final String FAILURE_CAUSE = "CloudLab does not write snapshot data to S3 yet: "
            + "export tasks complete only in mock mode (CLOUDLAB_SERVICES_RDS_MOCK=true)";

    @Override
    public Outcome export(ExportTask task, SnapshotExportSource source, Progress progress) {
        throw new UnsupportedOperationException(FAILURE_CAUSE);
    }
}
