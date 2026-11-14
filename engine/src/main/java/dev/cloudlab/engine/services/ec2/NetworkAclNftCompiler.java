package dev.cloudlab.engine.services.ec2;

import dev.cloudlab.engine.services.ec2.model.NetworkAclEntry;

import java.util.Collection;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;
import java.util.stream.Collectors;

/**
 * Builds the network ACL table for one endpoint's namespace. It sits beside the security-group
 * table and runs first: NACL rules are stateless and evaluated in rule-number order, so an allow
 * hands the packet on to the security groups and a deny drops it. Like AWS, a NACL only filters
 * traffic crossing the subnet boundary, so peers in the same subnet skip it.
 */
public final class NetworkAclNftCompiler {

    private NetworkAclNftCompiler() {}

    /** The subnet an endpoint sits in and the entries of the NACL associated with it. */
    public record Policy(String subnetCidr, List<NetworkAclEntry> entries) {}

    private static final String TABLE = "add table inet cloudlab_nacl\n"
            + "add chain inet cloudlab_nacl ingress { type filter hook input priority -20; policy accept; }\n"
            + "add chain inet cloudlab_nacl egress { type filter hook output priority -20; policy accept; }\n"
            + "flush chain inet cloudlab_nacl ingress\n"
            + "flush chain inet cloudlab_nacl egress\n";

    /** A policy of null leaves the table open, for an endpoint whose subnet can't be resolved. */
    public static String compile(SecurityGroupNftCompiler.Endpoint target, Policy policy,
                                 Collection<SecurityGroupNftCompiler.Endpoint> peers, List<String> vpcResolvers) {
        StringBuilder rules = new StringBuilder(TABLE);
        if (policy == null || policy.subnetCidr() == null) {
            return rules.toString();
        }
        rules.append("add rule inet cloudlab_nacl ingress iifname lo accept\n")
                .append("add rule inet cloudlab_nacl egress oifname lo accept\n");
        // Same infrastructure exceptions as the security groups: AWS NACLs never filter the VPC
        // resolver, DHCP or instance metadata. Being stateless, both directions are listed.
        for (String server : vpcResolvers) {
            String family = server.contains(":") ? "ip6" : "ip";
            for (String proto : new String[]{"udp", "tcp"}) {
                rules.append("add rule inet cloudlab_nacl egress ").append(family).append(" daddr ").append(server)
                        .append(' ').append(proto).append(" dport 53 accept\n")
                        .append("add rule inet cloudlab_nacl ingress ").append(family).append(" saddr ").append(server)
                        .append(' ').append(proto).append(" sport 53 accept\n");
            }
        }
        rules.append("add rule inet cloudlab_nacl egress udp sport 68 udp dport 67 accept\n")
                .append("add rule inet cloudlab_nacl ingress udp sport 67 udp dport 68 accept\n")
                .append("add rule inet cloudlab_nacl egress ip daddr 169.254.169.254 accept\n")
                .append("add rule inet cloudlab_nacl ingress ip saddr 169.254.169.254 accept\n");

        List<SecurityGroupNftCompiler.Endpoint> managed = peers == null ? List.of() : peers.stream()
                .filter(peer -> !target.eniId().equals(peer.eniId()))
                .filter(peer -> target.accountId().equals(peer.accountId())
                        && target.region().equals(peer.region()) && target.vpcId().equals(peer.vpcId()))
                .filter(peer -> peer.transportAddress() != null && peer.logicalAddress() != null
                        && !peer.transportAddress().contains(":"))
                .toList();
        for (SecurityGroupNftCompiler.Endpoint peer : managed) {
            if (inCidr(policy.subnetCidr(), peer.logicalAddress())) {
                rules.append("add rule inet cloudlab_nacl ingress ip saddr ").append(peer.transportAddress()).append(" accept\n")
                        .append("add rule inet cloudlab_nacl egress ip daddr ").append(peer.transportAddress()).append(" accept\n");
            }
        }
        // Peers are matched by their logical ENI address but filtered on their Docker address,
        // so plain CIDR rules must not also catch a peer's Docker address.
        String notPeers = managed.isEmpty() ? "" : managed.stream().map(SecurityGroupNftCompiler.Endpoint::transportAddress)
                .distinct().collect(Collectors.joining(", ", " {", "}"));

        List<NetworkAclEntry> ordered = policy.entries() == null ? List.of() : policy.entries().stream()
                .sorted(Comparator.comparingInt(NetworkAclEntry::getRuleNumber)).toList();
        for (NetworkAclEntry entry : ordered) {
            String chain = entry.isEgress() ? "egress" : "ingress";
            String field = entry.isEgress() ? "daddr" : "saddr";
            String match = protocolMatch(entry);
            if (match == null) {
                continue;
            }
            String verdict = "allow".equalsIgnoreCase(entry.getRuleAction()) ? "accept" : "drop";
            String cidr = entry.getCidrBlock();
            if (cidr != null && SecurityGroupPolicy.validCidr(cidr)) {
                for (SecurityGroupNftCompiler.Endpoint peer : managed) {
                    if (inCidr(cidr, peer.logicalAddress())) {
                        rules.append("add rule inet cloudlab_nacl ").append(chain).append(" ip ").append(field)
                                .append(' ').append(peer.transportAddress()).append(match).append(' ').append(verdict).append('\n');
                    }
                }
                rules.append("add rule inet cloudlab_nacl ").append(chain).append(" ip ").append(field).append(' ').append(cidr);
                if (!notPeers.isEmpty()) {
                    rules.append(" ip ").append(field).append(" !=").append(notPeers);
                }
                rules.append(match).append(' ').append(verdict).append('\n');
            } else if (entry.getIpv6CidrBlock() != null && SecurityGroupPolicy.validCidr(entry.getIpv6CidrBlock())) {
                rules.append("add rule inet cloudlab_nacl ").append(chain).append(" ip6 ").append(field).append(' ')
                        .append(entry.getIpv6CidrBlock()).append(match).append(' ').append(verdict).append('\n');
            }
        }
        // The "*" rule closes every NACL; an entry list missing it still ends in a deny.
        rules.append("add rule inet cloudlab_nacl ingress drop\n")
                .append("add rule inet cloudlab_nacl egress drop\n");
        return rules.toString();
    }

