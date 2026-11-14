package dev.cloudlab.engine.services.ec2;

import com.fasterxml.jackson.databind.JsonNode;
import dev.cloudlab.engine.services.networkfirewall.FirewallInspection;
import org.jboss.logging.Logger;

import java.net.Inet4Address;
import java.net.InetAddress;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.stream.Collectors;

/**
 * Builds the Network Firewall table for one endpoint's namespace. On AWS a firewall only sees
 * traffic its subnet's route table sends to a firewall endpoint, so packets are dispatched by
 * longest-prefix match over that route table: a route to a firewall endpoint runs the firewall's
 * policy, any other route skips it. Addresses are absolute, so one policy chain serves both
 * directions, and a managed peer is matched by its logical ENI address but filtered on its
 * Docker address, as in the NACL and security-group tables.
 *
 * <p>Enforced: stateless rules and default actions, stateful 5-tuple rules in default or strict
 * order, stateful default actions, and domain lists (resolved to addresses, HTTP and HTTPS
 * only). Suricata rule strings are not enforced.
 */
public final class NetworkFirewallNftCompiler {

    private static final Logger LOG = Logger.getLogger(NetworkFirewallNftCompiler.class);
    private static final String T = "inet cloudlab_nfw";
    private static final Map<String, Resolved> DOMAINS = new ConcurrentHashMap<>();
    private static final long DOMAIN_TTL_MS = 300_000;

    private NetworkFirewallNftCompiler() {}

    /** One route of the endpoint's subnet; {@code endpointId} is set only for a firewall endpoint. */
    public record Route(String cidr, String endpointId) {}

    public record Policy(List<Route> routes, Map<String, FirewallInspection> firewalls, List<String> homeNet) {}

    private record Resolved(List<String> addresses, long at) {}

    private record Stateful(String action, String match) {}

    /** A policy of null, or one with no firewall route, leaves the table open. */
    public static String compile(SecurityGroupNftCompiler.Endpoint target, Policy policy,
                                 Collection<SecurityGroupNftCompiler.Endpoint> peers,
                                 List<String> vpcResolvers, String bridgeCidr) {
        StringBuilder rules = new StringBuilder("add table ").append(T).append('\n')
                .append("add chain ").append(T).append(" ingress { type filter hook input priority -15; policy accept; }\n")
                .append("add chain ").append(T).append(" egress { type filter hook output priority -15; policy accept; }\n")
                .append("flush table ").append(T).append('\n');
        if (policy == null || policy.routes().stream().noneMatch(r -> r.endpointId() != null)) {
            return rules.toString();
        }
        List<SecurityGroupNftCompiler.Endpoint> managed = peers == null ? List.of() : peers.stream()
                .filter(peer -> target.accountId().equals(peer.accountId()) && target.region().equals(peer.region())
                        && target.vpcId().equals(peer.vpcId()))
                .filter(peer -> peer.transportAddress() != null && peer.logicalAddress() != null
                        && !peer.transportAddress().contains(":"))
                .toList();
        List<Route> routes = policy.routes().stream()
                .filter(r -> r.cidr() != null && SecurityGroupPolicy.validCidr(r.cidr()) && !r.cidr().contains(":"))
                .sorted(Comparator.comparingInt((Route r) -> prefix(r.cidr())).reversed()).toList();

        Map<String, String> chains = new LinkedHashMap<>();
        for (Route route : routes) {
            if (route.endpointId() != null && policy.firewalls().containsKey(route.endpointId())) {
                chains.computeIfAbsent(route.endpointId(), id -> "fw" + chains.size());
            }
        }
        for (Map.Entry<String, String> chain : chains.entrySet()) {
            compileFirewall(rules, chain.getValue(), policy.firewalls().get(chain.getKey()), policy.homeNet(), managed);
        }

        for (boolean egress : new boolean[]{false, true}) {
            String chain = egress ? "egress" : "ingress";
            String field = egress ? "daddr" : "saddr";
            rules.append("add rule ").append(T).append(' ').append(chain).append(egress ? " oifname" : " iifname")
                    .append(" lo accept\n");
            for (SecurityGroupNftCompiler.Endpoint peer : managed) {
                if (peer.eniId().equals(target.eniId())) {
                    continue;
                }
                Route winner = routes.stream().filter(r -> inCidr(r.cidr(), peer.logicalAddress())).findFirst().orElse(null);
                String fw = winner == null ? null : chains.get(winner.endpointId());
                rules.append("add rule ").append(T).append(' ').append(chain).append(" ip ").append(field).append(' ')
                        .append(peer.transportAddress()).append(fw == null ? " accept" : " jump " + fw).append('\n');
            }
            // Docker's bridge is CloudLab's own plumbing (the API, DNS, load balancers, the host),
            // never traffic a VPC route would send through a firewall.
            for (String infra : infrastructure(vpcResolvers, bridgeCidr)) {
                rules.append("add rule ").append(T).append(' ').append(chain).append(" ip ").append(field)
                        .append(' ').append(infra).append(" accept\n");
            }
            for (Route route : routes) {
                String fw = chains.get(route.endpointId());
                rules.append("add rule ").append(T).append(' ').append(chain).append(" ip ").append(field).append(' ')
                        .append(route.cidr()).append(fw == null ? " accept" : " jump " + fw).append('\n');
            }
        }
        return rules.toString();
    }

