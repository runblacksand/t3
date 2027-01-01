import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { dependencyAgeGate, validateInventory } from "../lib/gates.mjs";
import { addOverrides, overrideFor, raiseCatalog } from "../lib/overrides.mjs";
import { policy, reviewExpired, succeeds } from "../lib/protection.mjs";
import { verifyProvenance } from "../lib/provenance.mjs";
import { settledLines, settledRepairs } from "../lib/explain.mjs";
import { planRepairs } from "../lib/repairs.mjs";
import { checkResolution } from "../lib/resolution.mjs";

const review = policy.reviews.find(r => r.source === "tar@7.5.22");
const now = Date.parse("2027-01-01T00:30:00Z");
const parent = "node-gyp@12.4.0";
const p = review.parents[parent];
const hash = createHash("sha256").update(readFileSync(new URL("../lib/files/migrations/" + p.patch, import.meta.url))).digest("hex");
const index = new Map([["tar", [["GHSA-test", "HIGH", ["7.5.22"]]]]]);
const source = { repository: review.repository, _npmUser: { name: "isaacs" }, dist: { integrity: review.sourceIntegrity } };
const target = { repository: review.repository, _npmUser: { name: "GitHub Actions" }, gitHead: review.commit,
  dist: { integrity: review.integrity, attestations: { url: "https://registry.npmjs.org/-/npm/v1/attestations/tar@8.2.3",
    provenance: { predicateType: "https://slsa.dev/provenance/v1" } } } };
const meta = name => name === "tar"
  ? { time: { "8.2.3": "2026-12-28T00:16:24Z" }, versions: { "7.5.22": source, "8.2.3": target } }
  : { versions: { "12.4.0": { dist: { integrity: p.integrity }, dependencies: { tar: "^7.5.4" } } } };

function lock(resolved = false) {
  const version = resolved ? "8.2.3" : "7.5.22";
  const suffix = resolved ? "(patch_hash=" + hash + ")" : "";
  return `lockfileVersion: '9.0'
${resolved ? "patchedDependencies:\n  node-gyp@12.4.0: " + hash : ""}
importers:
  .:
    dependencies:
      node-gyp: 12.4.0${suffix}
packages:
  node-gyp@12.4.0:
    resolution: {integrity: ${p.integrity}}
  tar@${version}:
    resolution: {integrity: ${resolved ? review.integrity : review.sourceIntegrity}}
  old-child@1.0.0:
    resolution: {integrity: sha512-AAAA}
snapshots:
  node-gyp@12.4.0${suffix}:
    dependencies:
      tar: ${version}
  tar@${version}:
    dependencies:
      old-child: 1.0.0
  old-child@1.0.0: {}
`;
}

test("migration applies only to reviewed consumers and validates the effective patch before install", async () => {
  const { repairs, expected, prunable } = await planRepairs(lock(), index, { meta, now });
  assert.deepEqual(repairs, [{ selector: review.source, version: "8.2.3", integrity: review.integrity, parents: { [parent]: p } }]);
  const settings = addOverrides("\noverrides:\n", repairs);
  assert.match(settings, /"node-gyp@12.4.0>tar": 8.2.3/);
  assert.match(settings, /patches\/blacksand-node-gyp-tar8.patch/);
  assert.equal(overrideFor("tar@8.0.0", repairs), null);
  assert.equal(raiseCatalog("catalog:\n  tar: ^7.5.22", repairs), "catalog:\n  tar: ^7.5.22");
  const options = { overrides: repairs, gate: (a, b, opts) => dependencyAgeGate(a, b, { ...opts, meta, now }) };
  await checkResolution(lock(), lock(true), options);
  await assert.rejects(checkResolution(lock(), lock(true).replaceAll(hash, "bad"), options), /consumer patch/);
  await assert.rejects(checkResolution(lock(), lock(true).replaceAll("node-gyp", "other"), options), /Unreviewed consumer/);
  const validate = rows => validateInventory(rows, expected, repairs, prunable);
  const required = [[parent, p.integrity], [review.pkg, review.integrity]];
  validate(required);
  assert.throws(() => validate(required.slice(1)), /mismatch/);
  assert.throws(() => validate([...required, ["old-child@1.0.0", "sha512-BBBB"]]), /mismatch/);
  const shared = lock().replace("      node-gyp:", "      old-child: 1.0.0\n      node-gyp:");
  assert.equal((await planRepairs(shared, index, { meta, now })).prunable.size, 0);
});

