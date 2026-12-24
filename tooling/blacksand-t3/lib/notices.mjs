// What the updater's notifications say: what happened, and what it means for you, in fixed
// wording. An error's own text goes to the log. It can hold commands and paths, which tell
// nobody anything in a banner, or text from upstream.

/** "Nightly 6733" for 0.1.18-nightly.20261224.6733; any other version or tag as it is, without a leading v. */
export function releaseName(version) {
  const text = String(version ?? "").replace(/^v/, "");
  const [, channel, number] = /-(nightly|preview)\.\d{8}\.(\d+)$/.exec(text) ?? [];
  if (channel) return `${channel[0].toUpperCase()}${channel.slice(1)} ${number}`;
  return /^\d+\.\d+\.\d+$/.test(text) ? text : "The new version";
}

const STATUS = "Run `blacksand t3 status` for details.";
const FAILED = {
  signing_missing: `This Mac has no signing certificate. ${STATUS}`,
  signing_failed: "macOS couldn't sign the app just now. It tries again every hour.",
  clock_skew: "This computer's clock is wrong, and update checks need the right time. Turn on automatic time.",
  policy_unverified: `The update's signature couldn't be verified. ${STATUS}`,
  advisory_unavailable: "The security advisories couldn't be loaded. It tries again every hour.",
};
const staying = (current) => (current ? ` You're still on ${releaseName(current)}.` : "");

export const banners = {
  ready: (version, leftOut = "") => ["T3 Code update ready", `${releaseName(version)} is ready. Restart from the update button in the sidebar.${leftOut}`],
  installed: (version, leftOut = "") => ["T3 Code updated", `You're on ${releaseName(version)}.${leftOut}`],
  /** `detail`: our own sentence about the hold (lib/explain.mjs), when there is one. */
  held: ({ version, current, needs, detail }) => ["T3 Code update on hold",
    `${detail ?? (needs === "fix" ? `${releaseName(version)} changed code this project removes, so it needs a fix first.` : `${releaseName(version)} needs a security review first.`)}${staying(current)}`],
  failed: ({ reasonClass, current }) => ["T3 Code didn't update", `${FAILED[reasonClass] ?? `Something went wrong. ${STATUS}`}${staying(current)}`],
  refused: () => ["T3 Code updates paused", `The updater was offered changes the maintainer didn't sign, so it took nothing. ${STATUS}`],
  flagged: () => ["T3 Code security check", "A security check flagged the version you're running. Check for updates in the sidebar."],
  baseline: (version, held) => ["T3 Code installed", `You're on ${releaseName(version)}. ${releaseName(held)} is on hold and installs by itself once it passes.`],
  notApplied: () => ["T3 Code didn't update", "The new version is still ready. Restart from the sidebar to try again."],
  drafted: (version, ready) => (ready
    ? ["T3 Code rule fix ready", `A fix for ${releaseName(version)} passed the checks and is ready for your review.`]
    : ["T3 Code needs a rule fix", `${releaseName(version)} is on hold, and no fix could be prepared. It needs you.`]),
};