    private static List<String> infrastructure(List<String> vpcResolvers, String bridgeCidr) {
        List<String> infra = new ArrayList<>();
        vpcResolvers.stream().filter(r -> !r.contains(":")).forEach(infra::add);
        infra.add("169.254.169.254");
        if (bridgeCidr != null) {
            infra.add(bridgeCidr);
        }
        return infra;
    }

    private static void compileFirewall(StringBuilder rules, String chain, FirewallInspection firewall,
                                        List<String> homeNet, List<SecurityGroupNftCompiler.Endpoint> managed) {
        String stateful = chain + "_sf";
        rules.append("add chain ").append(T).append(' ').append(chain).append('\n')
                .append("add chain ").append(T).append(' ').append(stateful).append('\n');
        JsonNode policy = firewall.policy();

        // Stateless engine: every packet, both directions, in priority order.
        List<FirewallInspection.RuleGroupRef> statelessGroups = firewall.statelessGroups().stream()
                .sorted(Comparator.comparingInt(FirewallInspection.RuleGroupRef::priority)).toList();
        for (FirewallInspection.RuleGroupRef ref : statelessGroups) {
            JsonNode group = ref.ruleGroup();
            Map<String, List<String>> vars = ipSets(group, homeNet);
            List<JsonNode> statelessRules = new ArrayList<>();
            group.path("RulesSource").path("StatelessRulesAndCustomActions").path("StatelessRules").forEach(statelessRules::add);
            statelessRules.sort(Comparator.comparingInt(r -> r.path("Priority").asInt(0)));
            for (JsonNode rule : statelessRules) {
                String match = statelessMatch(rule.path("RuleDefinition").path("MatchAttributes"), vars, managed);
                String verdict = statelessVerdict(rule.path("RuleDefinition").path("Actions"), stateful);
                if (match != null && verdict != null) {
                    rules.append("add rule ").append(T).append(' ').append(chain).append(match).append(' ').append(verdict).append('\n');
                }
            }
        }
        String fallback = statelessVerdict(policy.path("StatelessDefaultActions"), stateful);
        rules.append("add rule ").append(T).append(' ').append(chain).append(' ')
                .append(fallback == null ? "goto " + stateful : fallback).append('\n');

        // Stateful engine: decides each new flow once; the rest of the flow follows the decision.
        rules.append("add rule ").append(T).append(' ').append(stateful).append(" ct state established,related accept\n");
        boolean strict = "STRICT_ORDER".equals(policy.path("StatefulEngineOptions").path("RuleOrder").asText());
        List<FirewallInspection.RuleGroupRef> statefulGroups = firewall.statefulGroups().stream()
                .sorted(Comparator.comparingInt(FirewallInspection.RuleGroupRef::priority)).toList();
        List<Stateful> ordered = new ArrayList<>();
        for (FirewallInspection.RuleGroupRef ref : statefulGroups) {
            ordered.addAll(statefulRules(ref.ruleGroup(), homeNet, managed));
        }
        if (!strict) {
            // Default action order: every pass rule, then drops and rejects; alerts never decide.
            List<Stateful> passes = ordered.stream().filter(r -> r.action().equals("accept")).toList();
            List<Stateful> blocks = ordered.stream().filter(r -> !r.action().equals("accept")).toList();
            ordered = new ArrayList<>(passes);
            ordered.addAll(blocks);
        }
        for (Stateful rule : ordered) {
            rules.append("add rule ").append(T).append(' ').append(stateful).append(rule.match()).append(' ')
                    .append(rule.action()).append('\n');
        }
        boolean dropDefault = false;
        for (JsonNode action : policy.path("StatefulDefaultActions")) {
            dropDefault |= action.asText().startsWith("aws:drop");
        }
        rules.append("add rule ").append(T).append(' ').append(stateful).append(strict && dropDefault ? " drop" : " accept")
                .append('\n');
    }

