package dev.cloudlab.engine.services.networkfirewall;

/** Fired after any Network Firewall write, so enforced instances pick up the new rules. */
public record NetworkFirewallChanged(String region) {}
