// Cryptographic check of a package's npm provenance with Sigstore's cosign. lib/gates.mjs reads
// what the registry says about a package; this checks who built the exact bytes, so a compromised
// npm account or registry record isn't enough.
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { request } from "./http.mjs";
import { splitPackage } from "./lockfile.mjs";

const SLSA = "https://slsa.dev/provenance/v1";
const ISSUER = "https://token.actions.githubusercontent.com";

/**
 * Throws unless `pkg`'s bytes (`integrity`, sha512) were built by `workflow` in `repository` at
 * tag v<version>, from `commit`, as GitHub's signed identity says. No cosign means no proof, so
 * it throws then too: the release keeps waiting for a person.
 */
export async function verifyProvenance({ pkg, integrity, repository, workflow, commit }, { get = request, run = spawnSync } = {}) {
  const { version } = splitPackage(pkg);
  const digest = /^sha512-([A-Za-z0-9+/]{86}==)$/.exec(integrity ?? "");
  if (!digest || !/^[a-f0-9]{40}$/.test(commit ?? "")) throw new Error(`${pkg}: no sha512 digest or source commit to check`);
  const { attestations } = await get(`https://registry.npmjs.org/-/npm/v1/attestations/${pkg}`, { maxBytes: 4 << 20, attempts: 2, label: `npm provenance (${pkg})` });
  const bundles = (Array.isArray(attestations) ? attestations : []).filter((entry) => entry?.predicateType === SLSA);
  if (bundles.length !== 1 || !bundles[0].bundle) throw new Error(`${pkg}: expected one SLSA provenance statement, found ${bundles.length}`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t3-provenance-"));
  try {
    const bundle = path.join(dir, "bundle.json");
    fs.writeFileSync(bundle, JSON.stringify(bundles[0].bundle), { mode: 0o600 });
    const result = run("cosign", [
      "verify-blob-attestation", "--bundle", bundle, "--type", "slsaprovenance1",
      "--certificate-oidc-issuer", ISSUER,
      "--certificate-identity", `${repository}/${workflow}@refs/tags/v${version}`,
      "--certificate-github-workflow-sha", commit,
      "--check-claims=true", "--digestAlg", "sha512", "--digest", Buffer.from(digest[1], "base64").toString("hex"),
    ], { encoding: "utf8", timeout: 120_000, stdio: ["ignore", "ignore", "ignore"] });
    if (result.error || result.status !== 0) throw new Error(`${pkg}: ${result.error?.code === "ENOENT" ? "cosign isn't installed, so its provenance can't be checked" : "its provenance doesn't verify"}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
