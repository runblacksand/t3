import assert from "node:assert/strict";
import { test } from "node:test";
import { crc32, gzipSync } from "node:zlib";
import * as fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { severityOf } from "../../everblack/policy.mjs";
import { indexRecords, loadFeed, records, refreshFeed } from "../lib/advisories.mjs";
import { dependencyAgeGate, validateInventory } from "../lib/gates.mjs";
import { banners } from "../lib/notices.mjs";
import { HttpError } from "../lib/http.mjs";
import { hashArtifact, verifyActivationReceipt, writeActivationReceipt } from "../lib/ledger.mjs";
import { checkResolution, expectedPackages } from "../lib/resolution.mjs";
import { affected, assess, carriedFindings, checkRelease, fresh, MAX_AGE, parsePolicy, requireSafe, reviewed, reviewExpired } from "../lib/protection.mjs";
import { fakeStage, lockfile, scratch } from "./stage-fixtures.mjs";
import { soakHoursFor } from "../lib/upstream.mjs";

const day = 86400_000;
const now = Date.UTC(2026, 11, 14);
const date = (delta = 0) => new Date(now + delta).toISOString();
const pkg = "@scope/lib@1.0.1", integrity = "sha512-AAAA", inventory = [[pkg, integrity]];
const sha = "a".repeat(40);
const rules = { revokedPackages: [], revokedReleases: [], reviews: [] };
const review = { pkg, integrity, scope: "age", reason: "reviewed patch", evidence: "review of runtime package manifest", expires: date(1000) };
const id = "GHSA-xxxx-yyyy-zzzz";
const entry = { id, modified: date(), database_specific: { severity: "critical" },
  affected: [{ package: { ecosystem: "npm", name: "@scope/lib" }, versions: ["1.0.1"] }] };
const index = indexRecords([entry]);

test("nightlies use six hours, patches one day and new names three days from publication", async () => {
  assert.equal(soakHoursFor("nightly"), 6);
  assert.equal(soakHoursFor("stable"), 24);
  const meta = () => ({ versions: { "1.0.0": {}, "1.0.1": { dist: { integrity } } }, time: { "1.0.1": date() } });
  const run = (hours) => dependencyAgeGate(lockfile(["@scope/lib@1.0.0"]), lockfile([pkg, "new@1.0.1"]), { now: now + hours * 3600000, meta });
  assert.deepEqual((await run(23)).young.map(x => x.days), [1, 3]);
  assert.deepEqual((await run(24)).young.map(x => x.pkg), ["new@1.0.1"]);
  assert.ok((await run(72)).ok);
});

test("unsigned-looking or ambiguous policy fails closed, reviews bind scope, version, bytes and expiry", () => {
  const policy = parsePolicy(JSON.stringify({ ...rules, reviews: [review] }));
  for (const change of [{ revokedPackages: ["lib"] }, { revokedReleases: ["tag"] }, { reviews: [{ ...review, scope: "*" }] }]) {
    assert.throws(() => parsePolicy(JSON.stringify({ ...rules, ...change })));
  }
  assert.equal(reviewed(pkg, integrity, "age", policy, now), true);
  for (const args of [[pkg, integrity, "publisher"], [pkg, "sha512-YQ==", "age"], ["lib@1.0.2", integrity, "age"]]) {
    assert.equal(reviewed(...args, policy, now), false);
  }
  assert.equal(reviewed(pkg, integrity, "age", policy, now + 1000), false);
  assert.ok(reviewExpired(new Map(inventory), date(), policy, now + 1000));
  assert.ok(reviewExpired(new Map(inventory), null, policy, now));
  assert.throws(() => checkRelease(sha, { revokedReleases: [sha] }), { reasonClass: "release_revoked" });
});

test("affected ranges are unordered, include prereleases and last_affected, exclude fixed and limit", () => {
  const events = [{ introduced: "2.0.0" }, { fixed: "1.2.0" }, { introduced: "1.0.0-beta.1" }, { last_affected: "2.3.0" }];
  for (const [v, expected] of [["1.0.0-beta.0", false], ["1.0.0", true], ["1.2.0", false], ["2.2.0", true], ["2.3.0", true], ["2.3.1", false]]) {
    assert.equal(affected(v, [], [events]), expected, v);
  }
  assert.equal(affected("1.0.0", [], [[{ limit: "*" }, { introduced: "2.0.0" }]]), false);
  assert.equal(affected("1.0.0", [], [[{ introduced: "0" }, { limit: "1.0.0" }]]), false);
  for (const broken of [[], [{}], [{ introduced: "broken" }]]) assert.ok(affected("1.0.0", [], [broken]));
  const git = { ...entry, affected: [{ ...entry.affected[0], ranges: [{ type: "GIT", events: [{ introduced: sha }] }] }] };
  assert.deepEqual(assess([["@scope/lib@1.0.2", integrity]], indexRecords([git])).blocked, []);
});