    /** The protocol and port part of a rule, with a leading space, or null for one nft can't express. */
    private static String protocolMatch(NetworkAclEntry entry) {
        String protocol = entry.getProtocol() == null ? "-1" : entry.getProtocol().toLowerCase(Locale.ROOT);
        String normalized = switch (protocol) {
            case "-1", "all" -> "";
            case "6", "tcp" -> "tcp";
            case "17", "udp" -> "udp";
            case "1", "icmp" -> "icmp";
            case "58", "icmpv6" -> "icmpv6";
            default -> protocol;
        };
        if (normalized.isEmpty()) {
            return "";
        }
        if ("tcp".equals(normalized) || "udp".equals(normalized)) {
            Integer from = entry.getPortRangeFrom(), to = entry.getPortRangeTo();
            if (from == null || to == null) {
                return " meta l4proto " + normalized;
            }
            if (from < 0 || to > 65535 || to < from) {
                return null;
            }
            // NACL port ranges always name the destination port, in both directions.
            return " " + normalized + " dport " + (from.equals(to) ? from : from + "-" + to);
        }
        if ("icmp".equals(normalized) || "icmpv6".equals(normalized)) {
            StringBuilder match = new StringBuilder(" meta l4proto ").append(normalized);
            if (entry.getIcmpType() != null && entry.getIcmpType() >= 0) {
                match.append(' ').append(normalized).append(" type ").append(entry.getIcmpType());
            }
            if (entry.getIcmpCode() != null && entry.getIcmpCode() >= 0) {
                match.append(' ').append(normalized).append(" code ").append(entry.getIcmpCode());
            }
            return match.toString();
        }
        try {
            int number = Integer.parseInt(normalized);
            return number >= 0 && number <= 255 ? " meta l4proto " + number : null;
        } catch (NumberFormatException e) {
            return null;
        }
    }

    private static boolean inCidr(String cidr, String address) {
        try {
            return Ipv4Cidrs.contains(cidr, address + "/32");
        } catch (RuntimeException e) {
            return false;
        }
    }
}
