import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test, { type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import { parseAllDocuments } from "yaml";
import { init } from "../src/commands/init";

function temporary(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nebula-init-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

const cli = path.resolve(__dirname, "..");
async function readConfig(outputDir: string) {
  const { config } = await import(pathToFileURL(path.join(outputDir, "config.ts")).href);
  return config;
}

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

test("minimal init is noninteractive, has no cloud default, and renders from index.ts", async t => {
  const outputDir = path.join(temporary(t), "example");
  runInit(outputDir, "--minimal");
  const config = await readConfig(outputDir);
  assert.equal(config.provider, undefined);
  assert.equal(config.hosts, undefined);
  assert.deepEqual(synth(outputDir, "example"), [{
    apiVersion: "v1", kind: "ConfigMap", metadata: { name: "example" }, data: { project: "example" },
  }]);
});

for (const [provider, region] of [["aws", "eu-central-1"], ["gcp", "europe-west3"]]) {
  test(`minimal ${provider} preserves cloud metadata without bootstrapping a cluster`, async t => {
    const outputDir = temporary(t);
    runInit(outputDir, "--provider", provider, "--minimal", "-p", "demo", "-r", region, "-d", "example.test");
    const config = await readConfig(outputDir);
    assert.equal(config.provider, provider);
    assert.equal(config.region, region);
    assert.equal(config.domain, "example.test");
    assert(!fs.existsSync(path.join(outputDir, "bootstrap.ts")));
    assert(!fs.existsSync(path.join(outputDir, "clusters")));
    assert.deepEqual(synth(outputDir, "demo").map(obj => obj.kind), ["ConfigMap"]);
  });
}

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

for (const { file, options } of [
  { file: "package.json", options: { minimal: true } },
  { file: "infra/hosts.ts", options: { provider: "baremetal" } },
]) {
  test(`an existing ${file} prevents all scaffold writes`, async t => {
    const outputDir = temporary(t);
    const target = path.join(outputDir, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, "keep me");
    const before = fs.readdirSync(outputDir, { recursive: true });
    await assert.rejects(init({ outputDir, ...options }), /already exists/);
    assert.deepEqual(fs.readdirSync(outputDir, { recursive: true }), before);
    assert.equal(fs.readFileSync(target, "utf8"), "keep me");
  });
}

test("full AWS initialization includes the Crossplane management cluster", async t => {
  const aws = path.join(temporary(t), "aws");
  await init({ outputDir: aws, provider: "aws" });
  assert(fs.existsSync(path.join(aws, "clusters/mgmt/crossplane/index.ts")));
});

for (const addons of ["none", "cnpg"]) {
  test(`default GCP initialization preserves the cluster and add-on selection (${addons})`, async t => {
    const outputDir = path.join(temporary(t), "gcp");
    await init({ outputDir, project: "dev", region: "europe-west3", domain: "example.test",
      acmeEmail: "admin@example.test", gkeName: "control", gkeZone: "europe-west3-b",
      gitRepo: "git@example.test:org/infra.git", addons });
    const config = await readConfig(outputDir);
    assert.equal(config.project, "dev");
    assert.equal(config.gke.name, "control");
    assert.equal(config.gke.zone, "europe-west3-b");
    assert.equal(config.git.repoUrl, "git@example.test:org/infra.git");
    assert(fs.existsSync(path.join(outputDir, "bootstrap.ts")));
    assert(fs.existsSync(path.join(outputDir, "infra/gke/index.ts")));
    assert.equal(config.optionalModules.cnpg, addons === "cnpg");
    assert.equal(fs.existsSync(path.join(outputDir, "infra/cnpg/index.ts")), addons === "cnpg");
  });
}
