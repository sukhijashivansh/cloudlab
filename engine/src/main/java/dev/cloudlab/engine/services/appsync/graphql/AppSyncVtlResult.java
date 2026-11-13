package dev.cloudlab.engine.services.appsync.graphql;

import dev.cloudlab.engine.services.appsync.graphql.util.VtlErrorSignal;

import java.util.List;
import java.util.Map;

public record AppSyncVtlResult(
        Object output,
        VtlErrorSignal error,
        List<Map<String, Object>> appendedErrors,
        boolean returned
) {
    public boolean hasError() {
        return error != null;
    }
}
