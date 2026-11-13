package dev.cloudlab.engine.services.eventbridge.model;

import io.quarkus.runtime.annotations.RegisterForReflection;

@RegisterForReflection
public enum ArchiveState {
    ENABLED, DISABLED, CREATING, UPDATING, DELETING
}
