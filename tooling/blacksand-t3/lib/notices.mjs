// What the updater's notifications say: what happened, and what it means for you, in fixed
// wording. An error's own text goes to the log. It can hold commands and paths, which tell
// nobody anything in a banner, or text from upstream.

import { DETAIL } from "./explain.mjs";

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
const HOLDS = {
  fix: "A rule needs updating before it can install.",
  maintainer: "It needs a security review before it can install.",
  wait: "Some of its packages are too new. The updater checks again by itself.",
  retry: "A check couldn't finish. The updater tries again by itself.",
};
/** Why a release is held. `detail`: our own sentence about it (lib/explain.mjs), when there is one. Never an error's text. */
export const holdLine = ({ version, needs, detail }) =>
  `${releaseName(version)} is on hold. ${typeof detail === "string" && DETAIL.test(detail) ? detail : (HOLDS[needs] ?? "The updater needs your attention.")}`;
/** `hold`: a newer release's hold nobody was told about yet. */
const besides = (hold) => {
  if (!hold) return "";
  if (hold.detail) return ` ${holdLine({ version: hold.ref, needs: hold.needs, detail: hold.detail })}`;
  return ` ${releaseName(hold.ref)} still needs a ${hold.needs === "fix" ? "rule fix" : "security review"}.`;
};
const staying = (current) => (current ? ` You're still on ${releaseName(current)}.` : "");

export const banners = {
  ready: (version, leftOut = "", hold = null) => ["T3 Code update ready", `Restart from the sidebar to install ${releaseName(version)}.${besides(hold)}${leftOut}`],
  installed: (version, leftOut = "", hold = null) => ["T3 Code updated", `You're on ${releaseName(version)}.${besides(hold)}${leftOut}`],
  /** `ready` waits for a restart meanwhile; `installed` was just installed instead. */
  held: ({ version, current, needs, detail, ready = null, installed = null }) => ["T3 Code update on hold",
    `${holdLine({ version, needs, detail })}${ready ? ` Restart from the sidebar to install ${releaseName(ready)}.` : installed ? ` You're now on ${releaseName(installed)}.` : staying(current)}`],
  failed: ({ reasonClass, current }) => ["T3 Code didn't update", `${FAILED[reasonClass] ?? `Something went wrong. ${STATUS}`}${staying(current)}`],
  refused: () => ["T3 Code updates paused", `The updater was offered changes the maintainer didn't sign, so it took nothing. ${STATUS}`],
  flagged: () => ["T3 Code security check", "A security check flagged the version you're running. Check for updates in the sidebar."],
  notApplied: () => ["T3 Code didn't update", "The new version is still ready. Restart from the sidebar to try again."],
  drafted: (version, ready) => (ready
    ? ["T3 Code rule fix ready", `A fix for ${releaseName(version)} passed the checks and is ready for your review.`]
    : ["T3 Code needs a rule fix", `${releaseName(version)} is on hold, and no fix could be prepared. It needs you.`]),
};
