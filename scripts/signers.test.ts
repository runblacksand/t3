// The repository's own signer list (.allowed_signers): exactly one key, for git
// signatures only. Machines judge each commit by its first parent's list, so this
// test doesn't add trust; it makes a change to who may sign main show up as a
// failing test. CURRENT is the keys the list holds now, which the cloning guide
// and SECURITY.md also name: each commit of a rotation changes them together.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import { test } from "node:test";

import { listedKeys } from "../src/trust/signers.ts";

const CURRENT = [{ principal: "74082460+bmjcoding@users.noreply.github.com", fingerprint: "SHA256:bhuFlUFnB8tiLTFqYDDTnrE1U1Dlm+CuQ0H8tP7P+EY" }];

const read = (path: string) => fs.readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test(".allowed_signers lists exactly the current keys, for git signatures only", () => {
  const text = read(".allowed_signers");
  const lines = text.split("\n").filter(Boolean);
  assert.equal(lines.length, CURRENT.length, "one line per key");
  assert.ok(text.endsWith("\n") && !text.includes("\r"), "LF line endings");
  assert.deepEqual(listedKeys(text), CURRENT.map(({ principal, fingerprint }) => ({ principals: principal, type: "ssh-ed25519", fingerprint })));
  lines.forEach((line, i) => assert.match(line, new RegExp(`^${CURRENT[i]!.principal.replace(/[.+]/g, "\\$&")} namespaces="git" ssh-ed25519 [A-Za-z0-9+/]+$`)));
});

test("the cloning guide and security policy give the signing key's fingerprint, and nothing says not to install", () => {
  const guide = read("tooling/blacksand-t3/docs/install/clone.md");
  for (const { principal, fingerprint } of CURRENT) assert.ok(guide.includes(`| \`${principal}\` | \`${fingerprint}\` |`));
  assert.ok(read("SECURITY.md").includes(CURRENT[0]!.fingerprint));
  for (const page of ["README.md", "SECURITY.md", "tooling/blacksand-t3/README.md", "tooling/blacksand-t3/docs/install/clone.md"]) {
    assert.doesNotMatch(read(page), /No anchor is published|Wait for one\s+before you install|don't\s+install from it/i, page);
  }
});
