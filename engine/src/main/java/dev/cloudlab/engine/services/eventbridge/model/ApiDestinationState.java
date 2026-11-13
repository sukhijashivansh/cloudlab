package dev.cloudlab.engine.services.eventbridge.model;

import io.quarkus.runtime.annotations.RegisterForReflection;

@RegisterForReflection
public enum ApiDestinationState {
    ACTIVE,
    INACTIVE
}
