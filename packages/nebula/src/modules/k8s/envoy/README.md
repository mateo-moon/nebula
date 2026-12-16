# Envoy

## Kubernetes Gateway API

`new EnvoyGateway(chart, "edge", { className: "edge" })` renders Envoy Gateway v1.10.0, its CRDs, and a GatewayClass using a ClusterIP data plane. Bind your Gateway to `gateway.gatewayClass.name` on the returned construct. Callers own their routes, certificates, network policies and external traffic publication. The default chart uses the official OCI manifest digest. For offline rendering, pass the official Helm archive as `chartArchive`. The module verifies its SHA-256 before rendering. Use server-side apply for the CRDs.

### Gateway certificates

Pass the same listener inventory to the independently reconciled Gateway and cert-manager charts.
Each HTTP section selects its ACME solver. One section can serve several HTTPS hostnames.
Every HTTPS listener gets a distinct local Secret and a Certificate owned by the annotated Gateway.

```typescript
import { CertManager, EnvoyGateway, EnvoyHttpGateway, type GatewayTlsConfig } from "nebula-cdk8s";

const tls: GatewayTlsConfig = {
  gateway: { namespace: "edge", name: "public" },
  clusterIssuer: "letsencrypt-prod",
  listeners: [{
    name: "http", routeNamespace: "apps", redirectName: "redirect",
    hosts: [{ name: "api", hostname: "api.example.test" }],
  }],
};

const edge = new EnvoyGateway(gatewayChart, "controller", { className: "edge", namespace: "edge" });
new EnvoyHttpGateway(gatewayChart, "public", { ...tls, gatewayClassName: edge.gatewayClass.name });
new CertManager(issuerChart, "cert-manager", { acmeEmail: "admin@example.test", acmeGateway: tls });
```

Install Gateway API CRDs before starting cert-manager. The `acmeGateway` option enables Gateway
support and configures both ACME ClusterIssuers. Omitting it preserves the Ingress solver.
HTTP allows the application namespace and the local HTTP-01 solver. HTTPS allows only the
application namespace. Backend routes and access policies remain caller-owned.

If another release owns the controller namespace, use `createNamespace: false` on
`EnvoyGateway`. An optional `EnvoyGatewayNlb` owns the Service for an AWS instance-target
load balancer. Supply its existing name and scheme explicitly. Set `createIngress: false`
on OAuth2 Proxy, the Kubernetes OIDC proxy or individual monitoring sinks when routes are
managed separately. This preserves the Services, authentication data and receivers.

For an existing HTTPS endpoint, keep the old listeners active while preparing local Secrets.
The optional `preissueGatewayCertificates` helper emits native Certificates for a separate
one-time release. Admit solver routes with `gatewayHttpRoutes` on the existing HTTP listener.
Wait for issuance and verify that deleting the temporary Certificates will retain their
Secrets. Withdraw those Certificates before enabling the [Gateway annotation](https://cert-manager.io/docs/usage/gateway/).
Verify the resulting controller ownership and readiness before retiring the old references.

## TCP mutual TLS

`EnvoyTcpProxy` builds a sidecar container and inline bootstrap for a paired
TCP channel. Add its `container` to the application Pod, provide certificate
files at the configured paths, and expose only inbound TLS ports in a Service
and NetworkPolicy. Each route requires TLS 1.3 and an exact SPIFFE URI SAN.
The issuing CA must authorize each identity only to its intended workload.

Inbound routes terminate mutual TLS and connect to a loopback application
listener. Outbound routes accept plaintext only on loopback and authenticate
the remote server. TCP preserves HTTP, WebSocket and other application
protocols without adding application authentication code. There is no admin
listener. Both images and confidential guest launch policies must be pinned.

For a CoCo workload, put the proxy **inside the same confidential Pod VM** as
the application. Include its exact inline bootstrap in the measured policy.
Provision its private key through a Trustee-backed CoCo sealed-secret volume
mounted under `/sealed`; mount pointers rather than plaintext credentials.
The module deliberately leaves certificate issuance, attestation policy,
rotation and resource storage to the deployment. Plain Kubernetes Secrets
are suitable only when the host is trusted.

Use `measuredProxy(proxy)` when the pinned policy parser needs shorter source
lines. It keeps the same container, bootstrap and Envoy flags, fragments the
serialized configuration into argv literals of at most 650 characters and 700
JSON-literal characters, then joins them with a literal `printf` before `exec`.
`measuredFragments(text)` exposes the same fragmentation for other measured
arguments. Adopting these helpers from identical deployment code preserves
the command/args bytes and does not add a container or change TLS identities.

Application ports must bind to loopback, or be blocked from remote traffic by
the deployment. A NetworkPolicy is useful defense in depth, but its labels
do not establish a cryptographic identity. Plaintext exists at each endpoint;
an ordinary endpoint's host remains trusted. Install a separate confidential
endpoint when that host must be excluded from the trust boundary.

```ts
const proxy = new EnvoyTcpProxy({
  image: approvedEnvoyDigest,
  tls: { certificateChain: "/sealed/tls/cert.pem", privateKey: "/sealed/tls/key.pem", trustedCa: "/sealed/tls/ca.pem" },
  routes: [{ name: "api", direction: "outbound", listenPort: 18080,
    upstream: { host: "server.namespace.svc", port: 18443 },
    peerIdentity: "spiffe://example.test/pair-1/server" }],
});
```
