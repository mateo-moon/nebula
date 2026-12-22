import assert from "node:assert/strict";
import test from "node:test";
import { App, Chart } from "cdk8s";
import { renderWireGuardPeerConfigs, WireGuardMesh } from "../src";

const peers = [
  {
    name: "office",
    publicKey: "office-public",
    endpoint: "192.0.2.1:51820",
    address: "198.51.100.1/24",
    allowedIPs: ["198.51.100.1/32", "203.0.113.0/24"],
  },
  {
    name: "mobile",
    publicKey: "mobile-public",
    address: "198.51.100.2/24",
    allowedIPs: ["198.51.100.2/32"],
  },
];

test("public topology renders the original templates without keys or node selectors", () => {
  assert.deepEqual(renderWireGuardPeerConfigs({ peers }), {
    "office.conf": `[Interface]
Address = 198.51.100.1/24
ListenPort = 51820
MTU = 1420
PrivateKey = __PRIVATE_KEY__

[Peer]
PublicKey = mobile-public
AllowedIPs = 198.51.100.2/32`,
    "mobile.conf": `[Interface]
Address = 198.51.100.2/24
ListenPort = 51820
MTU = 1420
PrivateKey = __PRIVATE_KEY__

[Peer]
PublicKey = office-public
AllowedIPs = 198.51.100.1/32, 203.0.113.0/24
Endpoint = 192.0.2.1:51820
PersistentKeepalive = 25`,
  });
});

test("the Kubernetes mesh uses the same templates in peer order with explicit settings", () => {
  const topology = {
    peers: [
      ...peers,
      {
        name: "lab",
        publicKey: "lab-public",
        endpoint: "192.0.2.3:51821",
        address: "198.51.100.3/24",
        allowedIPs: ["198.51.100.3/32"],
      },
    ],
    listenPort: 51821,
    mtu: 1350,
    keepalive: 0,
  };
  const files = renderWireGuardPeerConfigs(topology);
  const mobile = files["mobile.conf"];
  assert.match(mobile, /ListenPort = 51821\nMTU = 1350/);
  assert.equal(mobile.match(/PersistentKeepalive = 0/g)?.length, 2);
  assert.match(mobile, /office-public[\s\S]*\n\n\[Peer\]\nPublicKey = lab-public/);
  assert.doesNotMatch(mobile, /mobile-public/);
  const chart = new Chart(new App(), "mesh");
  new WireGuardMesh(chart, "sites", {
    ...topology,
    privateKeys: { office: "private-a", mobile: "private-b", lab: "private-c" },
    peers: topology.peers.map((peer) => ({
      ...peer,
      nodeSelector: { "kubernetes.io/hostname": peer.name },
    })),
  });
  const config = chart.toJson().find((obj) => obj.kind === "ConfigMap");
  assert.equal(config?.metadata.name, "wireguard-config");
  assert.deepEqual(config?.data, files);
});
