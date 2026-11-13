package dev.cloudlab.engine.services.rds.container;

import dev.cloudlab.engine.core.common.docker.ContainerLifecycleManager.EndpointInfo;
import dev.cloudlab.engine.services.rds.model.DatabaseEngine;

/** Resolves the current reachable endpoint of the container owned by an RDS runtime. */
@FunctionalInterface
public interface RdsBackendEndpointResolver {

    EndpointInfo resolveBackendEndpoint(String runtimeId, DatabaseEngine engine);
}
