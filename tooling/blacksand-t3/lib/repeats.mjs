// Whether a release is held for exactly the addresses that held an earlier one, so the hold can
// say so. It compares names, not how the code uses them, which can change: a repeat is never a
// reason to skip a review or a notification. The history is read back from a file, so anything
// odd in it, or in a finding, means no comparison, never a wrong one or an error.

import { HOST } from "./explain.mjs";
import { releaseName } from "./notices.mjs";
import { isReleaseTag } from "./pin.mjs";
import { compareVersions, parseVersion } from "./semver.mjs";

const KEPT = 5;

const isHosts = (hosts) => Array.isArray(hosts) && hosts.length > 0 && hosts.length <= 50 &&
  hosts.every((host) => typeof host === "string" && host.length <= 253 && HOST.test(host));
const isVersion = (version) => typeof version === "string" && version.length <= 64 && isReleaseTag(`v${version}`) && parseVersion(version) !== null;
const track = (version) => /-(nightly|preview)\./.exec(version)?.[1];
const valid = (history) => (Array.isArray(history) ? history.filter((past) => isVersion(past?.version) && isHosts(past.hosts)) : []);

/** The distinct addresses in a finding ([{ host }]), sorted; null unless every one can be compared. */
export function comparableHosts(found) {
  const distinct = Array.isArray(found) ? [...new Set(found.map((entry) => entry?.host))] : null;
  return isHosts(distinct) ? distinct.sort() : null;
}

/**
 * " They held Nightly 6774 too.", naming the newest earlier release on the same track, or "".
 * Pass the history rememberHosts returned, which is what's kept, so a recheck says the same.
 */
export function repeatOf({ version, hosts }, history) {
  if (!isVersion(version) || !isHosts(hosts)) return "";
  const [before] = valid(history)
    .filter((past) => track(past.version) === track(version) && compareVersions(past.version, version) < 0)
    .filter((past) => past.hosts.length === hosts.length && past.hosts.every((host, i) => host === hosts[i]))
    .sort((a, b) => compareVersions(b.version, a.version));
  return before ? ` ${hosts.length === 1 ? "It" : "They"} held ${releaseName(before.version)} too.` : "";
}

/** `history` with this release's addresses, newest release first, keeping the last few. */
export function rememberHosts({ version, hosts }, history) {
  const past = valid(history).filter((entry) => entry.version !== version);
  const known = isVersion(version) && isHosts(hosts) ? [{ version, hosts }, ...past] : valid(history);
  return known.sort((a, b) => compareVersions(b.version, a.version)).slice(0, KEPT);
}
