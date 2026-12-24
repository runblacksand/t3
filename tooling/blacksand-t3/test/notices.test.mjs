// node --test: a notification says what happened in plain words, never an error's own text.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";

import { banners, releaseName } from "../lib/notices.mjs";

const next = "0.1.18-nightly.20261224.6733", now = "0.1.18-nightly.20261224.6720";

test("releases go by the name people see in the app", () => {
  assert.deepEqual([next, "v" + next, "1.2.3-preview.20261224.7", "v0.1.18"].map(releaseName), ["Nightly 6733", "Nightly 6733", "Preview 7", "0.1.18"]);
  for (const odd of [null, "", "main; rm -rf", "/Users/me"]) assert.equal(releaseName(odd), "The new version");
});

test("every notice is short, plain and says which version you're on when an update doesn't land", () => {
  const all = [
    banners.ready(next), banners.installed(next), banners.refused(), banners.flagged(), banners.baseline(now, next), banners.notApplied(),
    banners.drafted(next, true), banners.drafted(next, false),
    ...["fix", "maintainer"].map((needs) => banners.held({ version: next, current: now, needs })),
    ...["signing_missing", "signing_failed", "clock_skew", "policy_unverified", "advisory_unavailable", "build_error"].map((reasonClass) => banners.failed({ reasonClass, current: now })),
  ];
  for (const [title, body] of all) {
    assert.match(title, /^T3 Code [a-z' ]+$/i);
    assert.ok(title.length <= 32 && body.length <= 190, `${title}: ${body.length}`);
    assert.doesNotMatch(body, /\/|--|_|undefined|null|codesign/);
  }
  assert.deepEqual(banners.held({ version: next, current: now, needs: "maintainer", detail: "a 1.0.0 is reported as malware." }), ["T3 Code update on hold", "a 1.0.0 is reported as malware. You're still on Nightly 6720."]);
  assert.match(banners.failed({ reasonClass: "signing_failed", current: now })[1], /tries again every hour\. You're still on Nightly 6720\.$/);
});

test("the updater sends nothing but these, so no command, path or upstream text reaches a banner", () => {
  const cli = fs.readFileSync(new URL("../bin/t3", import.meta.url), "utf8");
  const sent = cli.match(/platform\.notify\([^\n]*/g);
  assert.ok(sent.length > 8);
  for (const call of sent) assert.match(call, /^platform\.notify\(\.\.\.banners\.\w+\(/);
});
