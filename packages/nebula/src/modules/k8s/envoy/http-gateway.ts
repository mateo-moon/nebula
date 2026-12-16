import { ApiObject } from "cdk8s";
import type { Construct } from "constructs";
import { BaseConstruct } from "../../../core";
import {
  gatewaySecretName, validateGatewayTls, type GatewayTlsConfig,
} from "../cert-manager/gateway";

/** Temporary solver routes live with the Certificate. HTTPS routes stay in the application namespace. */
function gatewayHttpRoutes(routeNamespace: string, gatewayNamespace: string) {
  if (routeNamespace === gatewayNamespace) return { namespaces: { from: "Same" } };
  return { namespaces: { from: "Selector", selector: { matchExpressions: [{
    key: "kubernetes.io/metadata.name", operator: "In", values: [routeNamespace, gatewayNamespace],
  }] } } };
}

export interface EnvoyHttpGatewayConfig extends GatewayTlsConfig {
  gatewayClassName: string;
  /** Optional EnvoyProxy in the Gateway namespace. */
  proxyName?: string;
}

/** A Gateway and optional HTTP redirects. The caller owns backend routes and traffic policy. */
export class EnvoyHttpGateway extends BaseConstruct<EnvoyHttpGatewayConfig> {
  public readonly gateway: ApiObject;

  constructor(scope: Construct, id: string, config: EnvoyHttpGatewayConfig) {
    super(scope, id, config);
    validateGatewayTls(this.config);
    const { gateway, gatewayClassName, proxyName, clusterIssuer, listeners } = this.config;
    const api = "gateway.networking.k8s.io";
    this.gateway = new ApiObject(this, "gateway", {
      apiVersion: api + "/v1", kind: "Gateway",
      metadata: { ...gateway, annotations: { "cert-manager.io/cluster-issuer": clusterIssuer } },
      spec: {
        gatewayClassName,
        ...(proxyName && { infrastructure: { parametersRef: {
          group: "gateway.envoyproxy.io", kind: "EnvoyProxy", name: proxyName,
        } } }),
        listeners: listeners.flatMap(({ name, hosts, routeNamespace }) => {
          const namespaces = routeNamespace === gateway.namespace ? { from: "Same" } : {
            from: "Selector", selector: { matchLabels: { "kubernetes.io/metadata.name": routeNamespace } },
          };
          return [
            { name, port: 80, protocol: "HTTP", ...(hosts.length === 1 && { hostname: hosts[0].hostname }),
              allowedRoutes: gatewayHttpRoutes(routeNamespace, gateway.namespace) },
            ...hosts.map(host => ({
              name: host.name, hostname: host.hostname, port: 443, protocol: "HTTPS", allowedRoutes: { namespaces },
              tls: { mode: "Terminate", certificateRefs: [{ group: "", kind: "Secret", name: gatewaySecretName(host) }] },
            })),
          ];
        }),
      },
    });
    for (const { name, redirectName, routeNamespace, hosts } of listeners) {
      if (!redirectName) continue;
      new ApiObject(this, "redirect-" + name, {
        apiVersion: api + "/v1", kind: "HTTPRoute", metadata: { namespace: routeNamespace, name: redirectName },
        spec: {
          parentRefs: [{
            group: api, kind: "Gateway", name: gateway.name, sectionName: name,
            ...(routeNamespace !== gateway.namespace && { namespace: gateway.namespace }),
          }],
          hostnames: hosts.map(host => host.hostname),
          rules: [{ matches: [{ path: { type: "PathPrefix", value: "/" } }],
            filters: [{ type: "RequestRedirect", requestRedirect: { scheme: "https", statusCode: 308 } }] }],
        },
      });
    }
  }
}
