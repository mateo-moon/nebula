import type { Construct } from "constructs";
import { Certificate, type ClusterIssuerSpecAcmeSolvers } from "#imports/cert-manager.io";

export interface GatewayTlsHost {
  /** HTTPS listener section name. */
  name: string;
  hostname: string;
  /** Local to the Gateway. Defaults to the hostname followed by "-tls". */
  secretName?: string;
}

export interface GatewayTlsConfig {
  gateway: { name: string; namespace: string };
  clusterIssuer: string;
  /** Group HTTPS hosts by the port 80 listener used for HTTP-01. */
  listeners: readonly {
    name: string;
    routeNamespace: string;
    hosts: readonly GatewayTlsHost[];
    /** Optional HTTPRoute in routeNamespace that redirects ordinary requests to HTTPS. */
    redirectName?: string;
  }[];
}

export function gatewaySecretName(host: GatewayTlsHost): string {
  return host.secretName ?? host.hostname + "-tls";
}

export function validateGatewayTls(config: GatewayTlsConfig): void {
  if (!config.gateway.name || !config.gateway.namespace || !config.clusterIssuer || !config.listeners.length) {
    throw new Error("Gateway TLS requires a named Gateway, namespace, ClusterIssuer and listeners");
  }
  const names = new Set<string>(), hosts = new Set<string>(), secrets = new Set<string>();
  function unique(set: Set<string>, name: string, label: string) {
    if (!name || set.has(name)) throw new Error("Missing or duplicate Gateway " + label);
    set.add(name);
  }
  for (const listener of config.listeners) {
    unique(names, listener.name, "listener name");
    if (!listener.routeNamespace || !listener.hosts.length) throw new Error("HTTP-01 requires a route namespace and hosts");
    for (const host of listener.hosts) {
      unique(names, host.name, "listener name");
      unique(hosts, host.hostname, "hostname");
      if (host.hostname.includes("*")) throw new Error("HTTP-01 requires exact DNS names");
      unique(secrets, gatewaySecretName(host), "TLS Secret");
    }
  }
}

/** Temporary solver routes live with the Certificate. HTTPS routes stay in the application namespace. */
export function gatewayHttpRoutes(routeNamespace: string, gatewayNamespace: string) {
  if (routeNamespace === gatewayNamespace) return { namespaces: { from: "Same" } };
  return { namespaces: { from: "Selector", selector: { matchExpressions: [{
    key: "kubernetes.io/metadata.name", operator: "In", values: [routeNamespace, gatewayNamespace],
  }] } } };
}

export function gatewaySolvers(config: GatewayTlsConfig): ClusterIssuerSpecAcmeSolvers[] {
  validateGatewayTls(config);
  return config.listeners.map(listener => ({
    selector: { dnsNames: listener.hosts.map(host => host.hostname) },
    http01: { gatewayHttpRoute: { parentRefs: [{
      group: "gateway.networking.k8s.io", kind: "Gateway", ...config.gateway, sectionName: listener.name,
    }] } },
  }));
}

/** Optional one-time issuance while existing HTTPS listeners still use their original Secrets.
 * Withdraw these Certificates and verify Secret retention before enabling the Gateway shim. */
export function preissueGatewayCertificates(scope: Construct, config: GatewayTlsConfig, annotations?: Record<string, string>) {
  validateGatewayTls(config);
  return config.listeners.flatMap(listener => listener.hosts.map(host => {
    const name = gatewaySecretName(host);
    return new Certificate(scope, "certificate-" + name, {
      metadata: { namespace: config.gateway.namespace, name, annotations },
      spec: {
        secretName: name, dnsNames: [host.hostname],
        issuerRef: { group: "cert-manager.io", kind: "ClusterIssuer", name: config.clusterIssuer },
      },
    });
  }));
}
