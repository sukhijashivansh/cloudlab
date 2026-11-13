package dev.cloudlab.engine.services.batch.model;

public enum BatchStatus {
    SUBMITTED,
    PENDING,
    RUNNABLE,
    STARTING,
    RUNNING,
    SUCCEEDED,
    FAILED
}
