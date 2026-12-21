// .githooks/pre-push's check of a push to main: every first-parent commit it adds must
// be signed by a key its first parent's .allowed_signers lists (the root by its own), as machines
// judge it, so a key rotation signed by the old key passes and a commit by a key the
// list doesn't hold yet is refused. Only that check is judged here: a push it lets
// through goes on to the hook's type check, which stops at "run npm ci first" in
// these scratch repositories. Deep: real signed commits and the hook as a process.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as path from "node:path";
import { after, test } from "node:test";

import { GIT_ENV, cleanup, git, key, repository, scratch, signersLine } from "./git-fixtures.ts";

after(cleanup);

const HOOK = new URL("../.githooks/pre-push", import.meta.url);
const ZERO = "0".repeat(40);

/** Runs the hook in `dir` as `git push origin <sha>:main` would, to a remote whose main is `remote` (none yet by default). */
function push(dir: string, sha: string, remote = ZERO) {
  const ran = spawnSync("sh", [HOOK.pathname, "origin", "https://example.invalid/t3.git"], {
    cwd: dir,
    env: GIT_ENV,
    encoding: "utf8",
    input: `refs/heads/main ${sha} refs/heads/main ${remote}\n`,
    timeout: 60_000,
  });
  const refused = /refusing to push/.test(ran.stderr);
  // Past the signer check, the hook's next stop in a scratch repository is the type check.
  if (!refused) assert.match(ran.stderr, /run npm ci first/, ran.stderr);
  return refused ? "refused" : "passed";
}

function world() {
  const dir = scratch("pre-push");
  const old = key(dir, "old");
  const replacement = key(dir, "new");
  const repo = repository(path.join(dir, "repo"));
  const root = repo.commit({ ".allowed_signers": `${signersLine("maintainer", old)}\n` }, old, "root");
  return { dir, old, replacement, repo, root };
}

test("the root, judged by its own list, passes; an unsigned or unlisted root is refused", () => {
  const w = world();
  assert.equal(push(w.repo.dir, w.root), "passed");
  const other = repository(path.join(w.dir, "other"));
  const unlisted = other.commit({ ".allowed_signers": `${signersLine("maintainer", w.old)}\n` }, w.replacement, "root");
  assert.equal(push(other.dir, unlisted), "refused");
  const third = repository(path.join(w.dir, "third"));
  const unsigned = third.commit({ ".allowed_signers": `${signersLine("maintainer", w.old)}\n` }, null, "root");
  assert.equal(push(third.dir, unsigned), "refused");
});

test("a rotation signed by the old key passes, and after it only the new key does", () => {
  const w = world();
  const rotation = w.repo.commit({ ".allowed_signers": `${signersLine("maintainer", w.replacement)}\n` }, w.old, "rotate");
  assert.equal(push(w.repo.dir, rotation), "passed");
  const next = w.repo.commit({ "file.txt": "after\n" }, w.replacement, "next");
  assert.equal(push(w.repo.dir, next), "passed");
  const byOld = w.repo.commit({ "file.txt": "by the old key\n" }, w.old, "old key after rotation");
  assert.equal(push(w.repo.dir, byOld), "refused");
});

test("a commit by a key its first parent's list doesn't hold, or after a parent with no list, is refused", () => {
  const w = world();
  const early = w.repo.commit({ "file.txt": "new key, no rotation\n" }, w.replacement, "early");
  assert.equal(push(w.repo.dir, early), "refused");
  const w2 = world();
  w2.repo.commit({ ".allowed_signers": null }, w2.old, "drop the list");
  const orphaned = w2.repo.commit({ "file.txt": "after no list\n" }, w2.old, "after");
  assert.equal(push(w2.repo.dir, orphaned), "refused");
});

test("every first-parent commit the push adds is checked, not just the tip", () => {
  const w = world();
  const unsigned = w.repo.commit({ "file.txt": "unsigned\n" }, null, "unsigned");
  const tip = w.repo.commit({ "file.txt": "signed tip\n" }, w.old, "tip");
  assert.equal(push(w.repo.dir, tip), "refused", "a new main with an unsigned commit in it");
  assert.equal(push(w.repo.dir, tip, w.root), "refused", "an update of main that adds an unsigned commit");
  assert.equal(push(w.repo.dir, tip, unsigned), "passed", "only the signed tip is new");
});

test("the documented two-commit rotation passes: add the new key (old signs), then drop the old (new signs)", () => {
  const w = world();
  const both = `${signersLine("maintainer", w.old)}\n${signersLine("replacement", w.replacement)}\n`;
  const add = w.repo.commit({ ".allowed_signers": both }, w.old, "add the new key");
  assert.equal(push(w.repo.dir, add), "passed");
  const drop = w.repo.commit({ ".allowed_signers": `${signersLine("replacement", w.replacement)}\n` }, w.replacement, "drop the old key");
  assert.equal(push(w.repo.dir, drop, add), "passed");
  const late = w.repo.commit({ "file.txt": "old key after the drop\n" }, w.old, "late");
  assert.equal(push(w.repo.dir, late, drop), "refused");
});

test("a shallow clone is refused: its cut-off commit would look like a root", () => {
  const w = world();
  w.repo.commit({ "file.txt": "one\n" }, w.old, "one");
  const tip = w.repo.commit({ "file.txt": "two\n" }, w.old, "two");
  const shallow = path.join(w.dir, "shallow");
  git(w.dir, ["clone", "-q", "--depth", "1", "--no-local", `file://${w.repo.dir}`, shallow]);
  assert.equal(push(shallow, tip), "refused");
});
