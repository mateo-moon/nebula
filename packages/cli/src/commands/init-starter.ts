/** Local cdk8s starters for existing hosts or a small deployment project. */
import * as fs from "node:fs";
import { isIP } from "node:net";
import * as path from "node:path";
import type { InitOptions } from "./init";

const label = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

function inventory(values: string[] = []) {
  const names = new Set<string>();
  const addresses = new Set<string>();
  // Documentation-only address, never contacted during init or synthesis.
  return (values.length ? values : ["edge=192.0.2.10"]).map((value) => {
    const [name, address, ...extra] = value.split("=");
    const version = isIP(address);
    if (!label.test(name) || !version || extra.length || address.includes("%")) {
      throw new Error("Expected --host name=ip with a lowercase DNS label and an IPv4 or IPv6 literal.");
    }
    const normalized = version === 6 ? new URL(`http://[${address}]/`).hostname : address;
    if (names.has(name) || addresses.has(normalized)) {
      throw new Error("Duplicate host name or address.");
    }
    names.add(name);
    addresses.add(normalized);
    return { name, address };
  });
}

const json = (value: unknown) => JSON.stringify(value, null, 2) + "\n";

function packageJson(name: string) {
  return json({
    name,
    version: "1.0.0",
    private: true,
    type: "module",
    engines: { node: ">=20" },
    scripts: { check: "tsc --noEmit", synth: "node --import tsx index.ts" },
    dependencies: {
      cdk8s: "^2.69.0",
      constructs: "^10.4.2",
      "nebula-cdk8s": "github:mateo-moon/nebula#main&path:/packages/nebula",
    },
    devDependencies: {
      "@types/node": "^22.13.9",
      tsx: "^4.21.0",
      typescript: "^5.9.3",
    },
  });
}

const tsconfig = json({
  compilerOptions: {
    target: "ES2022",
    module: "ESNext",
    moduleResolution: "Bundler",
    strict: true,
    esModuleInterop: true,
    skipLibCheck: true,
    noEmit: true,
    paths: { "#imports/*": ["./node_modules/nebula-cdk8s/imports/*"] },
  },
  include: ["**/*.ts"],
  exclude: ["node_modules", "dist"],
});

const hostLoop = `// Use non-secret configuration only. A deployment adapter delivers these files.
for (const host of config.hosts) {
  new BaremetalHost(chart, host.name, {
    ...host,
    files: { "example.conf": "example=true\\n" },
  });
}`;

function entry(baremetal: boolean, minimal: boolean): string {
  const imports = baremetal
    ? 'import { App, Chart } from "cdk8s";\n' + (minimal
      ? 'import { BaremetalHost } from "nebula-cdk8s";'
      : 'import { addHosts } from "./infra/hosts";')
    : 'import { ApiObject, App, Chart } from "cdk8s";';
  const resources = baremetal
    ? minimal ? hostLoop : "addHosts(chart);"
    : `// Replace this example with the constructs for your project.
new ApiObject(chart, "example", {
  apiVersion: "v1",
  kind: "ConfigMap",
  metadata: { name: config.project },
  data: { project: config.project },
});`;

  return `${imports}
import { config } from "./config";

const app = new App();
const chart = new Chart(app, config.project);

${resources}

app.synth();
`;
}

const hostsModule = `import type { Chart } from "cdk8s";
import { BaremetalHost } from "nebula-cdk8s";
import { config } from "../config";

export function addHosts(chart: Chart): void {
${hostLoop.split("\n").map(line => "  " + line).join("\n")}
}
`;

export function initStarter(opts: InitOptions, outputDir: string): void {
  if (opts.addons) {
    throw new Error("Add constructs directly to this starter. --addons is for the full GCP scaffold.");
  }
  const baremetal = opts.provider === "baremetal";
  const minimal = !!opts.minimal;
  const dirName = path.basename(path.resolve(outputDir)).toLowerCase();
  const project = opts.project ?? (label.test(dirName) ? dirName : "nebula");
  if (!label.test(project)) {
    throw new Error("Use a lowercase DNS label for --project (up to 63 characters).");
  }
  const config = {
    project,
    provider: opts.provider,
    region: opts.region,
    domain: opts.domain,
    hosts: baremetal ? inventory(opts.host) : undefined,
  };
  const files: Record<string, string> = {
    "config.ts": `export const config = ${JSON.stringify(config, null, 2)} as const;\n`,
    "index.ts": entry(baremetal, minimal),
    "package.json": packageJson(project),
    "pnpm-workspace.yaml": "allowBuilds:\n  esbuild: true\n",
    "tsconfig.json": tsconfig,
    ".gitignore": "node_modules/\ndist/\n.secrets/\n*.key\n*.pem\n.env*\n",
  };
  if (baremetal && !minimal) files["infra/hosts.ts"] = hostsModule;

  // Check all outputs first, including existing directories and broken symlinks.
  for (const name of Object.keys(files)) {
    const target = path.join(outputDir, name);
    const parent = fs.lstatSync(path.dirname(target), { throwIfNoEntry: false });
    if (parent && !parent.isDirectory()) throw new Error(`Expected a directory at ${path.dirname(target)}`);
    if (fs.lstatSync(target, { throwIfNoEntry: false })) throw new Error(`${name} already exists.`);
  }
  for (const [name, content] of Object.entries(files)) {
    const target = path.join(outputDir, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content, { flag: "wx" });
  }
  console.log(`Initialized ${project} in ${path.resolve(outputDir)}`);
  console.log("Review config.ts, then run pnpm install, pnpm check and pnpm synth from the project directory.");
  if (baremetal) {
    console.log("Synthesis writes host ConfigMaps under dist/. Use your own host adapter to deliver the files.");
  }
}
