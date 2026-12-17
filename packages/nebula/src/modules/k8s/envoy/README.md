# Envoy

## Kubernetes Gateway API

`new EnvoyGateway(chart, "edge", { className: "edge" })` renders Envoy Gateway v1.10.0, its CRDs, and a GatewayClass using a ClusterIP data plane. Bind your Gateway to `gateway.gatewayClass.name` on the returned construct. Callers own their routes, certificates, network policies and external traffic publication. The default chart uses the official OCI manifest digest. For offline rendering, pass the official Helm archive as `chartArchive`. The module verifies its SHA-256 before rendering. Use server-side apply for the CRDs.

### Gateway certificates

Install the Gateway API CRDs before starting cert-manager. Set `values.config.enableGatewayAPI`
to `true` on `CertManager` and pass the native [HTTP-01 solvers](https://cert-manager.io/docs/configuration/acme/http01/)
in `acmeSolvers`. Both ACME issuers use those solvers. Omitting them preserves the Ingress default.

[Annotate the Gateway](https://cert-manager.io/docs/usage/gateway/) with `cert-manager.io/cluster-issuer`.
Use a distinct local Secret reference on each HTTPS listener for separate certificates.
Allow HTTP-01 solver routes from the Gateway namespace on the selected HTTP listener.

Use `EnvoyGateway.values` for controller Helm settings. Configure the data plane Service
through [EnvoyProxy](https://gateway.envoyproxy.io/v1.10/tasks/operations/customize-envoyproxy/).
Set `createIngress: false` on OAuth2 Proxy, the Kubernetes OIDC proxy or individual
monitoring sinks when their routes are managed separately. For a full-site OAuth2
Proxy, set `upstream` to the application Service and use `hostOnlyCookie` for
`__Host-` cookies. Provider-specific options can go in `extraArgs`.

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
