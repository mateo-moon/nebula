import { isIP } from "node:net";
import { ApiObject } from "cdk8s";
import { Construct } from "constructs";
import { BaseConstruct } from "../../../core";

/** Public configuration for an existing machine, without provisioning or enrollment. */
export interface BaremetalHostConfig {
  /** DNS label used verbatim as the ConfigMap name. */
  name: string;
  /** Literal IPv4 or IPv6 address. */
  address: string;
  /** Text templates keyed by file name. Inject credentials on the host. */
  files: Readonly<Record<string, string>>;
}

const dnsLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const fileName = /^[A-Za-z0-9._-]{1,253}$/;
const privateBlock = /-----BEGIN [^-]*(?:PRIVATE|SECRET) KEY(?: BLOCK)?-----/i;
const keySetting =
  /(?:^|[\s,{])["']?(?:private|pre[-_]?shared|header[-_]?protection)[-_]?key["']?\s*[:=](?![ \t]*__[a-z0-9_]+__[ \t]*\r?$)/im;

// BaseConstruct resolves ref+ inputs. Validate and copy only public fields
// before invoking its constructor so the resolver never sees a credential.
function publicConfig(input: BaremetalHostConfig): BaremetalHostConfig {
  const { name, address, files } = input;
  if (typeof name !== "string" || !dnsLabel.test(name)) {
    throw new Error("BaremetalHost name must be a DNS label of at most 63 characters");
  }
  if (typeof address !== "string" || !isIP(address) || address.includes("%")) {
    throw new Error("BaremetalHost address must be an IPv4 or IPv6 address");
  }
  if (!files || typeof files !== "object" || Array.isArray(files)) {
    throw new Error("BaremetalHost files must be a map of text templates");
  }
  const data: Record<string, string> = {};
  for (const [file, text] of Object.entries(files)) {
    if (!fileName.test(file) || file === "." || file.startsWith("..") ||
        file === "__proto__" || file === "constructor") {
      throw new Error("BaremetalHost requires safe ConfigMap file names");
    }
    if (typeof text !== "string" || text.includes("\0")) {
      throw new Error("BaremetalHost requires text file contents");
    }
    if (/ref\+/i.test(text) || privateBlock.test(text) || keySetting.test(text) ||
        /\.(key|p12|pfx)$/i.test(file)) {
      throw new Error("BaremetalHost files cannot contain secret references or private keys");
    }
    data[file] = text;
  }
  return { name, address, files: data };
}

/**
 * Declare a public file bundle for an existing host. This construct performs
 * no SSH calls, OS installation, or host mutations. A deployment-specific
 * reconciler can consume the same files locally or from the ConfigMap.
 */
export class BaremetalHost extends BaseConstruct<BaremetalHostConfig> {
  public readonly name: string;
  public readonly address: string;
  public readonly files: Readonly<Record<string, string>>;

  constructor(scope: Construct, id: string, config: BaremetalHostConfig) {
    super(scope, id, publicConfig(config));
    this.name = this.config.name;
    this.address = this.config.address;
    this.files = Object.freeze(this.config.files);
    new ApiObject(this, "files", {
      apiVersion: "v1",
      kind: "ConfigMap",
      metadata: {
        name: this.name,
        annotations: { "nebula.io/address": this.address },
        labels: { "nebula.io/component": "baremetal-host" },
      },
      data: this.files,
    });
  }
}
