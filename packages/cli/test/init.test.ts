import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test, { type TestContext } from "node:test";
import { parseAllDocuments } from "yaml";
import { init } from "../src/commands/init";

function temporary(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nebula-init-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

const cli = path.resolve(__dirname, "..");
function runInit(outputDir: string, ...args: string[]) {
  execFileSync(process.execPath, [
    "--import", "tsx", "src/cli.ts", "init", "-o", outputDir, ...args,
  ], { cwd: cli, stdio: ["ignore", "pipe", "pipe"] });
}

function synth(outputDir: string, project: string) {
  // Use the CLI's checkout of the library, including changes under test.
  // Never fetch the current GitHub branch or contact a host in this test.
  fs.symlinkSync(path.join(cli, "node_modules"), path.join(outputDir, "node_modules"), "dir");
  const pkg = JSON.parse(fs.readFileSync(path.join(outputDir, "package.json"), "utf8"));
  const [node, ...args] = pkg.scripts.synth.split(" ");
  assert.equal(node, "node");
  execFileSync(process.execPath, args, { cwd: outputDir, stdio: "pipe" });
  const result = fs.readFileSync(path.join(outputDir, "dist", project + ".k8s.yaml"), "utf8");
  return parseAllDocuments(result).map(doc => doc.toJSON());
}

test("baremetal minimal accepts repeated hosts and renders only the requested public ConfigMaps", t => {
  const out = temporary(t);
  runInit(out, "--provider", "baremetal", "--minimal", "-p", "edge",
    "--host", "west=192.0.2.10", "--host", "east=2001:db8::8");
  assert.deepEqual(fs.readdirSync(out).sort(), [
    ".gitignore", "config.ts", "index.ts", "package.json", "pnpm-workspace.yaml", "tsconfig.json",
  ]);
  assert.deepEqual(synth(out, "edge").map(obj => [
    obj.kind, obj.metadata.name, obj.metadata.annotations["nebula.io/address"], obj.data,
  ]), [
    ["ConfigMap", "west", "192.0.2.10", { "example.conf": "example=true\n" }],
    ["ConfigMap", "east", "2001:db8::8", { "example.conf": "example=true\n" }],
  ]);
});

test("baremetal scaffold puts the example host in a module without provisioning an OS", async t => {
  const outputDir = temporary(t);
  await init({ outputDir, provider: "baremetal", project: "fleet" });
  assert(fs.existsSync(path.join(outputDir, "infra", "hosts.ts")));
  const docs = synth(outputDir, "fleet");
  assert.equal(docs.length, 1);
  assert.equal(docs[0].kind, "ConfigMap");
  assert.equal(docs[0].metadata.name, "edge");
  assert.equal(docs[0].metadata.annotations["nebula.io/address"], "192.0.2.10");
});

test("minimal init is noninteractive, has no cloud default, and renders from index.ts", t => {
  const outputDir = path.join(temporary(t), "example");
  runInit(outputDir, "--minimal");
  const config = fs.readFileSync(path.join(outputDir, "config.ts"), "utf8");
  assert.doesNotMatch(config, /provider|gcp|aws|hosts/);
  assert.deepEqual(synth(outputDir, "example"), [{
    apiVersion: "v1", kind: "ConfigMap", metadata: { name: "example" }, data: { project: "example" },
  }]);
});

test("invalid starter options and inventory fail before writing anything", async t => {
  const outputDir = temporary(t);
  const opts = { outputDir, minimal: true, provider: "baremetal" };
  for (const host of [["bad input"], ["bad/name=192.0.2.3"], ["bad=localhost"],
      ["edge=fe80::1%em0"], ["one=192.0.2.1", "one=192.0.2.2"],
      ["one=2001:db8::1", "two=2001:0db8::1"]]) {
    await assert.rejects(init({ ...opts, host }), /Expected --host|Duplicate host/);
  }
  await assert.rejects(init({ ...opts, project: "../other" }), /DNS label/);
  await assert.rejects(init({ ...opts, addons: "cnpg" }), /--addons/);
  await assert.rejects(init({ outputDir, provider: "unknown" }), /Unknown provider/);
  await assert.rejects(init({ outputDir, host: ["edge=192.0.2.3"] }), /--host requires/);
  assert.deepEqual(fs.readdirSync(outputDir), []);
});

test("a conflicting file leaves the directory intact", async t => {
  const outputDir = temporary(t);
  const target = path.join(outputDir, "package.json");
  fs.writeFileSync(target, "{}");
  await assert.rejects(init({ outputDir, minimal: true }), /package.json already exists/);
  assert.deepEqual(fs.readdirSync(outputDir), ["package.json"]);
  assert.equal(fs.readFileSync(target, "utf8"), "{}");
});

test("full AWS and default GCP initialization still generate their normal projects", async t => {
  const dir = temporary(t);
  const aws = path.join(dir, "aws");
  await init({ outputDir: aws, provider: "aws" });
  assert(fs.existsSync(path.join(aws, "clusters/mgmt/crossplane/index.ts")));
  const gcp = path.join(dir, "gcp");
  await init({ outputDir: gcp, project: "dev", region: "europe-west3", domain: "example.test",
    acmeEmail: "admin@example.test", gkeName: "mgmt", gkeZone: "europe-west3-a",
    gitRepo: "git@example.test:org/infra.git", addons: "none" });
  assert(fs.existsSync(path.join(gcp, "bootstrap.ts")));
  assert(fs.existsSync(path.join(gcp, "infra/gke/index.ts")));
});