    private static String statelessVerdict(JsonNode actions, String stateful) {
        for (JsonNode action : actions) {
            switch (action.asText()) {
                case "aws:pass": return "accept";
                case "aws:drop": return "drop";
                case "aws:forward_to_sfe": return "goto " + stateful;
                default: break; // custom actions only publish metrics
            }
        }
        return null;
    }

    private static String statelessMatch(JsonNode match, Map<String, List<String>> vars,
                                         List<SecurityGroupNftCompiler.Endpoint> managed) {
        StringBuilder out = new StringBuilder();
        Set<Integer> protocols = new LinkedHashSet<>();
        match.path("Protocols").forEach(p -> protocols.add(p.asInt()));
        boolean ports = match.path("SourcePorts").size() > 0 || match.path("DestinationPorts").size() > 0;
        if (ports) {
            protocols.removeIf(p -> p != 6 && p != 17);
            if (protocols.isEmpty()) {
                protocols.addAll(List.of(6, 17));
            }
        }
        if (!protocols.isEmpty()) {
            out.append(" meta l4proto ").append(set(protocols.stream().map(String::valueOf).toList()));
        }
        for (String side : new String[]{"Sources", "Destinations"}) {
            List<String> cidrs = new ArrayList<>();
            match.path(side).forEach(a -> cidrs.addAll(expand(a.path("AddressDefinition").asText(""), vars)));
            if (cidrs.isEmpty()) {
                continue; // no sources (or destinations) listed means any
            }
            String addresses = addressSet(cidrs, managed);
            if (addresses == null) {
                return null;
            }
            if (!addresses.isEmpty()) {
                out.append(" ip ").append(side.equals("Sources") ? "saddr " : "daddr ").append(addresses);
            }
        }
        for (String side : new String[]{"SourcePorts", "DestinationPorts"}) {
            List<String> ranges = new ArrayList<>();
            match.path(side).forEach(r -> {
                int from = r.path("FromPort").asInt(), to = r.path("ToPort").asInt(from);
                ranges.add(from == to ? String.valueOf(from) : from + "-" + to);
            });
            if (!ranges.isEmpty()) {
                out.append(" th ").append(side.equals("SourcePorts") ? "sport " : "dport ").append(set(ranges));
            }
        }
        return out.toString();
    }

    private static List<Stateful> statefulRules(JsonNode group, List<String> homeNet,
                                                List<SecurityGroupNftCompiler.Endpoint> managed) {
        Map<String, List<String>> vars = ipSets(group, homeNet);
        Map<String, List<String>> portVars = portSets(group);
        JsonNode source = group.path("RulesSource");
        List<Stateful> out = new ArrayList<>();
        for (JsonNode rule : source.path("StatefulRules")) {
            String action = switch (rule.path("Action").asText("").toUpperCase(Locale.ROOT)) {
                case "PASS" -> "accept";
                case "DROP" -> "drop";
                case "REJECT" -> "reject";
                default -> null; // ALERT only logs
            };
            if (action == null) {
                continue;
            }
            JsonNode h = rule.path("Header");
            String forward = header(h.path("Protocol").asText("IP"), h.path("Source").asText("ANY"),
                    h.path("SourcePort").asText("ANY"), h.path("Destination").asText("ANY"),
                    h.path("DestinationPort").asText("ANY"), vars, portVars, managed);
            if (forward != null) {
                out.add(new Stateful(action, forward));
            }
            if ("ANY".equalsIgnoreCase(h.path("Direction").asText("FORWARD"))) {
                String reverse = header(h.path("Protocol").asText("IP"), h.path("Destination").asText("ANY"),
                        h.path("DestinationPort").asText("ANY"), h.path("Source").asText("ANY"),
                        h.path("SourcePort").asText("ANY"), vars, portVars, managed);
                if (reverse != null) {
                    out.add(new Stateful(action, reverse));
                }
            }
        }
        JsonNode list = source.path("RulesSourceList");
        if (!list.isMissingNode()) {
            List<String> addresses = new ArrayList<>();
            list.path("Targets").forEach(t -> addresses.addAll(resolve(t.asText())));
            String web = " meta l4proto 6 tcp dport { 80, 443 }";
            boolean allow = "ALLOWLIST".equals(list.path("GeneratedRulesType").asText());
            if (!addresses.isEmpty()) {
                out.add(new Stateful(allow ? "accept" : "drop", web + " ip daddr " + set(dedupe(addresses))));
            }
            if (allow) {
                out.add(new Stateful("drop", web));
            }
        }
        if (source.hasNonNull("RulesString")) {
            LOG.debugv("Suricata rule strings are stored but not enforced");
        }
        return out;
    }

