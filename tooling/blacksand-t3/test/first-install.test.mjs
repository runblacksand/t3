// node --test: what keeps a stranger's first install from being blocked by things that can't
// reach them. Upstream's projects no build here uses are neither installed nor checked, and
// the signed baseline is never refused for a vulnerability, only for malware or a revocation.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as vm from "node:vm";

import { removeInstalled } from "../lib/build.mjs";
import { dependencyAgeGate, lockIdentities, validateInventory } from "../lib/gates.mjs";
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
  for (const where of ["apps/docs/../../apps/server", "apps/docs/../server", "/apps/docs", "evals/node_modules/x"]) {
    assert.throws(() => parseLockfile(lock().replace("  apps/docs:", `  ${where}:`)), /isn't a path in upstream's tree/, where);
  }
  const build = fs.readFileSync(new URL("../lib/build.mjs", import.meta.url), "utf8");
  assert.match(build, /unused\.map\(\(where\) => `--filter=!\.\/\$\{where\}`\)\], opts\);\n[\s\S]{0,300}packages?\(s\) nothing checked/, "and the install is checked against that");
});

test("clearing an earlier install never follows a folder upstream turned into a symlink", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t3b-clear-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, "work");
  for (const where of ["elsewhere", "work", "work/apps/web"]) fs.mkdirSync(path.join(dir, where, "node_modules/x"), { recursive: true });
  fs.symlinkSync("../../elsewhere", path.join(root, "apps/docs"));
  removeInstalled(root, [".", "apps/web", "apps/gone"]);
  assert.deepEqual([root, path.join(root, "apps/web")].map((at) => fs.existsSync(path.join(at, "node_modules"))), [false, false]);
  assert.throws(() => removeInstalled(root, ["apps/docs"]), /apps\/docs is a symlink/);
  assert.ok(fs.existsSync(path.join(dir, "elsewhere/node_modules/x")));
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

test("a package the installed build was already checked with isn't new because only a left-out project used it", async () => {
  const cli = fs.readFileSync(new URL("../bin/t3", import.meta.url), "utf8");
  const source = cli.slice(cli.indexOf("async function baselineLockfileFor("), cli.indexOf("/** Runs the dependency age and integrity gate"));
  const text = lock(), rows = [["docs-only@1.0.0", bytes], ["repaired@2.0.0", bytes]];
  const baselineFor = vm.runInNewContext(`${source}\nbaselineLockfileFor`, {
    readVerifiedLock: () => text, LOCKS_DIR: "", lockIdentities, validateInventory, readUpstreamLockfile: assert.fail, Map,
  });
  const installed = await baselineFor({ sha: "a".repeat(40), inventory: rows }, null);
  assert.deepEqual([...installed.packages.keys()].sort(), ["docs-only@1.0.0", "new-project@1.0.0", "repaired@2.0.0", "shared-dep@1.0.0", "tool@1.0.0"]);
  assert.equal((await baselineFor({ sha: "a".repeat(40) }, null)).packages, undefined, "an older install has only its lockfile");

  // docs-only moves into the app under a new publisher name; only something never checked is held.
  const next = new Map([...lockIdentities(text), ["docs-only@1.0.0", bytes]]);
  const meta = () => ({ versions: { "0.9.0": { _npmUser: { name: "alice" } }, "1.0.0": { _npmUser: { name: "GitHub Actions" }, dist: { integrity: bytes } } }, time: { "1.0.0": "2020-01-01T00:00:00Z" } });
  assert.equal((await dependencyAgeGate(installed.packages, next, { meta })).added, 0);
  const without = new Map([...lockIdentities(text), ["docs-only@0.9.0", bytes]]);
  assert.equal((await dependencyAgeGate(without, next, { meta })).ok, false);
  assert.match(cli, /dependencyAgeGate\(baseline\.packages \?\? baseline\.text, newLock/);
});
