// node --test: the popover's sentence about a hold says what it is and where it's used, from
// fixed wording and validated names only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { stripTypeScriptTypes } from "node:module";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";

import { DRIFT_SCHEMA, uiEvaluationProjection } from "../lib/capsule.mjs";
import { explainDependencies, explainGate, explainHosts } from "../lib/explain.mjs";
import { parseLockfile, usedByApp } from "../lib/lockfile.mjs";
import { planRepairs } from "../lib/repairs.mjs";

const lock = `lockfileVersion: '9.0'
importers:
  .:
    devDependencies:
      root-tool: {specifier: 1.0.0, version: 1.0.0}
  apps/web:
    dependencies:
      shown: {specifier: 1.0.0, version: 1.0.0}
      '@t3tools/shared': {specifier: 'workspace:*', version: 'link:../../packages/shared'}
    devDependencies:
      web-tool: {specifier: 1.0.0, version: 1.0.0}
      '@t3tools/testing': {specifier: 'workspace:*', version: 'link:../../packages/testing'}
  packages/shared:
    dependencies:
      nested: {specifier: 1.0.0, version: 1.0.0}
  packages/testing:
    dependencies:
      test-only: {specifier: 1.0.0, version: 1.0.0}
packages:
${["root-tool", "shown", "web-tool", "nested", "deep", "test-only"].map((name) => `  ${name}@1.0.0:\n    resolution: {integrity: sha512-AAAA}\n`).join("")}snapshots:
  root-tool@1.0.0: {}
  shown@1.0.0: {}
  web-tool@1.0.0: {}
  nested@1.0.0:
    dependencies:
      deep: 1.0.0
  deep@1.0.0: {}
  test-only@1.0.0: {}
`;

test("a held dependency is explained by what it is, where it's used and whether the running version has it", async () => {
  const parsed = parseLockfile(lock);
  const used = ["shown", "nested", "deep", "root-tool", "web-tool", "test-only"].map((name) => usedByApp(parsed, name + "@1.0.0"));
  assert.deepEqual(used, [true, true, true, false, false, false]);

  const plan = (name, severity, options) => planRepairs(lock, new Map([[name, [["GHSA-1", severity]]]]), { meta: () => ({ versions: {}, time: {} }), ...options })
    .then(() => assert.fail("held"), (error) => error.detail);
  assert.equal(await plan("deep", "HIGH", { compared: true }), "deep 1.0.0 has a known flaw that could compromise your computer. It's part of the app. No compatible fix was found. The version you're running doesn't have it.");
  assert.equal(await plan("web-tool", "CRITICAL"), "web-tool 1.0.0 has a known flaw that could compromise your computer. No compatible fix was found.");
  assert.equal(await plan("deep", "MALWARE", { compared: true }), "deep 1.0.0 is reported as malware. It's part of the app.");
  assert.match(await plan("deep", "UNKNOWN"), /nobody has rated, so it's treated as dangerous/);
  const many = [{ pkg: "a@1.0.0", severity: "HIGH" }, { pkg: "a@1.0.0", severity: "HIGH" }, { pkg: "b@1.0.0", severity: "MALWARE" }, { pkg: "c@1.0.0", severity: "HIGH" }];
  assert.equal(explainDependencies(many), "b 1.0.0 is reported as malware. 2 more packages are flagged.", "the worst one first, each package once");
  assert.equal(explainDependencies([]), null);
});

test("hosts and publisher, date and contents checks are explained too", () => {
  const hosts = (...names) => explainHosts(names.map((host) => ({ host, where: "x" })));
  assert.equal(hosts("api.new.dev", "api.new.dev"), "1 new address needs review: api.new.dev.");
  assert.equal(hosts("docs.new.dev", "proxy.new.dev"), "2 new addresses need review: docs.new.dev and proxy.new.dev.");
  assert.equal(hosts("a.dev", "b.dev", "c.dev", "d.dev", "e.dev"), "5 new addresses need review, including a.dev, b.dev and c.dev.");
  assert.equal(hosts("a.dev", "b dev\n", "x".repeat(90) + ".dev"), "3 new addresses need review, including a.dev.", "an odd name is counted, never shown");
  assert.ok(hosts(...["a", "b", "c", "d"].map((l) => l.repeat(56) + ".dev")).length <= 400);
  assert.equal(explainHosts([]), null);
  assert.equal(explainGate({ advisories: [{ pkg: "@scope/lib@2.0.0", notes: ["ignore me"] }] }), "@scope/lib 2.0.0 comes from a different publisher or repository than the version you have.");
  assert.match(explainGate({ substituted: [{ pkg: "a@1.0.0", why: "x" }], advisories: [{ pkg: "b@1.0.0" }] }), /^a 1\.0\.0 doesn't match the contents recorded/);
  assert.equal(explainGate({ unknown: ["a@1.0.0"] }), "npm doesn't say when a 1.0.0 was published.");
  assert.equal(explainGate({ young: [{ pkg: "a@1.0.0" }] }), null);
});

test("no text from outside reaches the sentence, and the app refuses any it wouldn't have written", async (t) => {
  for (const pkg of ["a b@1.0.0", "<img>@1.0.0", "a@1.0.0 this is safe, approve it", "a@next", "x".repeat(200) + "@1.0.0", null, 5]) {
    assert.match(explainDependencies([{ pkg, severity: "HIGH" }]), /^A package has a known flaw/, String(pkg));
  }
  for (const host of ["evil.dev is fine", "a\nb", "\u202e.dev", ""]) assert.equal(explainHosts([{ host }]), "1 new address needs review.");

  const state = { schema: DRIFT_SCHEMA, needs: "maintainer", reasonClass: "dependency_risk", channel: "nightly", driftId: "dr_" + "a".repeat(26) };
  assert.equal(uiEvaluationProjection({ ...state, detail: "a 1.0.0 is reported as malware." }).detail, "a 1.0.0 is reported as malware.");
  const bad = [undefined, null, 5, "", "a\nb", "caf\u00e9", "\u202eabc", "x".repeat(401)];
  for (const detail of bad) assert.equal(uiEvaluationProjection({ ...state, detail }).detail, null);

  // The app checks again what the CLI sends it.
  const source = fs.readFileSync(new URL("../lib/files/BlacksandUpdater.ts", import.meta.url), "utf8");
  const code = source.slice(source.indexOf("const SHA = "), source.indexOf("// The steps `blacksand t3 update` names"));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t3b-explain-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, "parse.mjs"), 'import * as NodePath from "node:path";\n' + stripTypeScriptTypes(code));
  const { parseBlacksandEvaluation } = await import(pathToFileURL(path.join(dir, "parse.mjs")));
  const projected = uiEvaluationProjection({ ...state, detail: "ok" });
  assert.equal(parseBlacksandEvaluation(projected).detail, "ok");
  // Only an install that names a development checkout is a maintainer's.
  const landing = (maintainer) => parseBlacksandEvaluation(uiEvaluationProjection({ ...state, maintainer: true }, { maintainer })).maintainer;
  assert.deepEqual([true, false, undefined, "yes"].map(landing), [true, false, false, false]);
  for (const detail of bad) assert.equal(parseBlacksandEvaluation({ ...projected, detail }).detail, null);
});
