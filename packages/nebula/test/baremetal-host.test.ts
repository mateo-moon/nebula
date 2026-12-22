import assert from "node:assert/strict";
import test from "node:test";
import { App, Chart } from "cdk8s";
import { BaremetalHost, type BaremetalHostConfig } from "../src";

const chart = () => new Chart(new App(), "baremetal");
const host: BaremetalHostConfig = {
  name: "edge",
  address: "192.0.2.10",
  files: { "example.conf": "example=true\n" },
};

test("a host renders only its named ConfigMap and exposes the same public files", () => {
  const target = chart();
  const files = {
    ...host.files,
    "mesh-1.conf": "PrivateKey = __PRIVATE_KEY__\nHeaderProtectionKey = __HEADER_KEY__\n",
    "app.service": "LoadCredential=private_key:/etc/app/host.key\n",
  };
  const edge = new BaremetalHost(target, "example", { ...host, files });
  assert.equal(edge.name, host.name);
  assert.equal(edge.address, host.address);
  assert.deepEqual(edge.files, files);
  files["mesh-1.conf"] = "changed";
  assert.notEqual(edge.files["mesh-1.conf"], "changed");
  assert(Object.isFrozen(edge.files));
  assert.deepEqual(target.toJson(), [{
    apiVersion: "v1",
    kind: "ConfigMap",
    metadata: {
      name: host.name,
      annotations: { "nebula.io/address": host.address },
      labels: { "nebula.io/component": "baremetal-host" },
    },
    data: edge.files,
  }]);
});

test("literal IP addresses and DNS labels are required", () => {
  const ipv6 = new BaremetalHost(chart(), "peer", {
    ...host, name: "a".repeat(63), address: "2001:db8::1",
  });
  assert.equal(ipv6.address, "2001:db8::1");
  for (const name of ["", "-edge", "edge-", "A", "not.valid", "a".repeat(64)]) {
    assert.throws(() => new BaremetalHost(chart(), "edge", { ...host, name }), /DNS label/);
  }
  for (const address of ["", "example.com", "192.0.2.1:22", "1.2.3.400"]) {
    assert.throws(() => new BaremetalHost(chart(), "edge", { ...host, address }), /IPv4 or IPv6/);
  }
});

test("unsafe file names, binary content and references are rejected before resolution", () => {
  const create = (file: string, value: string) =>
    new BaremetalHost(chart(), "host", { ...host, files: { [file]: value } });
  for (const name of ["", ".", "..", "..data", "__proto__", "a/b", "/etc/passwd", "a b", "a".repeat(254)]) {
    assert.throws(() => create(name, "ok"), /safe ConfigMap/);
  }
  assert.throws(() => create("file", "abc\0"), /text file contents/);
  assert.throws(() => create("host.key", "sensitive"), /private keys/);
  for (const content of [
    "ref+env://SHOULD_NEVER_RESOLVE",
    "value=ref+sops://secrets.yaml#field",
    "PrivateKey = sample",
    "HeaderProtectionKey=sample",
    "PresharedKey = sample",
    '{"private_key":"sample"}',
    ["-----BEGIN", "OPENSSH", "PRIVATE KEY-----"].join(" "),
    ["-----BEGIN", "PRIVATE KEY-----"].join(" "),
  ]) {
    assert.throws(() => create("app.conf", content), {
      message: "BaremetalHost files cannot contain secret references or private keys",
    });
  }
});
