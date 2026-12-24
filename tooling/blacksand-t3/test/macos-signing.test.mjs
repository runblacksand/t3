// The real staging/signing path, with OS commands and dedicated state replaced
// by scratch fixtures. No host keychain, credentials or signing command is used.
import assert from "node:assert/strict";
import { test } from "node:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
const dataModule = (source) => `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`;
async function staging(name, configured = true, copyStderr = "", hooks = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "blacksand-signing-test-"));
  const state = path.join(dir, "state"); fs.mkdirSync(state);
  if (configured) {
    fs.writeFileSync(path.join(state, "signing.keychain-db"), "fixture keychain");
    fs.writeFileSync(path.join(state, "signing.keychain-pass"), "fixture password", { mode: 0o600 });
  }
  const calls = [];
  const command = (cmd, args, options) => {
    calls.push([cmd, args, options]);
    hooks[cmd]?.(args);
    return { status: 0, stdout: cmd === "security" && args[0] === "find-identity" ? `1) ${"A".repeat(40)} "${name}"\n` : "", stderr: cmd === "ditto" ? copyStderr : "" };
  };
  globalThis.__blacksandSigningFixture = { spawnSync: command, run: command, capture: () => '"/fixture/login.keychain-db"', log: () => {} };
  const util = dataModule(`export * from ${JSON.stringify(new URL("../lib/util.mjs", import.meta.url).href)}; export const STATE=${JSON.stringify(state)}; export const {run,capture,log}=globalThis.__blacksandSigningFixture;`);
  const url = new URL("../lib/platform/macos.mjs", import.meta.url);
  let source = fs.readFileSync(url, "utf8").replace('import * as childProcess from "node:child_process";', 'const childProcess = globalThis.__blacksandSigningFixture;').replace("SIGNING_PAUSE = 30_000", "SIGNING_PAUSE = 0");
  source = source.replace(/from "(\.\.?\/[^"\n]+)"/g, (_, relative) => `from ${JSON.stringify(relative === "../util.mjs" ? util : new URL(relative, url).href)}`);
  const before = process.env.BLACKSAND_T3_APPS;
  process.env.BLACKSAND_T3_APPS = path.join(dir, "apps");
  try {
    const { default: platform } = await import(dataModule(source));
    let stageError;
    let signError;
    let stagedPath;
    try { stagedPath = platform.stage(path.join(dir, "fixture.app")); } catch (caught) { stageError = caught; }
    const stageCalls = [...calls];
    if (!stageError) {
      try { platform.sign(stagedPath); } catch (caught) { signError = caught; }
    }
    return { calls, stageCalls, error: stageError ?? signError, stageError, signError };
  } finally {
    if (before === undefined) delete process.env.BLACKSAND_T3_APPS; else process.env.BLACKSAND_T3_APPS = before;
    delete globalThis.__blacksandSigningFixture;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
test("stage leaves the app unsigned so scan and tripwire run before sign(), which signs by identity hash", async () => {
  const result = await staging("Blacksand T3 Local Signing");
  assert.equal(result.error, undefined);
  assert.ok(result.stageCalls.every(([cmd]) => cmd !== "codesign"), "stage() never codesigns before scan/tripwire");
  const signatures = result.calls.filter(([cmd]) => cmd === "codesign");
  assert.equal(signatures.length, 1);
  assert.equal(signatures[0][1][signatures[0][1].indexOf("--sign") + 1], "A".repeat(40));
  assert.ok(result.calls.every(([cmd]) => cmd !== "op"));
});
test("signing waits out macOS refusing a good certificate for a while, and a failure that lasts doesn't mark the release bad", async () => {
  const refuse = (times) => ({ codesign: () => { if (times-- > 0) throw new Error("codesign exited with 1"); } });
  const passing = await staging("Blacksand T3 Local Signing", true, "", refuse(3));
  assert.equal(passing.error, undefined);
  assert.equal(passing.calls.filter(([cmd]) => cmd === "codesign").length, 4);
  const lasting = await staging("Blacksand T3 Local Signing", true, "", refuse(Infinity));
  assert.deepEqual([lasting.signError.needs, lasting.signError.reasonClass], ["retry", "signing_failed"], "tried again at the next check");
  assert.equal(lasting.calls.filter(([cmd]) => cmd === "codesign").length, 8);
  const last = lasting.calls.filter(([cmd, args]) => cmd === "security" && args[0] === "list-keychains" && args.includes("-s")).at(-1)[1];
  assert.deepEqual(last.slice(4), ["/fixture/login.keychain-db"], "your keychain list is put back each time");
});
test("missing or unrelated configured identities refuse signing without ad-hoc signing", async () => {
  for (const [name, configured] of [["Other Identity", true], ["Blacksand T3 Local Signing", false]]) {
    const result = await staging(name, configured);
    assert.match(result.signError?.message ?? "", /no configured signing identity/);
    assert.ok(result.calls.every(([cmd]) => cmd !== "codesign" && cmd !== "op"));
  }
});
test("a zero-exit copy with permission errors refuses staging before signing", async () => {
  const result = await staging("Blacksand T3 Local Signing", true, "ditto: cache/bytecode: Permission denied\n");
  assert.match(result.error?.message ?? "", /incomplete app copy: ditto: cache\/bytecode: Permission denied/);
  assert.ok(result.calls.every(([cmd]) => cmd !== "codesign" && cmd !== "security" && cmd !== "xattr"));
  assert.equal(result.calls.find(([cmd]) => cmd === "ditto")[2].stdio[2], "pipe");
});

// `blacksand t3 signing`, with the same fixtures: `op` holds one document, and
// openssl's `-out` writes a placeholder p12.
async function signingCommand(sub, { document = null, env = {}, vault = "Fixture", ready = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "blacksand-signing-test-"));
  const state = path.join(dir, "state"); fs.mkdirSync(state);
  fs.writeFileSync(path.join(state, "signing.keychain-db"), "fixture keychain");
  fs.writeFileSync(path.join(state, "signing.keychain-pass"), "fixture password", { mode: 0o600 });
  const calls = [];
  const stored = [];
  let held = document, installed = ready;
  const command = (cmd, args, options = {}) => {
    calls.push([cmd, args, options]);
    if (cmd === "op" && args[0] === "item" && args[1] === "get") return { status: held === null ? 1 : 0, stdout: "", stderr: "" };
    if (cmd === "op" && args[0] === "document" && args[1] === "get") fs.writeFileSync(args[args.indexOf("--out-file") + 1], held);
    if (cmd === "op" && args[0] === "document" && (args[1] === "create" || args[1] === "edit")) {
      held = fs.readFileSync(args[args[1] === "create" ? 2 : 3]);
      stored.push({ how: args[1], name: args[args.indexOf("--file-name") + 1], bundle: JSON.parse(held.toString("utf8")) });
    }
    if (cmd === "/usr/bin/openssl" && args.includes("-out")) fs.writeFileSync(args[args.indexOf("-out") + 1], "fixture p12");
    if (cmd === "security" && /^"import"/.test(options.input ?? "")) installed = true;
    const listing = installed && cmd === "security" && args[0] === "find-identity" ? `1) ${"A".repeat(40)} "Blacksand T3 Local Signing"\n` : "";
    return { status: 0, stdout: listing, stderr: "" };
  };
  globalThis.__blacksandSigningFixture = { spawnSync: command, run: command, capture: (cmd, args, options) => (command(cmd, args, options), "subject=CN=fixture"), log: () => {} };
  const util = dataModule(`export * from ${JSON.stringify(new URL("../lib/util.mjs", import.meta.url).href)}; export const STATE=${JSON.stringify(state)}; export const {run,capture,log}=globalThis.__blacksandSigningFixture;`);
  const url = new URL("../lib/platform/macos.mjs", import.meta.url);
  let source = fs.readFileSync(url, "utf8").replace('import * as childProcess from "node:child_process";', 'const childProcess = globalThis.__blacksandSigningFixture;');
  source = source.replace(/from "(\.\.?\/[^"\n]+)"/g, (_, relative) => `from ${JSON.stringify(relative === "../util.mjs" ? util : new URL(relative, url).href)}`);
  const saved = Object.fromEntries(["BLACKSAND_T3_APPS", ...Object.keys(env)].map((key) => [key, process.env[key]]));
  process.env.BLACKSAND_T3_APPS = path.join(dir, "apps");
  Object.assign(process.env, env);
  const log = console.log;
  console.log = () => {};
  try {
    const { default: platform } = await import(dataModule(source));
    let error;
    try { await platform.commands.signing({ vault }, sub); } catch (caught) { error = caught; }
    return { calls, stored, error };
  } finally {
    console.log = log;
    for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
    delete globalThis.__blacksandSigningFixture;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
/**
 * What an install does about the app's Keychain item, on a fake `security` that keeps
 * keychains as { file: { secret, comment, trusted } }. `runs` are the certificates of
 * successive installs.
 */
async function safeStorage(runs, { login = null, state = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "blacksand-safe-test-"));
  for (const name of ["state", "shared"]) fs.mkdirSync(path.join(dir, name));
  for (const name of ["db", "pass"]) fs.writeFileSync(path.join(dir, "state", `signing.keychain-${name}`), "fixture");
  const safe = path.join(dir, "shared", "safe-storage.keychain-db"), items = state, asked = [];
  let list = ["/login.keychain-db"], identity;
  const perform = (args) => {
    const keychain = args.at(-1), at = (flag) => args[args.indexOf(flag) + 1];
    if (args[0] === "find-identity") return { status: 0, stdout: `1) ${identity.hash} "${identity.name}"\n` };
    if (args[0] === "create-keychain") fs.writeFileSync(keychain, "keychain");
    if (args[0] === "list-keychains" && args.includes("-s")) list = args.slice(args.indexOf("-s") + 1);
    if (args[0] === "add-generic-password") items[keychain] = { secret: at("-w"), comment: at("-j"), trusted: args.filter((_, i) => args[i - 1] === "-T") };
    if (args[0] === "delete-generic-password") delete items[keychain];
    if (args[0] === "find-generic-password") {
      const item = keychain === safe ? items[safe] : login;
      return item ? { status: 0, stdout: args.includes("-w") ? item.secret + "\n" : `"icmt"<blob>="${item.comment}"` } : { status: 44, stdout: "" };
    }
    return { status: 0, stdout: "", stderr: "" };
  };
  const command = (cmd, args, options = {}) => {
    asked.push([cmd, ...args]);
    if (cmd !== "security") return { status: 0, stdout: "", stderr: "" };
    return perform(args[0] === "-i" ? [...options.input.matchAll(/"([^"]*)"/g)].map(([, word]) => word) : args);
  };
  globalThis.__blacksandSigningFixture = { spawnSync: command, run: command, capture: () => list.map((name) => `    "${name}"`).join("\n"), log: () => {} };
  const util = dataModule(`export * from ${JSON.stringify(new URL("../lib/util.mjs", import.meta.url).href)}; export const STATE=${JSON.stringify(path.join(dir, "state"))}; export const SHARED_STATE=${JSON.stringify(path.join(dir, "shared"))}; export const {run,capture,log}=globalThis.__blacksandSigningFixture;`);
  const url = new URL("../lib/platform/macos.mjs", import.meta.url);
  const source = fs.readFileSync(url, "utf8").replace('import * as childProcess from "node:child_process";', "const childProcess = globalThis.__blacksandSigningFixture;")
    // The fake has no certificates to check a chain with.
    .replace("&& chainsToApple(id)", "")
    .replace(/from "(\.\.?\/[^"\n]+)"/g, (_, relative) => `from ${JSON.stringify(relative === "../util.mjs" ? util : new URL(relative, url).href)}`);
  try {
    const { default: platform } = await import(dataModule(source));
    const seen = [];
    for (identity of runs) {
      platform.afterActivate();
      seen.push(items[safe] ? { ...items[safe] } : null);
    }
    const passFile = path.join(dir, "shared", "safe-storage.keychain-pass");
    const pass = fs.existsSync(passFile) ? { text: fs.readFileSync(passFile, "utf8"), mode: fs.statSync(passFile).mode & 0o777 } : null;
    return { seen, safe, asked, pass, listed: list.filter((name) => name === safe).length };
  } finally {
    delete globalThis.__blacksandSigningFixture;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("a self-signed first install keeps the app's Keychain item where updates can read it, and carries it to a new certificate", async () => {
  const own = { name: "Blacksand T3 Local Signing", hash: "A".repeat(40) }, next = { ...own, hash: "B".repeat(40) };
  const apple = { name: "Apple Development: someone (TEAM)", hash: "C".repeat(40) };
  const kept = await safeStorage([own, own, next, apple]);
  const [first, again, renewed, adopted] = kept.seen;
  assert.match(first.secret, /^[A-Za-z0-9+/]{22}==$/, "a 128-bit secret, as Chromium makes");
  assert.deepEqual(first.trusted.map((app) => path.basename(app)), ["T3 Code (blacksand).app", "security"]);
  assert.deepEqual(again, first);
  assert.equal(kept.asked.filter(([, command]) => command === "delete-generic-password").length, 2, "stored again only when the certificate changes");
  assert.deepEqual([renewed.secret, renewed.comment, adopted.secret, adopted.comment], [first.secret, next.hash, first.secret, apple.hash]);
  assert.equal(kept.listed, 1, "Chromium looks through the keychain list; it's there once");
  assert.equal(kept.pass.mode, 0o600);
  for (const args of kept.asked) assert.ok(args.every((arg) => !arg.includes(first.secret) && !arg.includes(kept.pass.text)), "no secret is ever an argument");

  // What the login keychain's item encrypted needs that item; an Apple certificate needs none of this.
  for (const other of [await safeStorage([own], { login: { secret: "x", comment: "" } }), await safeStorage([apple])]) {
    assert.deepEqual([other.seen, other.pass, other.listed], [[null], null, 0]);
  }
});

/** The p12 passphrases a run used: what openssl read from its environment and what `security -i` read from stdin. */
const passphrasesOf = (calls) => ({
  openssl: calls.filter(([cmd, args]) => cmd === "/usr/bin/openssl" && args.some((arg) => /^env:/.test(arg))).map(([, , options]) => options.env.BLACKSAND_T3_P12_PASS),
  imports: calls.filter(([cmd, , options]) => cmd === "security" && /^"import"/.test(options?.input ?? "")).map(([, , options]) => /"-P" "([^"]*)"/.exec(options.input)[1]),
});
const bundle = (passphrase) => Buffer.from(JSON.stringify({ schema: "run.blacksand.signing-bundle/1", passphrase, p12: Buffer.from("fixture p12").toString("base64") }));

test("no p12 passphrase is in source, and none reaches a command line", async () => {
  const source = fs.readFileSync(new URL("../lib/platform/macos.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(source, /pass:/);
  assert.doesNotMatch(source, /"-P", "[^"]/);
  const result = await signingCommand("init");
  assert.equal(result.error, undefined);
  const [passphrase] = result.stored.map((s) => s.bundle.passphrase);
  for (const [, args] of result.calls) assert.ok(args.every((arg) => !String(arg).includes(passphrase)), "the passphrase is never an argument");
});

test("each new bundle gets its own random passphrase, stored with its p12", async () => {
  const first = await signingCommand("init");
  const second = await signingCommand("init");
  for (const result of [first, second]) {
    assert.equal(result.error, undefined);
    assert.equal(result.stored.length, 1);
    const [{ how, name, bundle: stored }] = result.stored;
    assert.equal(how, "create");
    assert.equal(name, "blacksand-signing.json");
    assert.equal(stored.schema, "run.blacksand.signing-bundle/1");
    assert.match(stored.passphrase, /^[A-Za-z0-9_-]{32}$/);
    assert.equal(Buffer.from(stored.p12, "base64").toString(), "fixture p12");
    const used = passphrasesOf(result.calls);
    assert.deepEqual([...new Set([...used.openssl, ...used.imports])], [stored.passphrase]);
    assert.equal(used.imports.length, 1);
  }
  assert.notEqual(first.stored[0].bundle.passphrase, second.stored[0].bundle.passphrase);
});

test("without a vault the certificate stays on this Mac and 1Password is never called", async () => {
  const result = await signingCommand("init", { vault: null, ready: false });
  assert.equal(result.error, undefined);
  assert.equal(passphrasesOf(result.calls).imports.length, 1, "installed here");
  assert.ok(!JSON.stringify(result.calls).includes("add-trusted-cert"), "macOS is never told to trust it");
  assert.ok(result.calls.every(([cmd]) => cmd !== "op"));
  const again = await signingCommand("init", { vault: null });
  assert.match(again.error?.message ?? "", /already signs with Blacksand T3 Local Signing/);
  assert.deepEqual(passphrasesOf(again.calls).imports, []);
  const unnamed = await signingCommand("import", { vault: null });
  assert.match(unnamed.error?.message ?? "", /name the vault/);
  assert.ok(unnamed.calls.every(([cmd]) => cmd !== "op"));
});

test("import installs a bundle with the passphrase it carries, and stores nothing", async () => {
  const result = await signingCommand("import", { document: bundle("fixture-bundle-pass") });
  assert.equal(result.error, undefined);
  assert.deepEqual(passphrasesOf(result.calls).imports, ["fixture-bundle-pass"]);
  assert.deepEqual(result.stored, []);
});

test("a bare p12 from before bundles imports only with its passphrase from the environment, then is stored as a bundle", async () => {
  const refused = await signingCommand("import", { document: Buffer.from([0x30, 0x82, 0x01, 0x00]) });
  assert.match(refused.error?.message ?? "", /BLACKSAND_T3_SIGNING_PASSPHRASE/);
  assert.ok(refused.calls.every(([cmd, , options]) => !(cmd === "security" && /^"import"/.test(options?.input ?? ""))));
  const migrated = await signingCommand("import", { document: Buffer.from([0x30, 0x82, 0x01, 0x00]), env: { BLACKSAND_T3_SIGNING_PASSPHRASE: "fixture-legacy-pass" } });
  assert.equal(migrated.error, undefined);
  assert.deepEqual(passphrasesOf(migrated.calls).imports, ["fixture-legacy-pass"]);
  assert.equal(migrated.stored.length, 1);
  assert.equal(migrated.stored[0].how, "edit");
  assert.equal(migrated.stored[0].bundle.passphrase, "fixture-legacy-pass");
  assert.deepEqual([...Buffer.from(migrated.stored[0].bundle.p12, "base64")], [0x30, 0x82, 0x01, 0x00]);
});

test("a document that is JSON but not a signing bundle is refused", async () => {
  const result = await signingCommand("import", { document: Buffer.from('{"schema":"other"}') });
  assert.match(result.error?.message ?? "", /isn't a signing bundle/);
});