    private static String header(String protocol, String src, String srcPort, String dst, String dstPort,
                                 Map<String, List<String>> vars, Map<String, List<String>> portVars,
                                 List<SecurityGroupNftCompiler.Endpoint> managed) {
        StringBuilder out = new StringBuilder();
        String l4 = switch (protocol.toUpperCase(Locale.ROOT)) {
            case "TCP", "HTTP", "HTTP2", "TLS", "SSH", "FTP", "SMTP", "IMAP", "SMB", "MSN", "KRB5" -> "6";
            case "UDP", "DNS", "NTP", "DHCP", "TFTP", "IKEV2" -> "17";
            case "ICMP" -> "1";
            default -> null; // IP: any protocol
        };
        List<String> srcPorts = ports(srcPort, portVars), dstPorts = ports(dstPort, portVars);
        if (srcPorts == null || dstPorts == null) {
            return null;
        }
        boolean ported = !srcPorts.isEmpty() || !dstPorts.isEmpty();
        if (l4 != null) {
            out.append(" meta l4proto ").append(l4);
        } else if (ported) {
            out.append(" meta l4proto { 6, 17 }");
        }
        String s = addressSet(expand(src, vars), managed), d = addressSet(expand(dst, vars), managed);
        if (s == null || d == null) {
            return null;
        }
        if (!s.isEmpty()) {
            out.append(" ip saddr ").append(s);
        }
        if (!d.isEmpty()) {
            out.append(" ip daddr ").append(d);
        }
        if (!srcPorts.isEmpty()) {
            out.append(" th sport ").append(set(srcPorts));
        }
        if (!dstPorts.isEmpty()) {
            out.append(" th dport ").append(set(dstPorts));
        }
        return out.toString();
    }

    /** "ANY", "80", "1024:65535", "[80,443]" or "$VAR"; null for a negation nft can't express here. */
    private static List<String> ports(String spec, Map<String, List<String>> portVars) {
        String value = spec.trim();
        if (value.isEmpty() || value.equalsIgnoreCase("ANY")) {
            return List.of();
        }
        if (value.contains("!")) {
            return null;
        }
        List<String> out = new ArrayList<>();
        for (String part : value.replace("[", "").replace("]", "").split(",")) {
            String p = part.trim();
            if (p.startsWith("$")) {
                out.addAll(portVars.getOrDefault(p.substring(1), List.of()));
            } else if (!p.isEmpty()) {
                String[] range = p.split(":", -1);
                String from = range[0].isEmpty() ? "0" : range[0];
                String to = range.length > 1 ? (range[1].isEmpty() ? "65535" : range[1]) : from;
                out.add(from.equals(to) ? from : from + "-" + to);
            }
        }
        return out;
    }

    /** "ANY", a CIDR, "$VAR" or a "[a,b]" list, expanded to CIDRs; empty means any. */
    private static List<String> expand(String spec, Map<String, List<String>> vars) {
        String value = spec.trim();
        if (value.isEmpty() || value.equalsIgnoreCase("ANY")) {
            return List.of("0.0.0.0/0");
        }
        List<String> out = new ArrayList<>();
        for (String part : value.replace("[", "").replace("]", "").split(",")) {
            String p = part.trim();
            if (p.startsWith("!")) {
                return List.of("!"); // negations are skipped
            }
            if (p.startsWith("$")) {
                out.addAll(vars.getOrDefault(p.substring(1), List.of()));
            } else if (!p.isEmpty()) {
                out.add(p.contains("/") ? p : p + "/32");
            }
        }
        return out;
    }

