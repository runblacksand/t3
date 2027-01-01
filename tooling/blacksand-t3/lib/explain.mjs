// One plain sentence or two about why a release is held, for the app's popover. Built only
// from fixed wording and names that match the patterns below, so no text an advisory, a
// package or upstream wrote can reach it.

const PACKAGE = /^((?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*)@(\d[0-9A-Za-z.+-]*)$/;
export const HOST = /^[a-z0-9](?:[a-z0-9.:-]*[a-z0-9])?$/;
/** What the app accepts as a detail: printable ASCII, short (lib/files/BlacksandUpdater.ts has the same). */
export const DETAIL = /^[\x20-\x7e]{1,400}$/;

const named = (pkg) => {
  const match = typeof pkg === "string" && pkg.length <= 100 ? PACKAGE.exec(pkg) : null;
  return match ? `${match[1]} ${match[2]}` : "A package";
};
const more = (count, one, many) => (count > 0 ? ` ${count} more ${count === 1 ? one : many}.` : "");
const checked = (text) => (DETAIL.test(text) ? text : null);
const RANK = ["REVOKED", "MALWARE", "CRITICAL", "HIGH"];

/**
 * Why dependencies hold a release. `stops`: [{ pkg, severity }]. `inApp(pkg)`: whether the app
 * is known to use it. `compared`: the installed build was checked for the
 * same flaws, so a high or critical one here is new to it.
 */
export function explainDependencies(stops, { inApp = () => false, compared = false } = {}) {
  if (!stops?.length) return null;
  const rank = ({ severity }) => (RANK.includes(severity) ? RANK.indexOf(severity) : RANK.length);
  const [first] = [...stops].sort((a, b) => rank(a) - rank(b));
  const what = {
    REVOKED: "was blocked by this project's maintainer.",
    MALWARE: "is reported as malware.",
    CRITICAL: "has a known flaw that could compromise your computer.",
    HIGH: "has a known flaw that could compromise your computer.",
  }[first.severity] ?? "has a reported flaw nobody has rated, so it's treated as dangerous.";
  const where = inApp(first.pkg) ? " It's part of the app." : "";
  const flaw = first.severity === "HIGH" || first.severity === "CRITICAL";
  const fix = flaw ? " No compatible fix was found." : "";
  const others = new Set(stops.map(({ pkg }) => pkg)).size - 1;
  return checked(named(first.pkg) + " " + what + where + fix + (flaw && compared ? " The version you're running doesn't have it." : "") +
    more(others, "package is flagged", "packages are flagged"));
}

export function explainHosts(hosts) {
  if (!hosts?.length) return null;
  const all = [...new Set(hosts.map(({ host }) => String(host ?? "")))];
  const names = all.filter((host) => host.length <= 60 && HOST.test(host)).slice(0, 3);
  const listed = names.join(", ").replace(/, ([^,]+)$/, " and $1");
  const which = !names.length ? "" : names.length < all.length ? `, including ${listed}` : `: ${listed}`;
  return checked(`${all.length} ${all.length === 1 ? "address needs" : "addresses need"} review${which}.`);
}

/**
 * One line for the update notes per thing that would have held the release and was settled by rule:
 * { kind: "compared", host }, { kind: "successor", pkg, was } or { kind: "carried", pkg }.
 * Anything that isn't exactly one of these says nothing.
 */
export function settledLines(settled) {
  const lines = (Array.isArray(settled) ? settled : []).slice(0, 20).map((entry) => {
    const { kind, host, pkg, was } = entry ?? {};
    const exact = (value) => typeof value === "string" && value.length <= 100 && PACKAGE.test(value);
    if (kind === "compared" && typeof host === "string" && host.length <= 60 && HOST.test(host)) {
      return `Made ${host} unreachable: it only stood in text the app compares. That comparison no longer matches.`;
    }
    if (kind === "successor" && exact(pkg) && exact(was)) return `Uses ${named(pkg)} in place of the reviewed ${named(was)}: a later release from the same source, with verified provenance.`;
    if (kind === "carried" && exact(pkg)) return `${named(pkg)} fixes more serious flaws, and still has a low-severity one the version before it has too.`;
    return null;
  });
  return [...new Set(lines.filter((line) => line && checked(line)))];
}

/** What a repair plan (lib/repairs.mjs) settled, for settledLines. */
export const settledRepairs = (repairs = []) => repairs.flatMap(({ selector, version, successorOf, carried }) => {
  const pkg = `${selector.slice(0, selector.lastIndexOf("@"))}@${version}`;
  return [...(successorOf ? [{ kind: "successor", pkg, was: successorOf }] : []), ...(carried?.length ? [{ kind: "carried", pkg }] : [])];
});

/** `gate`: a failed dependencyAgeGate result. */
export function explainGate({ substituted = [], unknown = [], advisories = [] }) {
  if (substituted.length) return checked(`${named(substituted[0].pkg)} doesn't match the contents recorded for that version.` + more(substituted.length - 1, "package doesn't match", "packages don't match"));
  if (unknown.length) return checked(`npm doesn't say when ${named(unknown[0]).replace(/^A /, "a ")} was published.` + more(unknown.length - 1, "package has no date", "packages have no date"));
  if (advisories.length) return checked(`${named(advisories[0].pkg)} comes from a different publisher or repository than the version you have.` + more(advisories.length - 1, "package changed too", "packages changed too"));
  return null;
}
