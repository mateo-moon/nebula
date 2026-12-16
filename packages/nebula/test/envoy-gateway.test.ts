import assert from "node:assert/strict";
import { test } from "node:test";
import { App, Chart } from "cdk8s";
import { EnvoyGateway } from "../src/modules/k8s/envoy/gateway";
import { EnvoyGatewayNlb } from "../src/modules/k8s/envoy/nlb";

test("an incorrect offline chart is rejected before invoking Helm", () => {
  const chart = new Chart(new App(), "validation");
  assert.throws(() => new EnvoyGateway(chart, "edge", {
    className: "edge", chartArchive: new URL("./envoy-gateway.test.ts", import.meta.url).pathname,
  }), /does not match/);
});

test("the official chart bootstraps certificates before serving private routes", {
  skip: !process.env.ENVOY_GATEWAY_CHART,
}, () => {
  const chart = new Chart(new App(), "gateway");
  const nodeSelector = { "kubernetes.io/os": "linux" };
  const gateway = new EnvoyGateway(chart, "edge", {
    className: "edge", chartArchive: process.env.ENVOY_GATEWAY_CHART, nodeSelector,
  });
  const resources = chart.toJson();
  assert.equal(gateway.gatewayClass.name, "edge");
  const proxy = resources.find(r => r.kind === "EnvoyProxy")!;
  assert.equal(proxy.spec.provider.kubernetes.envoyService.type, "ClusterIP");
  assert.deepEqual(proxy.spec.provider.kubernetes.envoyDeployment.pod.nodeSelector, nodeSelector);
  assert.ok(resources.some(r => r.metadata.name === "httproutes.gateway.networking.k8s.io"));
  const job = resources.find(r => r.kind === "Job")!;
  assert.equal(job.metadata.annotations["argocd.argoproj.io/hook"], "Sync");
  assert.equal(job.metadata.annotations["argocd.argoproj.io/sync-wave"], "-1");
  assert.deepEqual(job.spec.template.spec.nodeSelector, nodeSelector);
  assert.ok(!resources.some(r => r.metadata.annotations?.["helm.sh/hook"]));
});

test("the controller can use a separately managed namespace with explicit resource requests", {
  skip: !process.env.ENVOY_GATEWAY_CHART,
}, () => {
  const chart = new Chart(new App(), "gateway");
  new EnvoyGateway(chart, "edge", {
    className: "edge", namespace: "retained", createNamespace: false, chartArchive: process.env.ENVOY_GATEWAY_CHART,
    controllerResources: { requests: { cpu: "60m" } },
  });
  const resources = chart.toJson();
  assert.ok(!resources.some(r => r.kind === "Namespace"));
  const deployment = resources.find(r => r.kind === "Deployment" && r.metadata.name === "envoy-gateway")!;
  assert.equal(deployment.metadata.namespace, "retained");
  const controller = deployment.spec.template.spec.containers.find((c: any) => c.name === "envoy-gateway");
  assert.deepEqual(controller.resources.requests, { cpu: "60m", memory: "256Mi" });
});

test("a separately managed NLB retains its service identity and selects the named Gateway", () => {
  const gateway = { namespace: "edge", name: "public" };
  const dnsNames = ["api.example.test", "alias.example.test"];
  for (const crossZone of [true, false]) {
    const chart = new Chart(new App(), "public");
    new EnvoyGatewayNlb(chart, "nlb", { gateway, createNamespace: true,
      serviceName: "retained-service", scheme: "internet-facing", hostnames: dnsNames, crossZone });
    const [ns, service] = chart.toJson();
    assert.equal(ns.metadata.name, "edge");
    assert.equal(service.metadata.name, "retained-service");
    assert.equal(service.metadata.namespace, "edge");
    assert.equal(service.metadata.annotations["external-dns.alpha.kubernetes.io/hostname"], dnsNames.join(","));
    assert.equal(service.metadata.annotations["service.beta.kubernetes.io/aws-load-balancer-attributes"],
      crossZone ? "load_balancing.cross_zone.enabled=true" : undefined);
    assert.equal(service.spec.selector["gateway.envoyproxy.io/owning-gateway-name"], gateway.name);
    assert.equal(service.spec.externalTrafficPolicy, "Local");
    assert.deepEqual(service.spec.ports.map((p: any) => [p.port, p.targetPort]), [[80, 10080], [443, 10443]]);
  }
});
