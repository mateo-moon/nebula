import { ApiObject } from "cdk8s";
import type { Construct } from "constructs";
import { BaseConstruct } from "../../../core";

export function envoyProxySelector(gateway: { name: string; namespace: string }) {
  return {
    "app.kubernetes.io/component": "proxy",
    "app.kubernetes.io/managed-by": "envoy-gateway",
    "gateway.envoyproxy.io/owning-gateway-name": gateway.name,
    "gateway.envoyproxy.io/owning-gateway-namespace": gateway.namespace,
  };
}

export interface EnvoyGatewayNlbConfig {
  gateway: { name: string; namespace: string };
  /** Preserve the original Service name when adopting a load balancer. */
  serviceName: string;
  scheme: "internal" | "internet-facing";
  hostnames: readonly string[];
  crossZone?: boolean;
  createNamespace?: boolean;
}

/** Publish an Envoy Gateway through a separately owned AWS instance-target NLB Service. */
export class EnvoyGatewayNlb extends BaseConstruct<EnvoyGatewayNlbConfig> {
  public readonly service: ApiObject;

  constructor(scope: Construct, id: string, config: EnvoyGatewayNlbConfig) {
    super(scope, id, config);
    const { gateway, serviceName, scheme, hostnames, crossZone, createNamespace } = this.config;
    const { namespace } = gateway;
    if (createNamespace) new ApiObject(this, "namespace", { apiVersion: "v1", kind: "Namespace", metadata: { name: namespace } });
    this.service = new ApiObject(this, "service", {
      apiVersion: "v1", kind: "Service", metadata: {
        namespace, name: serviceName, annotations: {
          "external-dns.alpha.kubernetes.io/hostname": hostnames.join(","),
          "service.beta.kubernetes.io/aws-load-balancer-type": "external",
          "service.beta.kubernetes.io/aws-load-balancer-nlb-target-type": "instance",
          "service.beta.kubernetes.io/aws-load-balancer-scheme": scheme,
          ...(crossZone && { "service.beta.kubernetes.io/aws-load-balancer-attributes": "load_balancing.cross_zone.enabled=true" }),
        },
      },
      spec: {
        type: "LoadBalancer", externalTrafficPolicy: "Local", selector: envoyProxySelector(gateway),
        ports: [
          { name: "http", appProtocol: "http", protocol: "TCP", port: 80, targetPort: 10080 },
          { name: "https", appProtocol: "https", protocol: "TCP", port: 443, targetPort: 10443 },
        ],
      },
    });
  }
}
