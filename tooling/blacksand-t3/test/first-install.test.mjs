// node --test: what keeps a stranger's first install from being blocked by things that can't
// reach them. Upstream's projects no build here uses are neither installed nor checked, and
// the signed baseline is never refused for a vulnerability, only for malware or a revocation.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";

import { lockIdentities } from "../lib/gates.mjs";
import { parseLockfile } from "../lib/lockfile.mjs";
import { carriedFindings } from "../lib/protection.mjs";
import { planRepairs } from "../lib/repairs.mjs";

const bytes = "sha512-AAAA";
const lock = ({ web = "", link = "packages/shared" } = {}) => `lockfileVersion: '9.0'
importers:
  .:
    devDependencies:
      tool: {specifier: ^1.0.0, version: 1.0.0}
  apps/web:
    dependencies:
      shared-dep: {specifier: ^1.0.0, version: 1.0.0}
      '@t3tools/shared': {specifier: 'workspace:*', version: 'link:../../${link}'}
${web}  apps/website:
    dependencies:
      new-project: {specifier: 1.0.0, version: 1.0.0}
  apps/docs:
    dependencies:
      docs-only: {specifier: 1.0.0, version: 1.0.0}
      shared-dep: {specifier: 1.0.0, version: 1.0.0}
  apps/mobile-nitro/Modules/A:
    dependencies:
      mobile-only: {specifier: 1.0.0, version: 1.0.0}
  infra/relay: {}
  evals: {}
  packages/shared: {}
packages:
${["tool", "shared-dep", "new-project", "docs-only", "docs-child", "mobile-only"].map((name) => `  ${name}@1.0.0:\n    resolution: {integrity: ${bytes}}\n`).join("")}snapshots:
  tool@1.0.0: {}
  shared-dep@1.0.0: {}
  new-project@1.0.0: {}
  docs-only@1.0.0:
    dependencies:
      docs-child: 1.0.0
  docs-child@1.0.0: {}
  mobile-only@1.0.0: {}
`;

test("projects no build uses are left out with everything only they need; a project upstream adds is checked", () => {
  const parsed = parseLockfile(lock());
  assert.deepEqual([...parsed.packages].sort(), ["new-project@1.0.0", "shared-dep@1.0.0", "tool@1.0.0"]);
  assert.deepEqual(parsed.unused.sort(), ["apps/docs", "apps/mobile-nitro/Modules/A", "evals", "infra/relay"]);
  assert.deepEqual([...lockIdentities(lock()).keys()].sort(), [...parsed.packages].sort());
  assert.ok(!parsed.edges.has("docs-only@1.0.0") && !parsed.deps.has("docs-child@1.0.0") && !parsed.resolutions.has("mobile-only@1.0.0"));
  assert.deepEqual(parsed.constraints.get("shared-dep@1.0.0"), ["^1.0.0"], "a left-out project's exact pin holds nothing back");
  assert.throws(() => parseLockfile(lock({ link: "apps/docs" })), /apps\/web links @t3tools\/shared \(apps\/docs\), a project the build leaves out/);
  const build = fs.readFileSync(new URL("../lib/build.mjs", import.meta.url), "utf8");
  assert.match(build, /unused\.map\(\(where\) => `--filter=!\.\/\$\{where\}`\)\], opts\);\n[\s\S]{0,300}packages?\(s\) nothing checked/, "and the install is checked against that");
});

test("an unfixable high advisory outside the build blocks nobody, and one in the signed baseline still lets a first install land", async () => {
  const meta = () => ({ versions: {}, time: {} });
  const high = (name) => new Map([[name, [["GHSA-1", "HIGH", ["1.0.0"]]]]]);
  await planRepairs(lock(), high("docs-child"), { meta });
  await assert.rejects(planRepairs(lock(), high("shared-dep"), { meta }), { reasonClass: "dependency_risk" }, "a newer release is refused");
  const known = carriedFindings(lockIdentities(lock()), high("shared-dep"));
  const { expected } = await planRepairs(lock(), high("shared-dep"), { meta, known });
  assert.ok(expected.has("shared-dep@1.0.0"));
  const malware = new Map([["shared-dep", [["MAL-1", "MALWARE"]]]]);
  await assert.rejects(planRepairs(lock(), malware, { meta, known: carriedFindings(lockIdentities(lock()), malware) }), { reasonClass: "dependency_risk" });
  const cli = fs.readFileSync(new URL("../bin/t3", import.meta.url), "utf8");
  assert.match(cli, /const known = firstBaseline \? carriedFindings\(lockIdentities\(lockText\), index\) : alreadyInstalled\(current, index\);/);
});
