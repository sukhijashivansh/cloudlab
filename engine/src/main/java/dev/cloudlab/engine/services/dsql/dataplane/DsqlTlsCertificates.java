package dev.cloudlab.engine.services.dsql.dataplane;

import dev.cloudlab.engine.config.EmulatorConfig;
import dev.cloudlab.engine.config.CloudLabCertificateAuthority;
import dev.cloudlab.engine.core.common.AwsRegions;
import dev.cloudlab.engine.core.common.Pem;
import dev.cloudlab.engine.services.acm.CertificateGenerator;
import dev.cloudlab.engine.services.acm.model.KeyAlgorithm;
import jakarta.enterprise.context.ApplicationScoped;
import jakarta.inject.Inject;

import javax.net.ssl.SSLContext;
import java.util.ArrayList;
import java.util.List;
import java.util.TreeSet;

/**
 * The certificate every DSQL endpoint presents: one leaf, signed by CloudLab's root CA, naming
 * {@code *.dsql.<region>.<endpoint-suffix>} for every Region CloudLab knows, so a client verifying
 * the endpoint's name (sslmode=verify-full, as DSQL's own connectors do) only has to trust
 * CloudLab's CA, the one every launched container already trusts.
 */
@ApplicationScoped
public class DsqlTlsCertificates {

    private final CloudLabCertificateAuthority certificateAuthority;
    private final String endpointSuffix;
    private volatile SSLContext context;

    @Inject
    public DsqlTlsCertificates(CloudLabCertificateAuthority certificateAuthority, EmulatorConfig config) {
        this(certificateAuthority, config.services().dsql().endpointSuffix());
    }

    DsqlTlsCertificates(CloudLabCertificateAuthority certificateAuthority, String endpointSuffix) {
        this.certificateAuthority = certificateAuthority;
        this.endpointSuffix = endpointSuffix;
    }

    public SSLContext sslContext() {
        SSLContext current = context;
        if (current == null) {
            synchronized (this) {
                if (context == null) {
                    context = build();
                }
                current = context;
            }
        }
        return current;
    }

    private SSLContext build() {
        try {
            List<String> sans = new ArrayList<>();
            for (String region : new TreeSet<>(AwsRegions.KNOWN_IDS)) {
                sans.add("*.dsql." + region + "." + endpointSuffix);
            }
            CertificateGenerator.GeneratedCertificate generated = certificateAuthority.issueServerCertificate(
                    "dsql." + endpointSuffix, sans, KeyAlgorithm.RSA_2048, null);
            return certificateAuthority.serverSslContext(Pem.parseCertificate(generated.certificatePem()),
                    Pem.parsePrivateKey(generated.privateKeyPem()));
        } catch (Exception e) {
            throw new IllegalStateException("Failed to issue the DSQL endpoint certificate", e);
        }
    }
}
