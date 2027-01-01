// The owner chooses exact registry bytes. The isolated builder still checks
// pnpm's actual resolution before installation, including any new dependencies.
import { dependencyAgeGate, lockIdentities, npmMeta, pool, registryIntegrity } from "./gates.mjs";
import { explainDependencies } from "./explain.mjs";
import { parseLockfile, reachablePackages, splitPackage, usedByApp, withoutPeers } from "./lockfile.mjs";
import { assess, matches, policy, requireSafe, succeeds } from "./protection.mjs";
import { verifyProvenance } from "./provenance.mjs";
import { expectedPackages, serverTarPin } from "./resolution.mjs";
import { compareVersions, lineOf, parseVersion, satisfies } from "./semver.mjs";

// Preserve one shortest path for reporting, but check every incoming edge.
function graph(lock) {
  const paths = new Map(), parents = new Map();
  for (const [root, deps] of lock.importers) {
    for (const key of deps.values()) if (key && !paths.has(key)) paths.set(key, root.slice(root.indexOf("/") + 1));
  }
  for (const [key, path] of paths) {
    for (const dep of lock.deps.get(key)) if (!paths.has(dep)) paths.set(dep, path + " → " + withoutPeers(key));
  }
  const chains = new Map();
  for (const [parent, deps] of lock.edges) {
    const pkg = withoutPeers(parent);
    if (paths.has(parent) && !chains.has(pkg)) chains.set(pkg, paths.get(parent) + " → " + pkg);
    for (const [field, value] of deps) {
      const target = withoutPeers(value);
      if (!parents.has(target)) parents.set(target, []);
      parents.get(target).push([pkg, field.slice(field.indexOf(" ") + 1)]);
    }
  }
  return { chains, parents };
}

const stable = version => /^\d+\.\d+\.\d+$/.test(version) && parseVersion(version);
const accepts = (range, version) => {
  try { return typeof range === "string" && Boolean(range.trim()) && satisfies(version, range); }
  catch { return false; }
};

/**
 * Versions pnpm may drop when it resolves again for a repair: it installs a missing peer
 * itself, and uses a version already in the graph when that satisfies the range. So every
 * use of such a version is a registry package's peer range, which another expected version
 * of the same package satisfies. A direct, regular or optional dependency is never one.
 */
async function mergeablePeers({ lock, parents, versions, expected, replaced, manifest }) {
  // The lockfile names a package's peers in its key, so a use its parent's key doesn't name is
  // an ordinary one. That rules out nearly every version without asking the registry.
  const ordinary = new Set();
  for (const [parent, deps] of lock.edges) {
    const peers = parent.slice(withoutPeers(parent).length);
    const shortened = peers && !peers.includes("@"); // pnpm hashes a long list
    for (const key of deps.values()) {
      const pkg = withoutPeers(key);
      if (!shortened && !peers.includes(`(${splitPackage(pkg).name}@`)) ordinary.add(pkg);
    }
  }
  const merged = new Set();
  for (const [name, all] of versions) {
    if (all.length < 2) continue;
    for (const version of all) {
      const pkg = name + "@" + version;
      const uses = parents.get(pkg) ?? [];
      if (!uses.length || ordinary.has(pkg) || replaced.has(pkg) || lock.constraints.has(pkg) || lock.patched.has(pkg) || lock.patched.has(name)) continue;
      const others = all.filter(other => other !== version && expected.has(name + "@" + other) && !merged.has(name + "@" + other));
      let mergeable = others.length > 0;
      for (const [parent, field] of uses) {
        if (!mergeable) break;
        const info = field === name ? await manifest(parent) : null;
        const range = info?.peerDependencies?.[name];
        mergeable = Boolean(range) && !info.dependencies?.[name] && !info.optionalDependencies?.[name] && others.some(other => accepts(range, other));
      }
      if (mergeable) merged.add(pkg);
    }
  }
  return merged;
}

// A later advisory can affect a previous repair, absent from the original lock.
export function improvesInstalled(flagged, { expected, repairs }, locked) {
  return [...flagged].some(pkg => {
    if (expected.has(pkg)) return false;
    const { name, version } = splitPackage(pkg);
    return locked.has(pkg) || repairs.some(fix => splitPackage(fix.selector).name === name &&
      lineOf(fix.version) === lineOf(version) && compareVersions(fix.version, version) > 0);
  });
}

