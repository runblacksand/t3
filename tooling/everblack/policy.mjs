// Scanner metadata may escalate a finding, but never authorize an exception.
const levels = new Set(["CRITICAL", "HIGH", "MODERATE", "MEDIUM", "LOW", "NEGLIGIBLE", "MALWARE"]);
const notices = new Set(["MODERATE", "MEDIUM", "LOW", "NEGLIGIBLE", "CRASH-ONLY"]);

// A CVSS 3 or 4 vector that exposes and changes nothing, here or in a later system.
const harmless = {
  "CVSS:3": ["C:N", "I:N"],
  "CVSS:4": ["VC:N", "VI:N", "SC:N", "SI:N"],
};

/**
 * Whether every rating of an advisory says it can only stop or slow the program: no data
 * exposed, nothing changed. Any rating that says more, or that can't be read, means no, and
 * so does having none.
 */
export function crashOnly(ratings = []) {
  return Array.isArray(ratings) && ratings.length > 0 && ratings.every((rating) => {
    const [version, ...metrics] = String(rating?.score).split("/");
    const needed = harmless[version.split(".")[0]];
    return Boolean(needed) && needed.every((metric) => metrics.filter((m) => m.split(":")[0] === metric.split(":")[0]).join() === metric);
  });
}

/** `ratings`: the advisory's OSV `severity` list. A high or critical one that's crash-only is a notice. */
export function severityOf(id, level, cwes = [], ratings = []) {
  if (id.startsWith("MAL-") || cwes.includes("CWE-506")) return "MALWARE";
  const severity = String(level).toUpperCase();
  if (["HIGH", "CRITICAL"].includes(severity) && crashOnly(ratings)) return "CRASH-ONLY";
  return levels.has(severity) ? severity : "UNKNOWN";
}

export function repairable(severity) {
  return ["HIGH", "CRITICAL", "CRASH-ONLY", "MODERATE", "MEDIUM"].includes(severity);
}

export function blocks(severity, reviewed = false) {
  return !notices.has(severity) && !(reviewed && ["HIGH", "CRITICAL"].includes(severity));
}
