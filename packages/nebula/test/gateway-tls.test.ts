import assert from "node:assert/strict";
import { test } from "node:test";
import { Testing } from "cdk8s";
import { CertManager } from "../src/modules/k8s/cert-manager";
import { preissueGatewayCertificates, type GatewayTlsConfig } from "../src/modules/k8s/cert-manager/gateway";
import { EnvoyHttpGateway } from "../src/modules/k8s/envoy/http-gateway";
import { EnvoyGatewayNlb } from "../src/modules/k8s/envoy/nlb";
import { withStubHelm } from "./helm-stub";

const tls: GatewayTlsConfig = {
  gateway: { namespace: "edge", name: "public" }, clusterIssuer: "letsencrypt-prod",
  listeners: [
    { name: "http", routeNamespace: "apps", redirectName: "redirect", hosts: [
      { name: "api", hostname: "api.example.test" }, { name: "alias", hostname: "alias.example.test" },
    ] },
  ],
};
const parent = { group: "gateway.networking.k8s.io", kind: "Gateway", ...tls.gateway, sectionName: "http" };
const dnsNames = ["api.example.test", "alias.example.test"];
const email = "admin@example.test";

test("one inventory drives the Gateway, redirects and both ACME issuers", () => {
  withStubHelm(valuesOf => {
    const chart = Testing.chart();
    new CertManager(chart, "issuer", { acmeEmail: email, acmeGateway: tls, values: { config: { logging: { verbosity: 2 } } } });
    new EnvoyHttpGateway(chart, "edge", { ...tls, gatewayClassName: "edge", proxyName: "custom" });
    const objects = Testing.synth(chart);
    const gateway = objects.find(o => o.kind === "Gateway")!;
    assert.equal(gateway.metadata.annotations["cert-manager.io/cluster-issuer"], tls.clusterIssuer);
    assert.deepEqual(gateway.spec.infrastructure.parametersRef, { group: "gateway.envoyproxy.io", kind: "EnvoyProxy", name: "custom" });
    const [http, api, alias] = gateway.spec.listeners;
    assert.equal(http.hostname, undefined);
    assert.deepEqual(http.allowedRoutes.namespaces.selector.matchExpressions, [
      { key: "kubernetes.io/metadata.name", operator: "In", values: ["apps", "edge"] },
    ]);
    for (const host of [api, alias]) {
      assert.deepEqual(host.tls, { mode: "Terminate", certificateRefs: [{ group: "", kind: "Secret", name: host.hostname + "-tls" }] });
      assert.deepEqual(host.allowedRoutes.namespaces.selector.matchLabels, { "kubernetes.io/metadata.name": "apps" });
    }
    assert.ok(!objects.some(o => o.kind === "Certificate" || o.kind === "ReferenceGrant" || o.kind === "Ingress"));
    const redirect = objects.find(o => o.kind === "HTTPRoute")!;
    assert.deepEqual(redirect.spec.parentRefs, [parent]);
    assert.deepEqual(redirect.spec.hostnames, dnsNames);
    assert.equal(redirect.spec.rules[0].filters[0].requestRedirect.statusCode, 308);
    assert.deepEqual(valuesOf("cert-manager").config, { logging: { verbosity: 2 }, enableGatewayAPI: true });
    const issuers = objects.filter(o => o.kind === "ClusterIssuer" && o.spec.acme);
    assert.equal(issuers.length, 2);
    for (const issuer of issuers) assert.deepEqual(issuer.spec.acme.solvers, [
      { selector: { dnsNames }, http01: { gatewayHTTPRoute: { parentRefs: [parent] } } },
    ]);
  });
});

test("per-site HTTP listeners isolate challenges, preserve local routes and allow custom Secret names", () => {
  withStubHelm(() => {
    const chart = Testing.chart();
    const config = { ...tls, listeners: tls.listeners[0].hosts.map(host => ({
      name: "http-" + host.name, routeNamespace: "edge", hosts: [{ ...host, secretName: host.name + "-cert" }],
    })) };
    new EnvoyHttpGateway(chart, "edge", { ...config, gatewayClassName: "edge" });
    new CertManager(chart, "issuer", { acmeEmail: email, acmeGateway: config });
    const objects = Testing.synth(chart);
    assert.ok(!objects.some(o => o.kind === "HTTPRoute"));
    const gateway = objects.find(o => o.kind === "Gateway")!;
    assert.equal(gateway.spec.infrastructure, undefined);
    const solvers = objects.find(o => o.kind === "ClusterIssuer" && o.spec.acme)!.spec.acme.solvers;
    assert.equal(solvers.length, 2);
    for (const [i, host] of tls.listeners[0].hosts.entries()) {
      const http = gateway.spec.listeners[i * 2], https = gateway.spec.listeners[i * 2 + 1];
      assert.equal(http.hostname, host.hostname);
      assert.deepEqual(http.allowedRoutes, { namespaces: { from: "Same" } });
      assert.deepEqual(https.allowedRoutes, http.allowedRoutes);
      assert.equal(https.tls.certificateRefs[0].name, host.name + "-cert");
      assert.deepEqual(solvers[i].selector.dnsNames, [host.hostname]);
      assert.equal(solvers[i].http01.gatewayHTTPRoute.parentRefs[0].sectionName, http.name);
    }
  });
});