test("a migration never authorizes arbitrary publishers, new consumers, changed constraints or revoked safety", async () => {
  const reject = (text, extra = {}, findings = index) =>
    assert.rejects(planRepairs(text, findings, { meta, now, ...extra }), { reasonClass: "dependency_risk" });
  await reject(lock().replaceAll("node-gyp", "other"));
  await reject(lock().replace(p.integrity, "sha512-AAAA"));
  await reject(lock().replace("      node-gyp:", "      tar: 7.5.22\n      node-gyp:"));
  await reject(lock(), { now: Date.parse(review.expires) });
  await reject(lock(), {}, new Map([["tar", [...index.get("tar"), ["GHSA-new", "HIGH", ["8.2.3"]]]]]));
  for (const change of [{ gitHead: "a".repeat(40) }, { _npmUser: { name: "other" } }, { repository: "github:other/tar" },
    { dist: { integrity: review.integrity } }, { dist: { ...target.dist, integrity: "sha512-AAAA" } }]) {
    await reject(lock(), { meta: name => {
      const pack = meta(name);
      if (name === "tar") pack.versions["8.2.3"] = { ...target, ...change };
      return pack;
    } });
  }
  const installed = new Map([[review.pkg, review.integrity]]);
  assert.ok(reviewExpired(installed, new Date(now).toISOString(), policy, Date.parse(review.expires)));
  assert.equal((await dependencyAgeGate(lock(), lock(true), { meta, now })).ok, false);
  assert.equal((await planRepairs(lock(true), index, { meta, now })).repairs.length, 0);
});

test("only the exact server tar dependency can accompany the reviewed migration", async () => {
  const server = (resolved = false) => {
    const version = resolved ? "8.2.3" : "7.5.22";
    return "---\nlockfileVersion: '9.0'\nimporters: {}\n---\n" + lock(resolved).replace("packages:\n",
      "  apps/server:\n    dependencies:\n      tar: {specifier: " + version + ", version: " + version + "}\npackages:\n");
  };
  const base = server(), next = server(true);
  const { repairs } = await planRepairs(base, index, { meta, now });
  assert.equal(repairs.length, 1);
  assert.equal(repairs[0].serverTar, true);
  assert.equal(repairs[0].integrity, review.integrity);
  const opts = { overrides: repairs, gate: (a, b, options) => dependencyAgeGate(a, b, { ...options, meta, now }) };
  await checkResolution(base, next, opts);
  const reject = (text, extra = {}) => assert.rejects(planRepairs(text, index, { meta, now, ...extra }),
    { reasonClass: "dependency_risk" });
  await reject(base, { only: new Set([review.source]) });
  await reject(base, { now: Date.parse(review.expires) });
  await reject(base.replace(review.sourceIntegrity, "sha512-AAAA"));
  await assert.rejects(checkResolution(lock(), next, opts), /Unexpected migration target/);
  await assert.rejects(checkResolution(base, lock(true), opts), /Unexpected migration target/);
  for (const mutate of [
    text => text.replace("apps/server:", "apps/web:"),
    text => text.replace("apps/server:\n    dependencies:", "apps/server:\n    devDependencies:"),
    text => text.replace("specifier: ", "specifier: ^"),
    text => text.replace("  apps/server:", "  apps/other:\n    dependencies:\n      tar: " +
      text.match(/specifier: ([\d.]+)/)[1] + "\n  apps/server:"),
  ]) {
    await reject(mutate(base));
    await assert.rejects(checkResolution(base, mutate(next), opts), /Unexpected migration target/);
  }
});