test("a high advisory that can only crash the program is a notice, and any other or unreadable rating blocks", () => {
  const v3 = (cia) => ({ type: "CVSS_V3", score: "CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/" + cia });
  const v4 = (vulnerable, later = "SC:N/SI:N/SA:N") => ({ type: "CVSS_V4", score: "CVSS:4.0/AV:N/AC:L/AT:N/PR:N/UI:N/" + vulnerable + "/" + later });
  const blocked = (severity, more = {}) => assess(inventory, indexRecords([{ ...entry, severity, ...more }]), rules, now).blocked.length;
  for (const crash of [[v3("C:N/I:N/A:H")], [v4("VC:N/VI:N/VA:H")], [v3("C:N/I:N/A:H"), v4("VC:N/VI:N/VA:H")]]) assert.equal(blocked(crash), 0);
  for (const real of [
    [], undefined, "CVSS:3.1/C:N/I:N", [null], [{ score: "" }], [{ score: "AV:N/AC:L/Au:N/C:N/I:N/A:C" }], [{ score: "CVSS:5.0/C:N/I:N/A:H" }],
    [v3("C:L/I:N/A:H")], [v3("C:N/I:L/A:N")], [v3("I:N/A:H")], [v3("C:N/C:H/I:N/A:H")], [v4("VC:N/VI:N/VA:H", "SC:H/SI:N/SA:N")], [v4("VC:N/VI:L/VA:H")],
    [v3("C:N/I:N/A:H"), v4("VC:H/VI:N/VA:H")],
  ]) assert.equal(blocked(real), 1, JSON.stringify(real));
  assert.equal(blocked([v3("C:N/I:N/A:H")], { id: "MAL-2026-9" }), 1, "malware is never a crash");
  assert.equal(severityOf("GHSA-x", "CRASH-ONLY"), "UNKNOWN", "only the ratings can say so, never an advisory's own label");
  const [note] = assess(inventory, indexRecords([{ ...entry, severity: [v3("C:N/I:N/A:H")] }]), rules, now).notices;
  assert.match(note, /CRASH-ONLY/);
});

test("malware and revocations win over any review, other findings stay visible", () => {
  const policy = { ...rules, reviews: [{ ...review, scope: id }] };
  const scan = (items, changes) => assess(inventory, indexRecords(items), { ...policy, ...changes }, now);
  assert.throws(() => requireSafe(inventory, index), { reasonClass: "dependency_risk" });
  assert.equal(scan([entry]).notices.length, 1);
  assert.equal(scan([entry], { revokedPackages: [pkg] }).blocked.length, 1);
  assert.equal(scan([{ ...entry, database_specific: { cwe_ids: ["CWE-506"] } }]).blocked.length, 1);
  assert.equal(scan([{ ...entry, id: "MAL-2026-42" }]).blocked.length, 1);
  assert.equal(scan([{ ...entry, withdrawn: date() }]).blocked.length, 0);
  assert.equal(scan([{ ...entry, database_specific: { severity: "MODERATE" } }], rules).notices.length, 1);
  assert.equal(assess(inventory, index, policy, now + 1000).blocked.length, 1);
});

