package dev.cloudlab.engine.services.ecs.model;

import io.quarkus.runtime.annotations.RegisterForReflection;

@RegisterForReflection
public enum NetworkMode {
    bridge, host, awsvpc, none
}