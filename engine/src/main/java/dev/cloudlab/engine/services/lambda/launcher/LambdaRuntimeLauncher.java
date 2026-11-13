package dev.cloudlab.engine.services.lambda.launcher;

import dev.cloudlab.engine.services.lambda.model.LambdaFunction;

/**
 * Starts and stops Lambda execution environments. Implementations back each
 * environment with a concrete runtime: a Docker container ({@link ContainerLauncher})
 * or a Kubernetes pod ({@code KubernetesPodLauncher}). Selected at startup by
 * {@code cloudlab.services.lambda.executor}.
 */
public interface LambdaRuntimeLauncher {

    ContainerHandle launch(LambdaFunction fn);

    default boolean supportsProvisionedConcurrency() {
        return false;
    }

    default ContainerHandle launchProvisioned(LambdaFunction fn) {
        throw new UnsupportedOperationException("Provisioned concurrency is not supported by this Lambda executor");
    }

    void stop(ContainerHandle handle);

    boolean isAlive(ContainerHandle handle);
}
