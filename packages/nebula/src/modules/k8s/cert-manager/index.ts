/**
 * CertManager - Automated TLS certificate management for Kubernetes.
 *
 * @example
 * ```typescript
 * import { CertManager } from 'nebula/modules/k8s/cert-manager';
 *
 * new CertManager(chart, 'cert-manager', {
 *   acmeEmail: 'admin@example.com',
 * });
 * ```
 */
import { Construct } from "constructs";
import { Helm } from "cdk8s";
import * as kplus from "cdk8s-plus-33";
import { ClusterIssuer, type ClusterIssuerSpecAcmeSolvers } from "#imports/cert-manager.io";
import { HelmModule } from "../../../core";

export interface CertManagerConfig {
  /** Namespace for cert-manager (defaults to cert-manager) */
  namespace?: string;
  /** Helm chart version (defaults to v1.20.2) */
  version?: string;
  /** Helm repository URL */
  repository?: string;
  /** Email address for ACME (Let's Encrypt) registration */
  acmeEmail: string;
  /** Additional Helm values */
  values?: Record<string, unknown>;
  /** Create ClusterIssuers (defaults to true) */
  createClusterIssuers?: boolean;
  /**
   * Use external recursive DNS servers for HTTP-01 ACME challenge self-checks
   * (sets `--acme-http01-solver-nameservers`). Useful for split-horizon clusters
   * (e.g. GKE, whose metadata DNS can SERVFAIL on freshly created domains).
   *
   * Leave this FALSE when the in-cluster resolver reaches the zone's
   * authoritative servers (e.g. AWS external-dns → Route53): public recursive
   * resolvers lag when a zone is freshly created/recreated and will SERVFAIL the
   * self-check for hours, whereas the in-cluster path resolves authoritatively.
   * @default true
   */
  useExternalDnsForAcme?: boolean;
  /**
   * Recursive nameservers used for the HTTP-01 self-check when
   * {@link useExternalDnsForAcme} is true. Override to avoid hardcoding a single
   * public provider.
   * @default ["8.8.8.8:53", "8.8.4.4:53"]
   */
  acmeHttp01SolverNameservers?: string[];
  /**
   * IngressClassName used by the Let's Encrypt HTTP-01 solvers.
   * @default "nginx"
   */
  acmeIngressClassName?: string;
  /** Native solvers for both ACME issuers. Overrides the default acmeIngressClassName solver. */
  acmeSolvers?: ClusterIssuerSpecAcmeSolvers[];
}

export class CertManager extends HelmModule<CertManagerConfig> {
  public readonly helm: Helm;
  public readonly namespace: kplus.Namespace;
  public readonly selfsignedIssuer?: ClusterIssuer;
  public readonly letsencryptStageIssuer?: ClusterIssuer;
  public readonly letsencryptProdIssuer?: ClusterIssuer;

  constructor(scope: Construct, id: string, config: CertManagerConfig) {
    super(scope, id, config);

    const namespaceName = this.config.namespace ?? "cert-manager";

    this.namespace = this.createNamespace(namespaceName);

    const useExternalDns = this.config.useExternalDnsForAcme !== false;
    const acmeSolverNameservers = this.config.acmeHttp01SolverNameservers ?? [
      "8.8.8.8:53",
      "8.8.4.4:53",
    ];

    const defaultValues: Record<string, unknown> = {
      installCRDs: true,
      prometheus: { enabled: true },
      webhook: {},
      cainjector: {},
      startupapicheck: {},
      ...(useExternalDns && {
        extraArgs: [
          `--acme-http01-solver-nameservers=${acmeSolverNameservers.join(",")}`,
        ],
      }),
    };

    this.helm = this.createHelmRelease({
      namespace: namespaceName,
      chart: "cert-manager",
      releaseName: "cert-manager",
      repo: this.config.repository ?? "https://charts.jetstack.io",
      // Keep the chart aligned with clusterctl during management cluster pivots.
      version: this.config.version ?? "v1.20.2",
      defaultValues,
      values: this.config.values,
    });

    if (this.config.createClusterIssuers !== false) {
      const solvers = this.config.acmeSolvers ?? [
        { http01: { ingress: { ingressClassName: this.config.acmeIngressClassName ?? "nginx" } } },
      ];

      this.selfsignedIssuer = new ClusterIssuer(this, "selfsigned-issuer", {
        metadata: { name: "selfsigned" },
        spec: { selfSigned: {} },
      });

      const acmeIssuer = (name: string, server: string) => new ClusterIssuer(this, name, {
        metadata: { name },
        spec: {
          acme: {
            email: this.config.acmeEmail,
            server,
            privateKeySecretRef: { name: `${name}-private-key` },
            solvers,
          },
        },
      });
      this.letsencryptStageIssuer = acmeIssuer("letsencrypt-stage", "https://acme-staging-v02.api.letsencrypt.org/directory");
      this.letsencryptProdIssuer = acmeIssuer("letsencrypt-prod", "https://acme-v02.api.letsencrypt.org/directory");
    }
  }
}