test("a finding the installed build already has doesn't block, and nothing else is let through", () => {
  const other = "other@1.0.0";
  const findings = (severity, name = "@scope/lib", advisory = id) => new Map([[name, [[advisory, severity, ["1.0.1", "1.0.2", "1.0.0"]]]]]);
  const blocked = (candidate, index, known, changes = {}) => assess(candidate, index, { ...rules, ...changes }, now, known).blocked.length;
  for (const severity of ["HIGH", "CRITICAL"]) {
    const index = findings(severity), known = carriedFindings(inventory, index);
    assert.deepEqual([...known], ["@scope/lib " + id]);
    assert.equal(blocked(inventory, index, known), 0);
    assert.equal(blocked([["@scope/lib@1.0.2", integrity]], index, known), 0, "same package and advisory at another version");
    assert.match(assess(inventory, index, rules, now, known).notices[0], /not new/, "and it stays visible");
    assert.equal(blocked(inventory, index), 1, "a first install stays strict");
    assert.equal(blocked(inventory, findings(severity, undefined, "GHSA-new"), known), 1, "a new advisory");
    assert.equal(blocked([[other, integrity]], findings(severity, "other"), known), 1, "the same advisory in another package");
    assert.equal(blocked(inventory, index, known, { revokedPackages: [pkg] }), 1, "a revoked package");
  }
  for (const severity of ["MALWARE", "UNKNOWN"]) {
    const index = findings(severity);
    assert.equal(carriedFindings(inventory, index).size, 0);
    assert.equal(blocked(inventory, index, new Set(["@scope/lib " + id])), 1, severity + " always blocks");
  }
  assert.throws(() => requireSafe(inventory, index), { reasonClass: "dependency_risk" });
  requireSafe(inventory, index, undefined, carriedFindings(inventory, index));
});

