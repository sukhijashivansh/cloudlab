package dev.cloudlab.engine.services.opensearch.model;

import io.quarkus.runtime.annotations.RegisterForReflection;

/**
 * Who owns the storage a domain's container mounts, stamped on the domain record when
 * the storage is selected. Deletion acts on this marker rather than recomputing
 * ownership from whatever configuration holds at delete time: a recomputed name no
 * longer matches the persisted one as soon as the resource namespace changes, and a
 * name an operator picked through {@code cloudlab.services.opensearch.data-volume} can
 * be spelled exactly like one CloudLab derives.
 *
 * <p>Null on records written before this field existed, which predate configured data volumes
 * and therefore always have CloudLab-managed storage.</p>
 */
@RegisterForReflection
public enum VolumeOwnership {

    /** CloudLab derived the per-domain volume name; deletion removes it per storage policy. */
    CLOUDLAB_MANAGED,

    /** The operator named the volume through {@code cloudlab.services.opensearch.data-volume}; never removed. */
    OPERATOR_NAMED,

    /** The operator bind-mounted a host path through {@code cloudlab.services.opensearch.data-volume}; never removed. */
    OPERATOR_BIND
}
