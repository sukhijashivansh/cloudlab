package dev.cloudlab.engine.config;

import org.jboss.logging.Logger;

import java.io.IOException;
import java.io.InputStream;
import java.util.Properties;

/**
 * The version this CloudLab build reports on {@code /health}, {@code /_cloudlab/health} and in its
 * certificate metadata.
 *
 * <p>{@code CLOUDLAB_VERSION} wins when set, so an image can still override it. Otherwise the
 * version stamped into {@code cloudlab/version.properties} by the Maven build is used, which is what
 * a standalone native binary reports. {@code "dev"} remains only for a build that carries no
 * stamped version, such as an IDE run without resource processing.
 *
 * <p>Plain static code on purpose: {@link TlsConfigSource} runs while the configuration is still
 * being assembled, before CDI or {@code ConfigProvider} can be used.
 */
public final class CloudLabVersion {

    private static final Logger LOG = Logger.getLogger(CloudLabVersion.class);

    static final String RESOURCE = "cloudlab/version.properties";
    static final String FALLBACK = "dev";

    private static final String BUILD_VERSION = loadBuildVersion();

    private CloudLabVersion() {
    }

    public static String current() {
        return resolve(System.getenv("CLOUDLAB_VERSION"), BUILD_VERSION);
    }

    static String resolve(String override, String buildVersion) {
        if (override != null && !override.isBlank()) {
            return override;
        }
        if (buildVersion != null && !buildVersion.isBlank()) {
            return buildVersion;
        }
        return FALLBACK;
    }

    private static String loadBuildVersion() {
        try (InputStream in = CloudLabVersion.class.getClassLoader().getResourceAsStream(RESOURCE)) {
            if (in == null) {
                return null;
            }
            Properties properties = new Properties();
            properties.load(in);
            String version = properties.getProperty("version");
            // An unfiltered copy (resources not processed by Maven) still holds the placeholder.
            if (version == null || version.startsWith("${")) {
                return null;
            }
            return version.trim();
        } catch (IOException e) {
            LOG.debugv("Could not read {0}: {1}", RESOURCE, e.getMessage());
            return null;
        }
    }
}