test("a security override replaces the affected version and requires the fix without downgrading newer releases", async () => {
  const bad = "cross-spawn@7.0.6", fix = "cross-spawn@7.1.2", newer = "cross-spawn@7.1.3";
  const overrides = [{ selector: bad, version: "7.1.2", advisories: ["GHSA-ghv9-86vm-4v8m"] }];
  const upstream = lockfile([bad, pkg]);
  const expected = expectedPackages(upstream, overrides);
  assert.equal(expected.has(bad), false);
  assert.equal(expected.get(fix), null);
  assert.equal(expected.get(pkg), integrity);
  assert.throws(() => validateInventory([...inventory, [bad, integrity]], expected), /inventory mismatch/);
  validateInventory([...inventory, [fix, integrity]], expected);
  assert.equal(expectedPackages(lockfile([fix]), overrides).get(fix), integrity);
  assert.deepEqual([...expectedPackages(lockfile([newer]), overrides)], [[newer, integrity]]);
  await assert.rejects(checkResolution(lockfile([fix]), upstream, { overrides }), /security overrides didn't take/);
});

test("stage-only malware stops the frozen install", async (t) => {
  const stage = fakeStage();
  t.after(() => fs.rmSync(stage.root, { recursive: true }));
  fs.writeFileSync(path.join(stage.root, "advisories.gz"), gzipSync(JSON.stringify([["is-number", [["MAL-1", "MALWARE"]]]])));
  await assert.rejects(stage.install(), { reasonClass: "dependency_risk" });
  assert.deepEqual(stage.calls(), ["install --prod --lockfile-only --ignore-scripts"]);
});

test("the staged install knows the installed build's findings, and still refuses malware", async (t) => {
  for (const [severity, passes] of [["HIGH", true], ["MALWARE", false]]) {
    const stage = fakeStage();
    t.after(() => fs.rmSync(stage.root, { recursive: true }));
    fs.writeFileSync(path.join(stage.root, "advisories.gz"), gzipSync(JSON.stringify([["is-number", [["GHSA-1", severity]]]])));
    stage.env.BLACKSAND_T3_KNOWN_FINDINGS = JSON.stringify(["is-number GHSA-1"]);
    if (passes) await stage.install();
    else await assert.rejects(stage.install(), { reasonClass: "dependency_risk" });
  }
});

test("staging cannot restore an already repaired moderate version", async t => {
  const stage = fakeStage();
  t.after(() => fs.rmSync(stage.root, { recursive: true }));
  stage.env.BLACKSAND_T3_REPAIRED = JSON.stringify(["is-number@7.0.0"]);
  await assert.rejects(stage.install(), /reappeared in staging/);
  assert.deepEqual(stage.calls(), ["install --prod --lockfile-only --ignore-scripts"]);
});

test("an untrusted inventory cannot omit, duplicate or substitute packages, or change after staging", t => {
  for (const rows of [null, [], [...inventory, ...inventory], [[pkg, "sha512-YQ=="]], [["other@1.0.1", integrity]]]) {
    assert.throws(() => validateInventory(rows, inventory));
  }
  const dir = scratch("receipt");
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const stagedPath = path.join(dir, "app");
  fs.mkdirSync(stagedPath);
  fs.writeFileSync(path.join(stagedPath, "file"), "checked");
  const pending = { sha, blacksand: sha, inventory, checkedAt: date(), policyDigest: "c".repeat(64), artifactDigest: hashArtifact(stagedPath) };
  const receipt = writeActivationReceipt(path.join(dir, "receipt"), pending);
  const check = (change) => verifyActivationReceipt(receipt, { pending: { ...pending, ...change }, stagedPath, blacksand: sha });
  assert.ok(check({}).ok);
  assert.equal(check({ inventory: [] }).ok, false);
  assert.equal(check({ checkedAt: date(day) }).ok, false);
  assert.equal(check({ repairOf: date() }).ok, false);
});

// Single, uncompressed member with a central directory, no paths extracted.
function archive(item) {
  const raw = Buffer.from(JSON.stringify(item));
  const local = Buffer.alloc(30), directory = Buffer.alloc(46), end = Buffer.alloc(22);
  local.writeUInt32LE(0x04034b50);
  directory.writeUInt32LE(0x02014b50);
  directory.writeUInt32LE(crc32(raw), 16);
  directory.writeUInt32LE(raw.length, 20);
  directory.writeUInt32LE(raw.length, 24);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt32LE(46, 12);
  end.writeUInt32LE(raw.length + 30, 16);
  return Buffer.concat([local, raw, directory, end]);
}

test("a conditional 412 discards every chunk, drains the old workers and retries only once", async t => {
  const dir = scratch("rotation"), file = path.join(dir, "feed");
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const chunk = 8 << 20;
  const next = { ...entry, id: "MAL-2", modified: date(1000) };
  // Pad the gap before the central directory to exercise real range requests.
  const member = archive(next);
  const zip = Buffer.concat([member.subarray(0, -68), Buffer.alloc(chunk), member.subarray(-68)]);
  zip.writeUInt32LE(zip.length - 68, zip.length - 6);
  for (const mode of ["success", "twice", "mismatch", "parallel error"]) {
    let generation = 0, pending = 0;
    const get = async (url, { headers }) => {
      if (url.endsWith(".csv")) {
        assert.equal(pending, 0);
        const item = ++generation === 1 ? { ...entry, modified: next.modified } : next;
        return item.modified + "," + item.id + "\n";
      }
      assert.ok(url.endsWith("/all.zip"));
      const tag = "export-" + generation;
      const start = Number(headers.Range.match(/^bytes=(\d+)-/)[1]);
      assert.equal(headers["If-Match"], start ? tag : undefined);
      const size = generation === 1 ? 2 * chunk + 1 : zip.length;
      if (start === chunk && (generation === 1 || mode === "twice")) throw new HttpError("changed", { status: 412 });
      if (start === 2 * chunk) {
        pending++;
        await new Promise(resolve => setImmediate(resolve));
        pending--;
      }
      const end = Math.min(start + chunk, size);
      const mismatch = start && (mode === "mismatch" && generation === 2 || mode === "parallel error");
      return {
        body: generation === 1 ? Buffer.alloc(end - start) : zip.subarray(start, end), status: 206,
        headers: new Headers({ etag: mismatch ? "wrong" : tag, "content-range": "bytes " + start + "-" + (end - 1) + "/" + size }),
      };
    };
    const before = fs.existsSync(file) && fs.readFileSync(file);
    const run = refreshFeed(file, { get, now: now + 1000, minNames: 1, force: true });
    if (mode === "success") {
      assert.equal((await run).index.get("@scope/lib")[0][0], next.id);
    } else {
      await assert.rejects(run, mode === "twice" ? /changed twice/ : /Inconsistent OSV archive/);
      assert.deepEqual(fs.readFileSync(file), before);
    }
    assert.equal(generation, mode === "parallel error" ? 1 : 2);
  }
});

test("refresh reconciles a lagging archive, tied changes and withdrawals, never promotes partial or stale data", async t => {
  const dir = scratch("feed"), file = path.join(dir, "feed");
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const zip = archive(entry);
  const mal = { ...entry, id: "MAL-1" };
  let record = mal, calls = 0;
  const get = async (url) => {
    calls++;
    assert.ok(!url.includes("scope"));
    if (url.endsWith("all.zip")) return { body: zip, status: 206, headers: new Headers({ etag: "one", "content-range": "bytes 0-" + (zip.length - 1) + "/" + zip.length }) };
    if (url.endsWith(".csv")) return record.modified + ",MAL-1\r\n" + date() + "," + id + "\n";
    assert.ok(url.endsWith("/MAL-1.json"));
    return record;
  };
  const run = (delta = 0) => refreshFeed(file, { get, now: now + delta, minNames: 1 });
  assert.equal(assess(inventory, (await run()).index).blocked.length, 2);
  assert.equal(calls, 3);
  await run(1);
  assert.equal(calls, 3);
  record = { ...mal, modified: date(3600000), withdrawn: date() };
  assert.equal(assess(inventory, (await run(3600000)).index).blocked.length, 1);
  assert.equal(calls, 5);
  record = mal;
  await assert.rejects(run(7200000), /inconsistent/);
  record = { ...mal, modified: date(7200000), id: "wrong" };
  await assert.rejects(run(7200000), /Inconsistent/);
  assert.equal(loadFeed(file, now + 7200000).checkedAt, now + 3600000);
  assert.throws(() => loadFeed(file, now + 3600000 + MAX_AGE), /stale/);
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("MAL-1", "MAL-2"));
  assert.throws(() => loadFeed(file, now + 7200000), /unavailable/);
  zip[35] ^= 1;
  assert.throws(() => [...records(zip)], /Damaged/);
});

