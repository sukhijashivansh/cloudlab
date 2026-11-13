package dev.cloudlab.engine.services.verifiedpermissions.model;

import io.quarkus.runtime.annotations.RegisterForReflection;

@RegisterForReflection
public record EntityIdentifier(String entityType, String entityId) {}
