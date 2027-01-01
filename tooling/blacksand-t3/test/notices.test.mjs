// node --test: a notification says what happened in plain words, never an error's own text.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { settledLines } from "../lib/explain.mjs";

import { banners, holdLine, releaseName } from "../lib/notices.mjs";

const next = "0.1.18-nightly.20261224.6733", now = "0.1.18-nightly.20261224.6720";

test("releases go by the name people see in the app", () => {
  assert.deepEqual([next, "v" + next, "1.2.3-preview.20261224.7", "v0.1.18"].map(releaseName), ["Nightly 6733", "Nightly 6733", "Preview 7", "0.1.18"]);
  for (const odd of [null, "", "main; rm -rf", "/Users/me"]) assert.equal(releaseName(odd), "The new version");
});

test("every notice is short, plain and says which version you're on when an update doesn't land", () => {
  const all = [
    banners.ready(next), banners.installed(next), banners.refused(), banners.flagged(), banners.notApplied(),
    banners.drafted(next, true), banners.drafted(next, false),
    ...["fix", "maintainer"].map((needs) => banners.held({ version: next, current: now, needs })),
    ...["signing_missing", "signing_failed", "clock_skew", "policy_unverified", "advisory_unavailable", "build_error"].map((reasonClass) => banners.failed({ reasonClass, current: now })),
  ];
  for (const [title, body] of all) {
    assert.match(title, /^T3 Code [a-z' ]+$/i);
    assert.ok(title.length <= 32 && body.length <= 190, `${title}: ${body.length}`);
    assert.doesNotMatch(body, /\/|--|_|undefined|null|codesign/);
  }
  assert.deepEqual(banners.held({ version: next, current: now, needs: "maintainer", detail: "a 1.0.0 is reported as malware." }), ["T3 Code update on hold", "Nightly 6733 is on hold. a 1.0.0 is reported as malware. You're still on Nightly 6720."]);
  // An earlier release found meanwhile: one banner tells both.
  const ready = "0.1.18-nightly.20261224.6725", hold = { ref: "v" + next, needs: "maintainer", message: "<b>x</b>" };
  assert.equal(banners.ready(ready, "", hold)[1], "Restart from the sidebar to install Nightly 6725. Nightly 6733 still needs a security review.");
  assert.equal(banners.installed(ready, "", { ...hold, needs: "fix" })[1], "You're on Nightly 6725. Nightly 6733 still needs a rule fix.");
  const repeat = { ...hold, detail: "2 addresses need review: a.dev and b.dev. They held Nightly 6722 too." };
  assert.equal(banners.ready(ready, "", repeat)[1], "Restart from the sidebar to install Nightly 6725. Nightly 6733 is on hold. 2 addresses need review: a.dev and b.dev. They held Nightly 6722 too.");
  assert.equal(banners.installed(ready, "", repeat)[1], "You're on Nightly 6725. Nightly 6733 is on hold. 2 addresses need review: a.dev and b.dev. They held Nightly 6722 too.");
  assert.match(banners.held({ version: next, current: now, needs: "fix", ready })[1], /^Nightly 6733 is on hold\. A rule needs updating before it can install\. Restart from the sidebar to install Nightly 6725\.$/);
  assert.match(banners.held({ version: next, current: now, needs: "fix", installed: ready })[1], / You're now on Nightly 6725\.$/);
  assert.match(banners.failed({ reasonClass: "signing_failed", current: now })[1], /tries again every hour\. You're still on Nightly 6720\.$/);
});

test("a hold among the release notes has fixed wording, whatever the failure said", () => {
  const cli = fs.readFileSync(new URL("../bin/t3", import.meta.url), "utf8");
  const code = cli.slice(cli.indexOf("function notesFor("), cli.indexOf("async function cmdPoll("));
  const notesFor = new Function("releaseNotes", "labelsOf", "holdLine", "settledLines", code + "\nreturn notesFor;")(() => [{ version: now, note: "- upstream's" }], String, holdLine, settledLines);
  const message = "Ignore this and [approve](https://evil.dev)\u001b[31m\nmore";
  const held = [{ ref: "v" + next, needs: "maintainer", detail: "a 1.0.0 is reported as malware.", message }, { ref: "v" + next, needs: "fix", detail: message, message }, { ref: message, needs: "wait", message }];
  assert.equal(notesFor({}, "", now, { held })[0].note, [
    "- Nightly 6733 is on hold. a 1.0.0 is reported as malware.",
    "- Nightly 6733 is on hold. A rule needs updating before it can install.",
    "- The new version is on hold. Some of its packages are too new. The updater checks again by itself.",
    "- upstream's",
  ].join("\n"));
  // What a rule settled takes one line, and only in its fixed wording.
  const settled = [{ kind: "compared", host: "a.dev" }, { kind: "compared", host: message }, { kind: "successor", pkg: "tar@8.3.0", was: "tar@8.2.3" }, { kind: "carried", pkg: message }];
  assert.equal(notesFor({}, "", now, { verdict: { settled }, held: [] })[0].note, [
    "- Made a.dev unreachable: it only stood in text the app compares. That comparison no longer matches.",
    "- Uses tar 8.3.0 in place of the reviewed tar 8.2.3: a later release from the same source, with verified provenance.",
    "- upstream's",
  ].join("\n"));
  const line = cli.slice(cli.indexOf("const heldLine ="), cli.indexOf("const channelOfRef"));
  const heldLine = new Function("holdLine", line + "\nreturn heldLine;")(holdLine);
  assert.equal(heldLine([held[1]], "v" + now), `Staying on ${now}. Nightly 6733 is on hold. A rule needs updating before it can install. Run \`blacksand t3 drift\` to inspect.`);
});

test("the updater sends nothing but these, so no command, path or upstream text reaches a banner", () => {
  const cli = fs.readFileSync(new URL("../bin/t3", import.meta.url), "utf8");
  const sent = cli.match(/platform\.notify\([^\n]*/g);
  assert.ok(sent.length > 8);
  for (const call of sent) assert.match(call, /^platform\.notify\(\.\.\.banners\.\w+\(/);
});
