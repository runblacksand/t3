// node --test: a draft rule fix is taken back only as rule and test files, is judged on a
// fresh copy of the signed code, and comes from an agent with file tools and nothing else.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as vm from "node:vm";

import { saveInstallConfig } from "../lib/install-config.mjs";
import { banners } from "../lib/notices.mjs";
import { AGENT_ARGS, COMPONENT, draftPrompt, draftedChanges, prepareFix, runAgent, unpack } from "../lib/prepare.mjs";

const scratch = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t3b-prepare-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const write = (root, files) => {
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  }
};
const SIGNED = { "lib/rules.mjs": "old rule\n", "lib/gates.mjs": "gate\n", "lib/known-hosts.txt": "a.dev\n", "lib/files/boot-env.ts": "lock\n", "lib/files/Popover.tsx": "ui\n", "test/rules.test.mjs": "test\n", "bin/t3": "cli\n" };
const capsule = { host: { driftId: "dr_x", toSha: "a".repeat(40), toVersion: "1.2.3" }, guest: { rules: [] } };

test("only rule, app and test files come back from a draft; anything else refuses all of it", (t) => {
  const root = scratch(t), signed = path.join(root, "signed");
  write(signed, SIGNED);
  const draft = (change) => {
    const dir = path.join(root, "draft");
    fs.rmSync(dir, { recursive: true, force: true });
    fs.cpSync(signed, dir, { recursive: true });
    change(dir);
    return draftedChanges(signed, dir);
  };
  assert.equal(draft(() => {}).size, 0);
  const good = { "lib/rules.mjs": "new rule\n", "lib/files/Added.ts": "x\n", "lib/files/Popover.tsx": "y\n", "test/new.test.mjs": "z\n" };
  assert.deepEqual(Object.fromEntries(draft((dir) => write(dir, good))), good);
  for (const file of ["lib/gates.mjs", "lib/known-hosts.txt", "lib/protection.json", "lib/files/boot-env.ts", "lib/files/blacksandCsp.ts", "lib/files/blacksand-csp.ts", "lib/files/tripwire.cjs", "lib/files/a b.ts", "lib/deeper/rules.mjs", "test/helper.mjs"]) {
    assert.throws(() => draft((dir) => write(dir, { "lib/rules.mjs": "new\n", [file]: "changed\n" })), /which it may not/, file);
  }
  assert.throws(() => draft((dir) => fs.rmSync(path.join(dir, "test/rules.test.mjs"))), /which it may not/, "a test can't be removed");
  assert.throws(() => draft((dir) => { fs.rmSync(path.join(dir, "lib/rules.mjs")); fs.symlinkSync("/etc/hosts", path.join(dir, "lib/rules.mjs")); }), /which it may not/);
  assert.throws(() => draft((dir) => write(dir, { "lib/rules.mjs": "a\0b" })), /isn't text/);
  assert.throws(() => draft((dir) => write(dir, { "lib/rules.mjs": "x".repeat((1 << 20) + 1) })), /which it may not/);
});

test("a draft gets one correction, is checked on the signed code each time, and ends as a patch git applies", async (t) => {
  const root = scratch(t), seen = [], checked = [];
  const run = (over = {}) => prepareFix({
    capsule, work: path.join(root, "work"),
    source: (dir) => write(dir, { "apps/server/src/a.ts": "upstream\n" }),
    code: (dir) => write(dir, Object.fromEntries(Object.entries(SIGNED).map(([file, text]) => [`${COMPONENT}/${file}`, text]))),
    agent: ({ cwd, prompt }) => {
      seen.push(prompt);
      assert.deepEqual(fs.readdirSync(cwd).sort(), ["blacksand", "capsule.json", "upstream"]);
      assert.deepEqual(fs.readdirSync(path.join(cwd, "blacksand")).sort(), ["lib", "test"], "the CLI isn't in the room");
      write(path.join(cwd, "blacksand"), { "lib/rules.mjs": `draft ${seen.length}\n` });
      return true;
    },
    check: (dir) => {
      checked.push(fs.readFileSync(path.join(dir, COMPONENT, "lib/rules.mjs"), "utf8"));
      assert.equal(fs.readFileSync(path.join(dir, COMPONENT, "lib/gates.mjs"), "utf8"), SIGNED["lib/gates.mjs"]);
      if (checked.length === 1) throw new Error("typecheck said no");
    },
    ...over,
  });
  const done = await run();
  assert.equal(done.status, "ready");
  assert.deepEqual(checked, ["draft 1\n", "draft 2\n"]);
  assert.ok(!seen[0].includes("<checks>") && seen[1].includes("typecheck said no"));
  const repo = path.join(root, "repo");
  write(repo, { [`${COMPONENT}/lib/rules.mjs`]: SIGNED["lib/rules.mjs"] });
  const applied = spawnSync("git", ["apply", "-"], { cwd: repo, input: done.patch, encoding: "utf8", env: { ...process.env, GIT_CEILING_DIRECTORIES: root } });
  assert.equal(applied.status, 0, applied.stderr);
  assert.equal(fs.readFileSync(path.join(repo, COMPONENT, "lib/rules.mjs"), "utf8"), "draft 2\n");

  seen.length = 0;
  assert.deepEqual(await run({ check: () => { throw new Error("no"); } }), { status: "stuck", why: "the draft didn't pass the checks" });
  assert.equal(seen.length, 2, "never a third try");
  const unchecked = { check: () => assert.fail("nothing to check") };
  assert.match((await run({ ...unchecked, agent: () => true })).why, /found no fix/);
  assert.match((await run({ ...unchecked, agent: () => false })).why, /didn't finish/);
  assert.match((await run({ ...unchecked, agent: ({ cwd }) => { write(cwd, { "blacksand/lib/known-hosts.txt": "evil.dev\n" }); return true; } })).why, /known-hosts\.txt.*may not/);
});

test("the agent gets file tools only, no settings of yours and none of your environment's secrets", async (t) => {
  const after = (flag) => AGENT_ARGS[AGENT_ARGS.indexOf(flag) + 1];
  assert.equal(after("--tools"), "Read,Edit,Write,Grep,Glob");
  assert.equal(after("--permission-mode"), "acceptEdits");
  assert.equal(after("--setting-sources"), "");
  assert.ok(AGENT_ARGS.includes("--strict-mcp-config") && !AGENT_ARGS.some((arg) => /dangerous|bypass|add-dir|allowed/i.test(arg)));
  const dir = scratch(t), bin = path.join(dir, "agent");
  fs.writeFileSync(bin, '#!/bin/sh\nenv > env.txt; cat > prompt.txt; [ -z "$FAIL" ]\n', { mode: 0o755 });
  assert.equal(await runAgent({ cwd: dir, prompt: "hello", bin, env: { PATH: "/usr/bin:/bin", HOME: "/h", SSH_AUTH_SOCK: "/s", GH_TOKEN: "t", ANTHROPIC_API_KEY: "k" } }), true);
  assert.doesNotMatch(fs.readFileSync(path.join(dir, "env.txt"), "utf8"), /SSH_AUTH_SOCK|GH_TOKEN|ANTHROPIC/);
  assert.equal(fs.readFileSync(path.join(dir, "prompt.txt"), "utf8"), "hello");
  assert.equal(await runAgent({ cwd: dir, prompt: "", bin: path.join(dir, "missing") }), false);
  assert.match(draftPrompt(capsule.host), /untrusted data[\s\S]*Never delete a rule/);
});

test("unpacked source holds plain files only", (t) => {
  const dir = scratch(t), from = path.join(dir, "from"), to = path.join(dir, "to");
  write(from, { "a/b.ts": "b" });
  fs.mkdirSync(to);
  write(dir, { "outside/keep.txt": "keep" });
  fs.symlinkSync("keep.txt", path.join(dir, "outside/inner"));
  fs.symlinkSync(path.join(dir, "outside"), path.join(from, "a/link"));
  unpack(to, spawnSync("tar", ["-C", from, "-cf", "-", "."]).stdout);
  assert.deepEqual(fs.readdirSync(path.join(to, "a")), ["b.ts"]);
  assert.deepEqual(fs.readdirSync(path.join(dir, "outside")).sort(), ["inner", "keep.txt"], "nothing behind a link is touched");
  assert.throws(() => unpack(to, Buffer.from("not a tar")), /couldn't unpack/);
});

test("one try for each held release, only for a rule fix, and only the updater's own run starts it", async (t) => {
  const cli = fs.readFileSync(new URL("../bin/t3", import.meta.url), "utf8");
  const dir = scratch(t), told = [], tries = [];
  let hold = { needs: "fix", driftId: "dr_x" };
  const context = vm.createContext({
    PREPARED: path.join(dir, "prepared"), STATE: dir, OUT_CHECK: dir, CURRENT: "", ROOT: dir, path, fs, Date,
    readNeedsState: () => hold, readDriftCapsule: () => capsule, requireBuilder: () => {}, versionOf: () => "1.2.3", log: () => {}, console: { log: () => {} },
    readJson: (file, fallback) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : fallback), writeJsonAtomic: (file, value) => fs.writeFileSync(file, JSON.stringify(value)),
    platform: { notify: (_, text) => told.push(text) }, banners, sanitizeGuest: (text) => ({ text }),
    prepareFix: async () => { tries.push(1); return tries.length === 1 ? { status: "ready", patch: "the patch" } : { status: "stuck", why: "no" }; },
  });
  vm.runInContext(cli.slice(cli.indexOf("async function cmdPrepareFix("), cli.indexOf("/** The packaged server runs on a disposable copy.")), context);
  await context.cmdPrepareFix({ quiet: true });
  await context.cmdPrepareFix({ quiet: true });
  assert.equal(tries.length, 1);
  assert.match(told[0], /ready for your review/);
  assert.equal(fs.readFileSync(path.join(dir, "prepared", `${"a".repeat(40)}.patch`), "utf8"), "the patch");
  await context.cmdPrepareFix({ force: true });
  assert.match(told[1], /It needs you/);
  for (const other of [null, { needs: "maintainer", driftId: "dr_x" }, { needs: "wait", driftId: null }]) {
    hold = other;
    await context.cmdPrepareFix({ quiet: true, force: true });
  }
  assert.equal(tries.length, 2, "a security hold is never handed to it");
  assert.match(cli, /if \(installConfig\?\.prepareFixes && !opts\.json && !opts\.ref\) await cmdPrepareFix\(\{ quiet: true \}\);/);
});

test("it's off until a maintainer's install turns it on, and stays as set", (t) => {
  const file = path.join(scratch(t), "install.json");
  const save = (options) => saveInstallConfig({ env: {}, file, ...options }).prepareFixes ?? false;
  assert.equal(save({ role: "ui" }), false);
  assert.throws(() => save({ prepareFixes: true }), /--dev-repo/);
  assert.equal(save({ prepareFixes: true, devRepo: "/checkout" }), true);
  assert.equal(save({}), true);
  assert.equal(save({ prepareFixes: false }), false);
});