    /**
     * An nft address set for these CIDRs plus the Docker address of every managed peer whose
     * logical address they cover. Empty means match anything; null means an unusable spec.
     */
    private static String addressSet(List<String> cidrs, List<SecurityGroupNftCompiler.Endpoint> managed) {
        if (cidrs.contains("!") || cidrs.isEmpty()) {
            return null;
        }
        List<String> valid = cidrs.stream().filter(c -> !c.contains(":") && SecurityGroupPolicy.validCidr(c)).toList();
        if (valid.isEmpty()) {
            return null;
        }
        if (valid.stream().anyMatch(c -> prefix(c) == 0)) {
            return "";
        }
        List<String> all = new ArrayList<>(valid);
        for (SecurityGroupNftCompiler.Endpoint peer : managed) {
            if (valid.stream().anyMatch(c -> inCidr(c, peer.logicalAddress()))) {
                all.add(peer.transportAddress() + "/32");
            }
        }
        return set(dedupe(all));
    }

    /** Drops entries another entry already covers, since an nft set rejects overlapping intervals. */
    private static List<String> dedupe(List<String> cidrs) {
        List<String> normalized = cidrs.stream().map(c -> c.contains("/") ? c : c + "/32").distinct().toList();
        List<String> out = new ArrayList<>();
        for (String c : normalized) {
            boolean covered = normalized.stream().anyMatch(o -> !o.equals(c) && contains(o, c)
                    && (prefix(o) < prefix(c) || normalized.indexOf(o) < normalized.indexOf(c)));
            if (!covered) {
                out.add(c);
            }
        }
        return out;
    }

    private static Map<String, List<String>> ipSets(JsonNode group, List<String> homeNet) {
        Map<String, List<String>> vars = new LinkedHashMap<>();
        vars.put("HOME_NET", homeNet);
        vars.put("EXTERNAL_NET", List.of("0.0.0.0/0"));
        group.path("RuleVariables").path("IPSets").fields().forEachRemaining(e -> {
            List<String> defs = new ArrayList<>();
            e.getValue().path("Definition").forEach(d -> defs.add(d.asText().contains("/") ? d.asText() : d.asText() + "/32"));
            vars.put(e.getKey(), defs);
        });
        return vars;
    }

    private static Map<String, List<String>> portSets(JsonNode group) {
        Map<String, List<String>> vars = new LinkedHashMap<>();
        group.path("RuleVariables").path("PortSets").fields().forEachRemaining(e -> {
            List<String> defs = new ArrayList<>();
            e.getValue().path("Definition").forEach(d -> defs.add(d.asText().replace(':', '-')));
            vars.put(e.getKey(), defs);
        });
        return vars;
    }

    /** A domain-list target's IPv4 addresses, cached; a leading dot also covers the apex. */
    private static List<String> resolve(String target) {
        String host = target.startsWith(".") ? target.substring(1) : target;
        Resolved cached = DOMAINS.get(host);
        if (cached != null && System.currentTimeMillis() - cached.at() < DOMAIN_TTL_MS) {
            return cached.addresses();
        }
        List<String> addresses;
        try {
            addresses = java.util.Arrays.stream(InetAddress.getAllByName(host))
                    .filter(a -> a instanceof Inet4Address).map(a -> a.getHostAddress() + "/32").distinct().toList();
        } catch (Exception e) {
            addresses = List.of();
        }
        DOMAINS.put(host, new Resolved(addresses, System.currentTimeMillis()));
        return addresses;
    }

    private static String set(List<String> items) {
        return items.size() == 1 ? items.getFirst() : items.stream().collect(Collectors.joining(", ", "{ ", " }"));
    }

    private static int prefix(String cidr) {
        int slash = cidr.indexOf('/');
        return slash < 0 ? 32 : Integer.parseInt(cidr.substring(slash + 1));
    }

    private static boolean contains(String outer, String inner) {
        try {
            return Ipv4Cidrs.contains(outer, inner);
        } catch (RuntimeException e) {
            return false;
        }
    }

    private static boolean inCidr(String cidr, String address) {
        return contains(cidr, address + "/32");
    }
}
