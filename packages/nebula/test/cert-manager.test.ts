import assert from "node:assert/strict";
import { test } from "node:test";
import { Testing } from "cdk8s";
import { CertManager } from "../src/modules/k8s/cert-manager";
import { withStubHelm } from "./helm-stub";

const email = "admin@example.test";

test("both ACME issuers use the supplied solver list and Helm config", () => {
  withStubHelm(valuesOf => {
    const chart = Testing.chart();
    const parentRefs = [{
      group: "gateway.networking.k8s.io", kind: "Gateway", namespace: "edge", name: "public", sectionName: "http",
    }];
    const selector = { dnsNames: ["api.example.test", "alias.example.test"] };
    const fallback = { http01: { ingress: { ingressClassName: "other" } } };
    new CertManager(chart, "cm", {
      acmeEmail: email,
      values: { config: { enableGatewayAPI: true } },
      acmeSolvers: [{ selector, http01: { gatewayHttpRoute: { parentRefs } } }, fallback],
    });
    assert.equal(valuesOf("cert-manager").config.enableGatewayAPI, true);
    const issuers = Testing.synth(chart).filter(o => o.kind === "ClusterIssuer" && o.spec.acme);
    assert.equal(issuers.length, 2);
    for (const issuer of issuers) assert.deepEqual(issuer.spec.acme.solvers, [
      { selector, http01: { gatewayHTTPRoute: { parentRefs } } }, fallback,
    ]);
  });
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
