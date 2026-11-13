package dev.cloudlab.engine.services.elasticache.model;

import io.quarkus.runtime.annotations.RegisterForReflection;

@RegisterForReflection
public record Endpoint(String address, int port) {}