export async function planRepairs(text, index, { meta = npmMeta, now = Date.now(), log = () => {}, opportunistic = false, only = null, known = new Set(), compared = false, provenance = verifyProvenance } = {}) {
  const lock = parseLockfile(text);
  const locked = lockIdentities(lock);
  const expected = expectedPackages(lock);
  const { repairable, blocked } = assess(expected, index, policy, now, known);
  if (opportunistic) {
    for (const pkg of expected.keys()) {
      if (matches(pkg, index).some(([, level]) => ["LOW", "NEGLIGIBLE"].includes(level))) repairable.add(pkg);
    }
  }
  if (!repairable.size && !blocked.length) return { repairs: [], expected };
  const { chains, parents } = graph(lock);
  const targets = [...repairable].filter(pkg => (!only || only.has(pkg)) && locked.has(pkg) && !policy.revokedPackages.includes(pkg) &&
    !matches(pkg, index).some(([, level]) => ["MALWARE", "UNKNOWN"].includes(level)));

  const versions = new Map();
  for (const pkg of locked.keys()) {
    const { name, version } = splitPackage(pkg);
    if (!versions.has(name)) versions.set(name, []);
    versions.get(name).push(version);
  }
  // A locked version's registry manifest, only if it describes the locked bytes.
  const manifest = async pkg => {
    const { name, version } = splitPackage(pkg);
    if (!locked.has(pkg)) return;
    const info = (await meta(name))?.versions?.[version];
    if (info && registryIntegrity(info.dist) === locked.get(pkg)) return info;
  };
  const proposals = await pool(targets, 6, async selector => {
    const { name, version: old } = splitPackage(selector);
    if (!stable(old) || !chains.has(selector) || old.startsWith("0.0.") || lock.patched.has(selector) || lock.patched.has(name)) return;
    const serverTar = !only && selector === "tar@7.5.22" && serverTarPin(lock, selector);
    const ranges = serverTar ? [] : [...(lock.constraints.get(selector) ?? [])];
    if (ranges.some(range => range === old || range === "=" + old)) return;
    const incoming = parents.get(selector) ?? [];
    try {
      const original = await manifest(selector);
      if (!original?._npmUser?.name || !original.repository) return;
      const pack = await meta(name);
      const findings = matches(selector, index);
      const required = findings.some(([, level]) => level === "HIGH" || level === "CRITICAL");
      const previous = new Set(findings.map(([id]) => id));
      // A reviewed major is a last resort for a specific transitive edge set.
      // The sole direct pin has its own mandatory manifest and source edits.
      const review = !only && !ranges.length && policy.reviews.find(r => r.scope === "migration" &&
        r.source === selector && r.sourceIntegrity === locked.get(selector) && Date.parse(r.expires) > now);
      if (serverTar && (!review || !incoming.length)) return;
      const migration = review && splitPackage(review.pkg).version;
      // Once an advisory covers the reviewed version, a later release of it may stand in.
      const successor = v => Boolean(review) && succeeds(review, name + "@" + v) && Boolean(matches(review.pkg, index).length);
      // A low finding the old version has too is no reason to keep the old version's high ones.
      const carried = (v, [id, level]) => ["LOW", "NEGLIGIBLE"].includes(level) && previous.has(id);
      const candidates = Object.keys(pack.versions).filter(v => stable(v) && (lineOf(v) === lineOf(old) || v === migration || successor(v)) &&
        compareVersions(v, old) > 0 && !pack.versions[v].deprecated && ranges.every(range => accepts(range, v)) &&
        !policy.revokedPackages.includes(name + "@" + v) &&
        matches(name + "@" + v, index).every(([id, level]) => !successor(v) && ["LOW", "NEGLIGIBLE"].includes(level) &&
          (required || !previous.has(id))));
      if (!candidates.length) return;
      const parents = {};
      for (const [parent, field] of incoming) {
        if (field !== name) return;
        const info = await manifest(parent);
        const constraints = [info?.optionalDependencies?.[name] ?? info?.dependencies?.[name], info?.peerDependencies?.[name]].filter(Boolean);
        if (!constraints.length) return;
        const approved = review && review.parents[parent];
        if (approved && locked.get(parent) === approved.integrity && constraints.length === 1 &&
            info.dependencies?.[name] === approved.range && !info.peerDependencies?.[name] &&
            !lock.patched.has(splitPackage(parent).name) && lock.patched.get(parent) === approved.existingPatch) {
          parents[parent] = approved;
        }
        ranges.push(...constraints);
      }
      if (!ranges.length) return;
      // The smallest step that leaves nothing behind comes first, then one that only carries a low finding.
      const leaves = v => Number(matches(name + "@" + v, index).some(finding => carried(v, finding)));
      for (const version of candidates.sort((a, b) => leaves(a) - leaves(b) || compareVersions(a, b))) {
        const later = version !== migration && successor(version);
        const migrating = version === migration || later;
        if (serverTar && !migrating) continue;
        if (migrating ? !incoming.every(([parent]) => parents[parent]) : !ranges.every(range => accepts(range, version))) continue;
        const pkg = name + "@" + version;
        const fix = pack.versions[version];
        // An optional fix must not require an unrelated dependency upgrade.
        if (!required && Object.entries({ ...fix.dependencies, ...fix.optionalDependencies }).some(([dep, range]) =>
          !versions.get(dep)?.some(v => accepts(range, v)))) continue;
        if (Object.entries(fix.peerDependencies ?? {}).some(([peer, range]) =>
          original.peerDependencies?.[peer] !== range || (original.peerDependenciesMeta?.[peer]?.optional &&
            !fix.peerDependenciesMeta?.[peer]?.optional))) continue;
        if (["preinstall", "install", "postinstall"].some(hook => fix.scripts?.[hook] && !original.scripts?.[hook])) continue;
        const integrity = registryIntegrity(fix.dist);
        if (!/^sha(256|384|512)-/.test(integrity) || (locked.has(pkg) && locked.get(pkg) !== integrity)) continue;
        if (migrating && (locked.has(pkg) || (!later && integrity !== review.integrity))) continue;
        const commit = later ? fix.gitHead : review?.commit;
        const gate = await dependencyAgeGate(new Map([[selector, locked.get(selector)]]), new Map([[pkg, integrity]]),
          { meta, now, migrations: migrating ? [{ source: selector, pkg, integrity, commit }] : [] });
        if (!gate.ok) continue;
        if (later) {
          try {
            await provenance({ pkg, integrity, repository: review.repository, workflow: review.workflow, commit });
          } catch (error) {
            log(`${pkg} can't stand in for the reviewed ${review.pkg}: ${error.message}`);
            continue;
          }
        }
        const left = matches(pkg, index).filter(finding => carried(version, finding)).map(([id]) => id);
        return { selector, version, integrity, ...(migrating && { parents }), ...(serverTar && { serverTar }),
          ...(later && { commit, successorOf: review.pkg }), ...(left.length && { carried: left }) };
      }
    } catch (error) {
      log("Could not verify a replacement for " + selector + ": " + error.message);
    }
  });

  const repairs = [];
  for (const fix of proposals) {
    if (!fix) continue;
    const { name } = splitPackage(fix.selector);
    const target = name + "@" + fix.version;
    expected.delete(fix.selector);
    expected.set(target, fix.integrity);
    repairs.push(fix);
    log("Proposed dependency repair: " + chains.get(fix.selector) + " → " + target);
  }
  try {
    requireSafe(expected, index, undefined, known);
  } catch (error) {
    const paths = targets.filter(pkg => expected.has(pkg) && assess([[pkg, expected.get(pkg)]], index, policy, now, known).blocked.length);
    const why = paths.map(pkg => chains.get(pkg) ?? pkg).slice(0, 10).join("; ");
    if (why) error.message = "No verified compatible fix for " + why + ". " + error.message;
    error.gates = { dependencies: "failed" };
    error.detail = explainDependencies(error.stops, { inApp: (pkg) => usedByApp(lock, pkg), compared });
    throw error;
  }
  // Only replaced nodes, peers pnpm can merge, and descendants exclusively below
  // them may disappear. Any survivor must still match its original bytes,
  // including shared children.
  const prunable = new Set();
  if (repairs.length) {
    const replaced = new Set(repairs.map(r => r.selector));
    const merged = await mergeablePeers({ lock, parents, versions, expected, replaced, manifest });
    const required = reachablePackages(lock, pkg => replaced.has(pkg) || merged.has(pkg));
    for (const fix of repairs) required.add(splitPackage(fix.selector).name + "@" + fix.version);
    for (const pkg of reachablePackages(lock)) if (!required.has(pkg) && !replaced.has(pkg)) prunable.add(pkg);
  }
  return { repairs, expected, prunable };
}
