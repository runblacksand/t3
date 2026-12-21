// The repository's own signer list (.allowed_signers): exactly one key, for git
// signatures only. Machines judge each commit by its first parent's list, so this
// test doesn't add trust; it makes a change to who may sign main show up as a
// failing test. CURRENT is the keys the list holds now: each commit of a rotation
// changes it with the list. GENESIS is the root's key, which the cloning guide
// publishes, and never changes: the root is what it is.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import { test } from "node:test";

import { listedKeys } from "../src/trust/signers.ts";

const CURRENT = [{ principal: "74082460+bmjcoding@users.noreply.github.com", fingerprint: "SHA256:bhuFlUFnB8tiLTFqYDDTnrE1U1Dlm+CuQ0H8tP7P+EY" }];
const GENESIS = { principal: "74082460+bmjcoding@users.noreply.github.com", fingerprint: "SHA256:bhuFlUFnB8tiLTFqYDDTnrE1U1Dlm+CuQ0H8tP7P+EY" };

const read = (path: string) => fs.readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test(".allowed_signers lists exactly the current keys, for git signatures only", () => {
  const text = read(".allowed_signers");
  const lines = text.split("\n").filter(Boolean);
  assert.equal(lines.length, CURRENT.length, "one line per key");
  assert.ok(text.endsWith("\n") && !text.includes("\r"), "LF line endings");
  assert.deepEqual(listedKeys(text), CURRENT.map(({ principal, fingerprint }) => ({ principals: principal, type: "ssh-ed25519", fingerprint })));
  lines.forEach((line, i) => assert.match(line, new RegExp(`^${CURRENT[i]!.principal.replace(/[.+]/g, "\\$&")} namespaces="git" ssh-ed25519 [A-Za-z0-9+/]+$`)));
});

test("the cloning guide publishes the genesis signer, and no anchor URL", () => {
  const guide = read("tooling/blacksand-t3/docs/install/clone.md");
  assert.ok(guide.includes(`| \`${GENESIS.principal}\` | \`${GENESIS.fingerprint}\` |`));
  assert.ok(!guide.includes("verify.blacksand.run"), "no anchor URL is advertised before one exists");
});