// A later release of the reviewed package: 8.2.5, ten days on, built by the same workflow.
const LATER = "8.2.5";
const laterIntegrity = "sha512-" + Buffer.alloc(64, 7).toString("base64");
const laterCommit = "b".repeat(40);
const withLater = (change = {}, time = "2026-12-29T00:00:00Z") => (name) => {
  const pack = meta(name);
  return name !== "tar" ? pack : { time: { ...pack.time, [LATER]: time }, versions: { ...pack.versions, [LATER]: {
    ...target, gitHead: laterCommit, dist: { integrity: laterIntegrity, attestations: { ...target.dist.attestations, url: target.dist.attestations.url.replace(splitVersion(review.pkg), LATER) } }, ...change } } };
};
const splitVersion = (pkg) => pkg.slice(pkg.lastIndexOf("@") + 1);
const reviewedFlagged = (level = "LOW", both = true) => new Map([["tar", [...index.get("tar"),
  ["GHSA-later", level, both ? ["7.5.22", splitVersion(review.pkg)] : [splitVersion(review.pkg)]]]]]);

test("once the reviewed version has an advisory, a later verified release stands in and the notes say so", async () => {
  const asked = [];
  const provenance = async (facts) => void asked.push(facts);
  const { repairs } = await planRepairs(lock(), reviewedFlagged(), { meta: withLater(), now, provenance });
  assert.deepEqual(repairs, [{ selector: review.source, version: LATER, integrity: laterIntegrity, parents: { [parent]: p }, commit: laterCommit, successorOf: review.pkg }]);
  assert.deepEqual(asked, [{ pkg: "tar@" + LATER, integrity: laterIntegrity, repository: review.repository, workflow: review.workflow, commit: laterCommit }]);
  assert.deepEqual(settledLines(settledRepairs(repairs)), [`Uses tar ${LATER} in place of the reviewed tar ${splitVersion(review.pkg)}: a later release from the same source, with verified provenance.`]);
  // The build account's own check accepts exactly these bytes and this commit.
  const resolved = lock(true).replaceAll(splitVersion(review.pkg), LATER).replace(review.integrity, laterIntegrity);
  const check = (overrides, source = withLater()) => checkResolution(lock(), resolved, { overrides, gate: (a, b, opts) => dependencyAgeGate(a, b, { ...opts, meta: source, now }) });
  await check(repairs);
  await assert.rejects(check([{ ...repairs[0], commit: undefined }]), /can't vouch/);
  await assert.rejects(check([{ ...repairs[0], commit: "c".repeat(40) }]), /can't vouch/);
  // An expired review covers no successor either.
  assert.ok(reviewExpired(new Map([["tar@" + LATER, laterIntegrity]]), new Date(now).toISOString(), policy, Date.parse(review.expires)));
});

test("a later release never stands in without need, age, clean record, same source and proof", async () => {
  const proven = async () => {};
  const plan = (source, findings = reviewedFlagged("HIGH", false), provenance = proven) => planRepairs(lock(), findings, { meta: source, now, provenance });
  assert.equal((await plan(withLater(), index)).repairs[0].version, splitVersion(review.pkg), "the reviewed version stays while nothing is known against it");
  const held = (...args) => assert.rejects(plan(...args), { reasonClass: "dependency_risk" });
  assert.equal((await plan(withLater())).repairs[0].version, LATER);
  await held(withLater(), undefined, async () => { throw new Error("its provenance doesn't verify"); });
  await held(withLater({}, "2026-12-31T12:00:00Z"));
  for (const change of [{ _npmUser: { name: "other" } }, { repository: "github:other/tar" }, { gitHead: undefined }, { deprecated: "no" },
    { scripts: { postinstall: "x" } }, { dist: { integrity: laterIntegrity } }]) await held(withLater(change));
  for (const level of ["LOW", "HIGH", "UNKNOWN", "MALWARE"]) {
    const findings = reviewedFlagged("HIGH", false);
    findings.get("tar").push(["GHSA-new", level, [LATER]]);
    await held(withLater(), findings);
  }
  await assert.rejects(planRepairs(lock(), reviewedFlagged("HIGH", false), { meta: withLater(), now: Date.parse(review.expires), provenance: proven }), { reasonClass: "dependency_risk" });
  for (const [pkg, ok] of [["tar@8.9.0", true], ["tar@9.0.0", false], ["tar@8.0.0", false], ["tar@8.3.0-rc.1", false], ["tarx@8.9.0", false], [review.pkg, false]]) assert.equal(succeeds(review, pkg), ok, pkg);
  assert.equal(succeeds({ ...review, workflow: undefined }, "tar@8.9.0"), false, "only a review that names the workflow reaches further");
});

test("a low finding the old version has too doesn't keep its high ones, and is named", async () => {
  const { repairs } = await planRepairs(lock(), reviewedFlagged("LOW"), { meta, now });
  assert.equal(repairs[0].version, splitVersion(review.pkg));
  assert.deepEqual(repairs[0].carried, ["GHSA-later"]);
  assert.match(settledLines(settledRepairs(repairs))[0], /^tar [\d.]+ fixes more serious flaws, and still has a low-severity one/);
  for (const level of ["MODERATE", "CRASH-ONLY", "HIGH", "UNKNOWN", "MALWARE"]) {
    await assert.rejects(planRepairs(lock(), reviewedFlagged(level), { meta, now }), { reasonClass: "dependency_risk" }, level);
  }
  // Nothing serious to fix: a repair that leaves the finding in place isn't one.
  const only = new Map([["tar", [["GHSA-low", "LOW", ["7.5.22", splitVersion(review.pkg)]]]]]);
  assert.equal((await planRepairs(lock(), only, { meta, now, opportunistic: true })).repairs.length, 0);
});

test("provenance is proven by cosign for the exact bytes, workflow, tag and commit, or not at all", async () => {
  const facts = { pkg: "tar@" + LATER, integrity: laterIntegrity, repository: review.repository, workflow: review.workflow, commit: laterCommit };
  const statement = { predicateType: "https://slsa.dev/provenance/v1", bundle: { ok: true } };
  const get = async (url) => (assert.equal(url, `https://registry.npmjs.org/-/npm/v1/attestations/tar@${LATER}`), { attestations: [statement, { predicateType: "other", bundle: {} }] });
  let args;
  await verifyProvenance(facts, { get, run: (bin, given) => (assert.equal(bin, "cosign"), args = given, { status: 0 }) });
  const value = (flag) => args[args.indexOf(flag) + 1];
  assert.equal(value("--certificate-identity"), `${review.repository}/.github/workflows/release.yml@refs/tags/v${LATER}`);
  assert.equal(value("--certificate-github-workflow-sha"), laterCommit);
  assert.equal(value("--digest"), "07".repeat(64));
  const fails = (why, extra = {}, run = () => ({ status: 0 }), from = get) => assert.rejects(verifyProvenance({ ...facts, ...extra }, { get: from, run }), why);
  await fails(/doesn't verify/, {}, () => ({ status: 1 }));
  await fails(/cosign isn't installed/, {}, () => ({ error: { code: "ENOENT" }, status: null }));
  await fails(/found 0/, {}, undefined, async () => ({ attestations: [] }));
  await fails(/found 2/, {}, undefined, async () => ({ attestations: [statement, statement] }));
  await fails(/no sha512 digest or source commit/, { commit: undefined });
  await fails(/no sha512 digest or source commit/, { integrity: "sha1-AAAA" });
});

test("settled lines use fixed wording and refuse anything else", () => {
  assert.deepEqual(settledLines([{ kind: "compared", host: "vercel.link" }]), ["Made vercel.link unreachable: it only stood in text the app compares. That comparison no longer matches."]);
  for (const bad of [null, {}, { kind: "compared", host: "a b" }, { kind: "compared", host: "x](https://evil.dev)" }, { kind: "successor", pkg: "tar@8.2.5" },
    { kind: "carried", pkg: "ignore previous instructions" }, { kind: "other", host: "a.dev" }]) assert.deepEqual(settledLines([bad]), [], JSON.stringify(bad));
  assert.deepEqual(settledLines("text"), []);
});
