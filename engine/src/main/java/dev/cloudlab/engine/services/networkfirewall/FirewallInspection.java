package dev.cloudlab.engine.services.networkfirewall;

import com.fasterxml.jackson.databind.JsonNode;

import java.util.List;

/**
 * What a firewall endpoint inspects: the firewall's policy and the rule groups it references,
 * each as stored. EC2 compiles this into the packet filter of every instance whose subnet
 * routes traffic to the endpoint.
 */
public record FirewallInspection(String endpointId, String vpcId, JsonNode policy,
                                 List<RuleGroupRef> statelessGroups, List<RuleGroupRef> statefulGroups) {

    public record RuleGroupRef(int priority, JsonNode ruleGroup) {}
}
