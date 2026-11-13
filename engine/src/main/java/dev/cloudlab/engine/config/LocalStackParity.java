package dev.cloudlab.engine.config;

import org.jboss.logging.Logger;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Translates LocalStack Community environment variables into the CloudLab configuration they mean,
 * so a LocalStack setup works unchanged in the image and in a binary on the host alike.
 *
 * <p>An explicitly set CloudLab variable always wins: a mapping is produced only when the matching
 * {@code CLOUDLAB_*} or {@code QUARKUS_*} environment variable is absent. The DNS suffixes are the
 * one exception: LocalStack's and CloudLab's hostname suffixes are appended to the configured ones,
 * wherever those are set ({@link #withDnsSuffixes}). The whole translation is off when
 * {@code LOCALSTACK_PARITY=false}.
 */
public final class LocalStackParity {

    private static final Logger LOG = Logger.getLogger(LocalStackParity.class);

    static final List<String> PARITY_SUFFIXES = List.of("localhost.localstack.cloud", "cloudlab.localhost");

    private static final Pattern BRACKETED_IPV6 = Pattern.compile("^\\[([^\\]]+)\\](?::(\\d+))?$");

    /** One translated setting: the CloudLab variable it stands for, its property, and its value. */
    record Mapping(String variable, String property, String value) {
    }

    /** A host and a port, either of which may be absent (LocalStack then uses its default). */
    record HostAndPort(String host, String port) {
    }

    private LocalStackParity() {
    }

    public static boolean enabled(Map<String, String> env) {
        return !"false".equals(env.get("LOCALSTACK_PARITY"));
    }

    /** The translation for this process's environment, as configuration property names. */
    public static Map<String, String> forCurrentEnvironment() {
        return translate(System.getenv());
    }

    /**
     * @return property name to value, for every LocalStack variable present whose CloudLab
     *         counterpart is not set; empty when parity is disabled
     */
    public static Map<String, String> translate(Map<String, String> env) {
        Map<String, String> out = new LinkedHashMap<>();
        for (Mapping mapping : mappings(env)) {
            out.put(mapping.property(), mapping.value());
        }
        return out;
    }

    /**
     * The same translation as {@code CLOUDLAB_*}/{@code QUARKUS_*} variables, for child processes such
     * as init hooks: the entrypoint script used to export them, so hooks inherited them. Includes
     * {@code CLOUDLAB_DNS_EXTRA_SUFFIXES} with the LocalStack suffixes appended, as the script did.
     */
    public static Map<String, String> environment(Map<String, String> env) {
        Map<String, String> out = new LinkedHashMap<>();
        if (!enabled(env)) {
            return out;
        }
        for (Mapping mapping : mappings(env)) {
            out.put(mapping.variable(), mapping.value());
        }
        String suffixes = env.get("CLOUDLAB_DNS_EXTRA_SUFFIXES");
        out.put("CLOUDLAB_DNS_EXTRA_SUFFIXES", String.join(",", withDnsSuffixes(
                isSet(suffixes) ? Optional.of(List.of(suffixes.split(","))) : Optional.empty(), env).orElseThrow()));
        return out;
    }

    /** The configured extra DNS suffixes, plus LocalStack's and CloudLab's when parity is on. */
    public static Optional<List<String>> withDnsSuffixes(Optional<List<String>> configured) {
        return withDnsSuffixes(configured, System.getenv());
    }

    static Optional<List<String>> withDnsSuffixes(Optional<List<String>> configured, Map<String, String> env) {
        if (!enabled(env)) {
            return configured;
        }
        Set<String> suffixes = new LinkedHashSet<>(configured.orElse(List.of()));
        suffixes.addAll(PARITY_SUFFIXES);
        return Optional.of(List.copyOf(suffixes));
    }

    private static List<Mapping> mappings(Map<String, String> env) {
        List<Mapping> out = new ArrayList<>();
        if (!enabled(env)) {
            return out;
        }

        String persist = firstSet(env, "PERSISTENCE", "PERSIST_STATE");
        if ("1".equals(persist) || "true".equals(persist)) {
            put(out, env, "CLOUDLAB_STORAGE_MODE", "cloudlab.storage.mode", "persistent");
        }

        // LocalStack listens on GATEWAY_LISTEN with no further opt-in, so it also gives the
        // consent CloudLab requires for a non-loopback address. Its first entry may carry a port,
        // which stands in for EDGE_PORT when that is unset.
        // An empty host (":4566") keeps CloudLab's own bind address and takes just the port.
        String gatewayListen = env.get("GATEWAY_LISTEN");
        HostAndPort gateway = isSet(gatewayListen)
                ? parseHostAndPort(gatewayListen.split(",")[0])
                : new HostAndPort(null, null);
        String gatewayHost = gateway.host();

        put(out, env, "CLOUDLAB_PORT", "cloudlab.port", isSet(env.get("EDGE_PORT")) ? env.get("EDGE_PORT") : gateway.port());
        // LOCALSTACK_HOST is <hostname>:<port> (default localhost.localstack.cloud:4566); CloudLab's
        // hostname is the host alone, its port comes from cloudlab.port.
        String localstackHost = firstSet(env, "LOCALSTACK_HOST", "LOCALSTACK_HOSTNAME");
        put(out, env, "CLOUDLAB_HOSTNAME", "cloudlab.hostname",
                isSet(localstackHost) ? parseHostAndPort(localstackHost).host() : null);

        if (isSet(gatewayHost)) {
            put(out, env, "QUARKUS_HTTP_HOST", "quarkus.http.host", gatewayHost);
            put(out, env, "CLOUDLAB_SECURITY_ALLOW_UNSAFE_NETWORK_EXPOSURE",
                    "cloudlab.security.allow-unsafe-network-exposure", "true");
        }

        String lsLog = env.get("LS_LOG");
        if (isSet(lsLog)) {
            put(out, env, "QUARKUS_LOG_LEVEL", "quarkus.log.level", lsLog);
        } else if ("1".equals(env.get("DEBUG"))) {
            put(out, env, "QUARKUS_LOG_LEVEL", "quarkus.log.level", "DEBUG");
        }

        put(out, env, "CLOUDLAB_SERVICES_LAMBDA_DOCKER_NETWORK", "cloudlab.services.lambda.docker-network",
                env.get("LAMBDA_DOCKER_NETWORK"));
        String removeContainers = env.get("LAMBDA_REMOVE_CONTAINERS");
        if ("1".equals(removeContainers) || "true".equals(removeContainers)) {
            put(out, env, "CLOUDLAB_SERVICES_LAMBDA_EPHEMERAL", "cloudlab.services.lambda.ephemeral", "true");
        }
        if (isSet(env.get("LAMBDA_REMOTE_DOCKER"))) {
            LOG.warn("LAMBDA_REMOTE_DOCKER is not fully supported by CloudLab. Use S3Bucket=hot-reload per function"
                    + " instead. See https://github.com/Decodx09/cloudlab");
        }

        put(out, env, "CLOUDLAB_DOCKER_DOCKER_HOST", "cloudlab.docker.docker-host", env.get("DOCKER_HOST"));
        // Shared by every container-backed service; per-service networks still take precedence.
        put(out, env, "CLOUDLAB_SERVICES_DOCKER_NETWORK", "cloudlab.services.docker-network", env.get("DOCKER_NETWORK"));

        if ("1".equals(env.get("USE_SSL"))) {
            put(out, env, "CLOUDLAB_TLS_ENABLED", "cloudlab.tls.enabled", "true");
        }
        // LocalStack takes one combined PEM (certificate and key); CloudLab accepts it in both fields.
        String customCert = env.get("CUSTOM_SSL_CERT_PATH");
        put(out, env, "CLOUDLAB_TLS_CERT_PATH", "cloudlab.tls.cert-path", customCert);
        put(out, env, "CLOUDLAB_TLS_KEY_PATH", "cloudlab.tls.key-path", customCert);

        // LAMBDA_EXECUTOR and SERVICES are intentionally ignored.
        return out;
    }

    /**
     * Parses the forms LocalStack's {@code HostAndPort.parse} accepts: {@code host:port},
     * {@code host}, {@code :port}, {@code [v6]:port} and {@code [v6]}. A missing part is null.
     */
    static HostAndPort parseHostAndPort(String input) {
        String value = input.trim();
        Matcher ipv6 = BRACKETED_IPV6.matcher(value);
        if (ipv6.matches()) {
            return new HostAndPort(ipv6.group(1), ipv6.group(2));
        }
        int colon = value.indexOf(':');
        if (colon < 0) {
            return new HostAndPort(value.isEmpty() ? null : value, null);
        }
        String host = value.substring(0, colon).trim();
        String port = value.substring(colon + 1).trim();
        return new HostAndPort(host.isEmpty() ? null : host, port.isEmpty() ? null : port);
    }

    private static void put(List<Mapping> out, Map<String, String> env, String cloudlabVariable,
                            String property, String value) {
        if (isSet(value) && !isSet(env.get(cloudlabVariable))) {
            out.add(new Mapping(cloudlabVariable, property, value));
        }
    }

    private static String firstSet(Map<String, String> env, String first, String second) {
        String value = env.get(first);
        return isSet(value) ? value : env.get(second);
    }

    private static boolean isSet(String value) {
        return value != null && !value.isEmpty();
    }
}
