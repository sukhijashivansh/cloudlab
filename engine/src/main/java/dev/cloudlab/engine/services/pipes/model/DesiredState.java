package dev.cloudlab.engine.services.pipes.model;

import io.quarkus.runtime.annotations.RegisterForReflection;

@RegisterForReflection
public enum DesiredState {
    RUNNING,
    STOPPED
}