test("every install and rollback shares the inventory now installed, and an older record without one clears it", () => {
  const cli = fs.readFileSync(new URL("../bin/t3", import.meta.url), "utf8");
  const files = new Map();
  const ctx = vm.createContext({
    CURRENT: "current", PREVIOUS: "previous", PENDING: "pending", RECEIPT: "receipt", INSTALLED: "installed", platform: { pendingPath: "app" },
    writeJsonAtomic: (file, value) => files.set(file, value), readJson: (file, fallback) => files.get(file) ?? fallback, fs: { rmSync: (file) => files.delete(file) },
  });
  vm.runInContext(cli.slice(cli.indexOf("function commitRecords("), cli.indexOf("function install(dir")) +
    cli.slice(cli.indexOf("const installedInventory ="), cli.indexOf("/** Findings the installed build already has")) + "globalThis.shared = () => installedInventory({});", ctx);
  const newer = { sha, inventory }, older = { sha: "b".repeat(40), inventory: [["older@1.0.0", integrity]] };
  ctx.commitRecords({ current: newer, previous: older, clearPending: true });
  assert.deepEqual(ctx.shared(), inventory);
  ctx.commitRecords({ current: older, previous: newer, clearPending: false });
  assert.deepEqual(ctx.shared(), older.inventory, "rolled back");
  ctx.commitRecords({ current: { sha }, previous: older, clearPending: false });
  assert.equal(ctx.shared(), undefined);
});

test("an unchanged installed SHA is reassessed, a staged copy is refused, and a withdrawal clears the warning", async () => {
  const cli = fs.readFileSync(new URL("../bin/t3", import.meta.url), "utf8");
  let report, shared, installed = {}, alerts = 0;
  const current = { sha, inventory, checkedAt: date() };
  const ctx = vm.createContext({
    PROTECTION: "", INSTALLED: "installed", CURRENT: "current", policy: rules, carriedFindings, DRIFT_SCHEMA: "test", channelOfRef: () => "nightly",
    checkRelease, assess, requireSafe, fresh, validateInventory, reviewExpired,
    readJson: (file) => file === "current" ? installed : file === "installed" ? shared : report,
    writeJsonAtomic: (file, value) => { if (file === "installed") shared = value; else report = value; },
    log() {}, platform: { notify: () => alerts++ }, banners, feed: { checkedAt: Date.now(), index: new Map() },
    onlineFeed: () => ctx.feed,
  });
  vm.runInContext(cli.slice(cli.indexOf("async function monitorInstalled("), cli.indexOf("async function buildUpstream(")), ctx);
  await ctx.monitorInstalled(current);
  assert.equal(ctx.installedRisk(current), null);
  ctx.checkStaged(current);
  ctx.feed.index = index;
  await ctx.monitorInstalled(current);
  await ctx.monitorInstalled(current);
  assert.equal(alerts, 1);
  assert.equal(ctx.installedRisk(current).reasonClass, "installed_risk");
  // An update may keep a finding the installed build has, never bring one; a first install has none.
  installed = current;
  ctx.checkStaged(current);
  installed = { sha, inventory: [["@scope/lib@1.0.0", integrity]] };
  assert.throws(() => ctx.checkStaged(current), { reasonClass: "dependency_risk" });
  installed = {};
  assert.throws(() => ctx.checkStaged(current), { reasonClass: "dependency_risk" });
  ctx.checkStaged({ ...current, known: ["@scope/lib " + id] });
  ctx.feed.index = new Map();
  await ctx.monitorInstalled(current);
  assert.equal(ctx.installedRisk(current), null);
  ctx.checkStaged(current);
});
