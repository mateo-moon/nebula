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
import { ClusterIssuer } from "#imports/cert-manager.io";
import { HelmModule } from "../../../core";
import { gatewaySolvers, type GatewayTlsConfig } from "./gateway";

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
  /** Select the named Gateway HTTP listeners for both ACME issuers and enable Gateway API support. */
  acmeGateway?: GatewayTlsConfig;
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

    const { acmeGateway, acmeIngressClassName } = this.config;
    if (acmeGateway && (acmeIngressClassName !== undefined || this.config.createClusterIssuers === false)) {
      throw new Error("acmeGateway requires managed ClusterIssuers and excludes acmeIngressClassName");
    }
    const controller = this.config.values?.config as { enableGatewayAPI?: boolean } | undefined;
    if (acmeGateway && controller?.enableGatewayAPI === false) {
      throw new Error("acmeGateway requires Gateway API support");
    }
    const solvers = acmeGateway ? gatewaySolvers(acmeGateway) : [
      { http01: { ingress: { ingressClassName: acmeIngressClassName ?? "nginx" } } },
    ];

    // Create namespace
    this.namespace = this.createNamespace(namespaceName);

    // Use external DNS servers for ACME HTTP-01 challenge self-checks by default.
    // GKE's internal DNS (via metadata server) can return SERVFAIL for newly created domains.
    const useExternalDns = this.config.useExternalDnsForAcme !== false;
    const acmeSolverNameservers = this.config.acmeHttp01SolverNameservers ?? [
      "8.8.8.8:53",
      "8.8.4.4:53",
    ];

    const defaultValues: Record<string, unknown> = {
      installCRDs: true,
      ...(acmeGateway && { config: { enableGatewayAPI: true } }),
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
      // v1.20.2 is exactly clusterctl v1.12/v1.13's bundled default
      // (CertManagerDefaultVersion), so the pivot's clusterctl never
      // delete/reinstalls cert-manager (CRD churn) during init/move. Also lifts
      // off v1.19.3, which predates the GHSA-8rvj-mm4h-c258 fix.
      version: this.config.version ?? "v1.20.2",
      defaultValues,
      values: this.config.values,
    });

    // Create ClusterIssuers
    if (this.config.createClusterIssuers !== false) {
      // Self-signed issuer
      this.selfsignedIssuer = new ClusterIssuer(this, "selfsigned-issuer", {
        metadata: { name: "selfsigned" },
        spec: { selfSigned: {} },
      });

      // Let's Encrypt staging
      this.letsencryptStageIssuer = new ClusterIssuer(
        this,
        "letsencrypt-stage",
        {
          metadata: { name: "letsencrypt-stage" },
          spec: {
            acme: {
              email: this.config.acmeEmail,
              server: "https://acme-staging-v02.api.letsencrypt.org/directory",
              privateKeySecretRef: { name: "letsencrypt-stage-private-key" },
              solvers,
            },
          },
        },
      );

      // Let's Encrypt production
      this.letsencryptProdIssuer = new ClusterIssuer(this, "letsencrypt-prod", {
        metadata: { name: "letsencrypt-prod" },
        spec: {
          acme: {
            email: this.config.acmeEmail,
            server: "https://acme-v02.api.letsencrypt.org/directory",
            privateKeySecretRef: { name: "letsencrypt-prod-private-key" },
            solvers,
          },
        },
      });
    }
  }
}