test("same-namespace redirects use a local parent reference", () => {
  const chart = Testing.chart();
  new EnvoyHttpGateway(chart, "edge", {
    ...tls, gatewayClassName: "edge", listeners: [{ ...tls.listeners[0], routeNamespace: tls.gateway.namespace }],
  });
  const redirect = Testing.synth(chart).find(o => o.kind === "HTTPRoute")!;
  assert.deepEqual(redirect.spec.parentRefs, [{
    group: parent.group, kind: "Gateway", name: parent.name, sectionName: parent.sectionName,
  }]);
});

test("the optional one-time requests use exactly the future local Certificate and Secret names", () => {
  const chart = Testing.chart();
  preissueGatewayCertificates(chart, tls);
  const resources = Testing.synth(chart);
  assert.equal(resources.length, 2);
  for (const [i, cert] of resources.entries()) {
    assert.equal(cert.kind, "Certificate");
    assert.equal(cert.metadata.namespace, "edge");
    assert.equal(cert.metadata.name, dnsNames[i] + "-tls");
    assert.equal(cert.spec.secretName, cert.metadata.name);
    assert.deepEqual(cert.spec.dnsNames, [dnsNames[i]]);
    assert.equal(cert.spec.issuerRef.name, tls.clusterIssuer);
  }
});

test("ambiguous listener and certificate ownership is rejected before synthesis", () => {
  const listener = tls.listeners[0], [a, b] = listener.hosts;
  for (const hosts of [[], [a, { ...b, name: "http" }], [a, { ...b, hostname: a.hostname }],
    [a, { ...b, secretName: a.hostname + "-tls" }], [{ ...a, hostname: "*.example.test" }]]) {
    assert.throws(() => new EnvoyHttpGateway(Testing.chart(), "edge", {
      ...tls, gatewayClassName: "edge", listeners: [{ ...listener, hosts }],
    }), /duplicate|requires/);
  }
  for (const extra of [{ acmeIngressClassName: "custom" }, { createClusterIssuers: false }, { values: { config: { enableGatewayAPI: false } } }]) {
    assert.throws(() => new CertManager(Testing.chart(), "cm", { acmeEmail: email, acmeGateway: tls, ...extra }), /acmeGateway/);
  }
});

test("existing ingress solvers stay unchanged by default", () => {
  withStubHelm(valuesOf => {
    for (const acmeIngressClassName of [undefined, "custom"]) {
      const chart = Testing.chart();
      new CertManager(chart, "cm", { acmeEmail: email, acmeIngressClassName });
      assert.equal(valuesOf("cert-manager").config, undefined);
      const issuers = Testing.synth(chart).filter(o => o.kind === "ClusterIssuer" && o.spec.acme);
      assert.equal(issuers.length, 2);
      for (const issuer of issuers) assert.deepEqual(issuer.spec.acme.solvers, [
        { http01: { ingress: { ingressClassName: acmeIngressClassName ?? "nginx" } } },
      ]);
    }
  });
});

test("a separately managed NLB retains its service identity and selects the named Gateway", () => {
  for (const crossZone of [true, false]) {
    const chart = Testing.chart();
    new EnvoyGatewayNlb(chart, "nlb", { gateway: tls.gateway, createNamespace: true,
      serviceName: "retained-service", scheme: "internet-facing", hostnames: dnsNames, crossZone });
    const [ns, service] = Testing.synth(chart);
    assert.equal(ns.metadata.name, "edge");
    assert.equal(service.metadata.name, "retained-service");
    assert.equal(service.metadata.namespace, "edge");
    assert.equal(service.metadata.annotations["external-dns.alpha.kubernetes.io/hostname"], dnsNames.join(","));
    assert.equal(service.metadata.annotations["service.beta.kubernetes.io/aws-load-balancer-attributes"],
      crossZone ? "load_balancing.cross_zone.enabled=true" : undefined);
    assert.equal(service.spec.selector["gateway.envoyproxy.io/owning-gateway-name"], tls.gateway.name);
    assert.equal(service.spec.externalTrafficPolicy, "Local");
    assert.deepEqual(service.spec.ports.map((p: any) => [p.port, p.targetPort]), [[80, 10080], [443, 10443]]);
  }
});
