// macOS: unsigned .app build, signed locally with the shared identity, installed
// to /Applications (or ~/Applications), scheduled with launchd.

import * as childProcess from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { ensureRequestDir, publishShared } from "../shared-dir.mjs";
import {
  LAUNCHER,
  SHARED_STATE,
  STATE,
  WORK,
  capture,
  findPaths,
  log,
  redact,
  run,
  stableNodePath,
  trackStageDirs,
  UPDATE_REQUESTS,
} from "../util.mjs";
import { isDesktopCommand } from "./app.mjs";
import { launchdUpdateJob } from "./jobs.mjs";

/**
 * Where the app installs: /Applications when this account can write it (an admin
 * can), so every account on the Mac runs the same build: the desktop, and the
 * agent accounts SSH starts servers in (lib/files/ssh-runner-blacksand.sh looks
 * there first). Otherwise your own ~/Applications. BLACKSAND_T3_APPS overrides, for
 * the ui role only: agent accounts look in /Applications (lib/install-config.mjs).
 */
function appsDir() {
  if (process.env.BLACKSAND_T3_APPS) return process.env.BLACKSAND_T3_APPS;
  try {
    fs.accessSync("/Applications", fs.constants.W_OK);
    return "/Applications";
  } catch {
    return path.join(os.homedir(), "Applications");
  }
}

const APPS = appsDir();
const APP = path.join(APPS, "T3 Code (blacksand).app");
const APP_STAGED = path.join(APPS, ".T3 Code (blacksand).new.app");
// A verified build waiting for the running app to restart.
const APP_PENDING = path.join(APPS, ".T3 Code (blacksand).pending.app");
const APP_PREVIOUS = path.join(APPS, ".T3 Code (blacksand).previous.app");
const APP_OUTGOING = path.join(APPS, ".T3 Code (blacksand).outgoing.app");
const UPDATE_LABEL = "run.blacksand.update";
// The host role's updater: a LaunchDaemon running as you, so it keeps running
// with nobody logged in (agent accounts' sessions don't keep yours alive).
const DAEMON_PLIST = `/Library/LaunchDaemons/${UPDATE_LABEL}.plist`;
// What every account here shares with the updater (lib/shared-dir.mjs).
const SHARED_DIR = path.dirname(UPDATE_REQUESTS);

const SIGNING_KEYCHAIN = path.join(STATE, "signing.keychain-db");
const SIGNING_KEYCHAIN_PASS = path.join(STATE, "signing.keychain-pass");
const SIGNING_CN = "Blacksand T3 Local Signing";
const OP_ITEM = "Blacksand T3 code signing";
// What 1Password holds, when a vault is named: a signing bundle, the p12 with the passphrase it was
// exported with. 1Password is what protects it; the passphrase exists only
// because `security import` rejects passphrase-less p12s, so each bundle gets a
// random one of its own and no passphrase is ever in source.
const BUNDLE_SCHEMA = "run.blacksand.signing-bundle/1";
const BUNDLE_FILE = "blacksand-signing.json";
// A bundle stored before bundles carried their passphrase is a bare p12 file.
// `signing import` reads its passphrase from this variable and stores the
// bundle again with it, so it's needed once.
const LEGACY_PASSPHRASE_ENV = "BLACKSAND_T3_SIGNING_PASSPHRASE";
// How a passphrase reaches openssl: in its environment, never its command line.
const PASS_ENV = "BLACKSAND_T3_P12_PASS";
const newPassphrase = () => crypto.randomBytes(24).toString("base64url");
const withPass = (pass) => ({ env: { ...process.env, [PASS_ENV]: pass } });

// ---------------------------------------------------------------- signing --
// macOS Keychain grants check the app twice: its code requirement (stable for
// any certificate-signed build) and its "partition", which is the team ID for
// Apple-issued certificates but the per-build cdhash for anything else. So with
// a self-signed identity, the app's item goes in a keychain of its own, which
// has no partitions (setUpSafeStorage). The identity lives in a dedicated keychain so the
// scheduled job can sign without prompts. Naming a 1Password vault (`--vault`)
// also keeps it there, for your other Macs; without one it never leaves this Mac.

const APPLE_IDENTITY = /^(Apple Development|Developer ID Application): /;

/** Code-signing identities in a keychain, as [{ hash, name }]; `validOnly` needs a full chain. */
function listIdentities(keychain, { validOnly = true } = {}) {
  const args = ["find-identity", ...(validOnly ? ["-v"] : []), "-p", "codesigning", keychain];
  const out = childProcess.spawnSync("security", args, { encoding: "utf8" }).stdout ?? "";
  const section = validOnly ? out : out.split("Valid identities only")[0];
  return [...section.matchAll(/\b([0-9A-F]{40})\b "([^"]+)"/g)].map(([, hash, name]) => ({ hash, name }));
}

const pemsIn = (keychain) =>
  childProcess.spawnSync("security", ["find-certificate", "-a", "-Z", "-p", keychain], { encoding: "utf8", maxBuffer: 64 << 20 }).stdout ?? "";

/**
 * Whether an identity's certificate is unexpired and chains to a macOS root
 * through the intermediate kept in the signing keychain. `find-identity -v`
 * can't tell (it builds chains from the user's search list, which excludes
 * that keychain), and `security verify-cert` may check revocation online.
 */
function chainsToApple({ hash }) {
  const signing = pemsIn(SIGNING_KEYCHAIN);
  const leaf = new RegExp(`SHA-1 hash: ${hash}\\n(-----BEGIN CERTIFICATE-----[\\s\\S]+?-----END CERTIFICATE-----)`).exec(signing)?.[1];
  if (!leaf) return false;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "blacksand-chain-"));
  try {
    const only = (text) => (text.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) ?? []).join("\n") + "\n";
    fs.writeFileSync(path.join(tmp, "leaf.pem"), leaf + "\n");
    fs.writeFileSync(path.join(tmp, "intermediates.pem"), only(signing));
    fs.writeFileSync(path.join(tmp, "roots.pem"), only(pemsIn("/System/Library/Keychains/SystemRootCertificates.keychain")));
    // -ignore_critical: LibreSSL doesn't know Apple's critical developer-certificate extension.
    const args = ["verify", "-ignore_critical", "-CAfile", path.join(tmp, "roots.pem"), "-untrusted", path.join(tmp, "intermediates.pem"), path.join(tmp, "leaf.pem")];
    return childProcess.spawnSync("/usr/bin/openssl", args, { stdio: "ignore" }).status === 0;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/**
 * One `security` subcommand that takes the signing keychain's password, with its
 * command line read from stdin (`security -i`), so the password never shows in a
 * process listing, an error or the log. Throws on failure unless `check` is false;
 * returns whether it worked.
 */
function securityWithPassword(args, pass, { check = true } = {}) {
  if (args.some((arg) => /["\\\n]/.test(arg))) throw new Error(`security ${args[0]}: an argument holds a quote, backslash or newline`);
  const result = childProcess.spawnSync("security", ["-i"], { input: `${args.map((arg) => `"${arg}"`).join(" ")}\n`, encoding: "utf8" });
  if (result.status !== 0 && check) throw new Error(`security ${args[0]} failed: ${redact(result.stderr || result.error?.message, [pass]).trim()}`);
  return result.status === 0;
}

function signingIdentity() {
  if (!fs.existsSync(SIGNING_KEYCHAIN) || !fs.existsSync(SIGNING_KEYCHAIN_PASS)) return null;
  const pass = fs.readFileSync(SIGNING_KEYCHAIN_PASS, "utf8").trim();
  securityWithPassword(["unlock-keychain", "-p", pass, SIGNING_KEYCHAIN], pass, { check: false });
  const apple = listIdentities(SIGNING_KEYCHAIN, { validOnly: false }).find((id) => APPLE_IDENTITY.test(id.name) && chainsToApple(id));
  return apple ?? listIdentities(SIGNING_KEYCHAIN, { validOnly: false }).find((id) => id.name === SIGNING_CN) ?? null;
}

/** The user's keychain search list. */
const userKeychains = () => capture("security", ["list-keychains", "-d", "user"])
  .split("\n")
  .map((line) => line.trim().replace(/^"|"$/g, ""))
  .filter(Boolean);

function sign(appPath) {
  const identity = signingIdentity();
  if (!identity) {
    throw new Error("no configured signing identity; run ./install.sh, or `blacksand t3 signing adopt`, before staging the app");
  }
  patiently(identity, appPath, "retry");
  log(`signed with ${identity.name} (${identity.hash.slice(0, 10)})`);
}

const SIGNING_TRIES = 8, SIGNING_PAUSE = 30_000;

/**
 * Signs, waiting out a fault of macOS's: now and then codesign reports errSecInternalComponent
 * and "unable to build chain" for everything signed with a good Apple certificate, for up to
 * a minute or two, and then works again (seen on 27.2.1; what sets it off isn't known).
 */
function patiently(identity, target, needs) {
  for (let attempt = 1; ; attempt++) {
    try {
      return codesign(identity, target);
    } catch (error) {
      if (attempt === SIGNING_TRIES) throw Object.assign(new Error(`macOS couldn't sign with ${identity.name}: ${error.message}`), { needs, reasonClass: "signing_failed" });
      log(`macOS couldn't sign; trying again in ${SIGNING_PAUSE / 1000} s (${attempt} of ${SIGNING_TRIES - 1})`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, SIGNING_PAUSE);
    }
  }
}

function codesign(identity, target) {
  // codesign only resolves identities (and Apple's intermediate) from keychains
  // on the user search list, even with --keychain. Add ours for this one call.
  const searchList = userKeychains();
  run("security", ["list-keychains", "-d", "user", "-s", ...searchList, SIGNING_KEYCHAIN]);
  try {
    // --timestamp=none: never contact Apple's timestamp server.
    run("codesign", ["--force", "--deep", "--timestamp=none", "--keychain", SIGNING_KEYCHAIN, "--sign", identity.hash, target]);
  } finally {
    run("security", ["list-keychains", "-d", "user", "-s", ...searchList]);
  }
}

// The Keychain item Electron encrypts the app's saved connections with, by the names
// Chromium looks for. In the login keychain, macOS lets only the exact build that made
// it read it, unless Apple issued the certificate, so a self-signed app would ask for
// the login password after every update. macOS doesn't do that to a keychain outside
// ~/Library/Keychains: there, any build with the same certificate may read the item,
// and other apps are refused. lib/files/boot-env.ts unlocks it at each start.
const SAFE_STORAGE = "blacksand-t3 Safe Storage";
const SAFE_STORAGE_ACCOUNT = "blacksand-t3 Key";
const SAFE_KEYCHAIN = path.join(SHARED_STATE, "safe-storage.keychain-db");
const SAFE_KEYCHAIN_PASS = path.join(SHARED_STATE, "safe-storage.keychain-pass");

/**
 * Gives a self-signed app that keychain, on its first install: an item already in the
 * login keychain stays there, because what it encrypted needs it. When the certificate
 * changes later, the same secret is stored again for the new one. `security` may read
 * the item too, for that.
 */
function setUpSafeStorage() {
  const identity = signingIdentity();
  if (!identity) return;
  const find = (keychain, ...args) => childProcess.spawnSync("security", ["find-generic-password", "-s", SAFE_STORAGE, ...args, keychain], { encoding: "utf8", timeout: 10_000 });
  if (!fs.existsSync(SAFE_KEYCHAIN) || !fs.existsSync(SAFE_KEYCHAIN_PASS)) {
    const login = path.join(os.homedir(), "Library", "Keychains", "login.keychain-db");
    if (APPLE_IDENTITY.test(identity.name) || find(login).status === 0) return;
    fs.mkdirSync(SHARED_STATE, { recursive: true, mode: 0o700 });
    fs.rmSync(SAFE_KEYCHAIN, { force: true });
    createKeychain(SAFE_KEYCHAIN, SAFE_KEYCHAIN_PASS);
  }
  const pass = fs.readFileSync(SAFE_KEYCHAIN_PASS, "utf8").trim();
  securityWithPassword(["unlock-keychain", "-p", pass, SAFE_KEYCHAIN], pass);
  const item = find(SAFE_KEYCHAIN);
  // Its comment names the certificate it was stored for.
  if (item.status !== 0 || !item.stdout.includes(identity.hash)) {
    const secret = (item.status === 0 && find(SAFE_KEYCHAIN, "-w").stdout?.trim()) || crypto.randomBytes(16).toString("base64");
    if (item.status === 0) run("security", ["delete-generic-password", "-s", SAFE_STORAGE, SAFE_KEYCHAIN], { stdio: "ignore" });
    securityWithPassword(["add-generic-password", "-s", SAFE_STORAGE, "-a", SAFE_STORAGE_ACCOUNT, "-j", identity.hash, "-w", secret, "-T", APP, "-T", "/usr/bin/security", SAFE_KEYCHAIN], secret);
  }
  const searchList = userKeychains();
  if (!searchList.includes(SAFE_KEYCHAIN)) run("security", ["list-keychains", "-d", "user", "-s", ...searchList, SAFE_KEYCHAIN]);
}

/** Creates a keychain with a random password, kept beside it, and no auto-lock timeout. */
function createKeychain(keychain, passFile) {
  const pass = newPassphrase();
  fs.writeFileSync(passFile, pass, { mode: 0o600 });
  securityWithPassword(["create-keychain", "-p", pass, keychain], pass);
  run("security", ["set-keychain-settings", keychain]);
}

function requireOp() {
  if (childProcess.spawnSync("op", ["--version"]).status !== 0) {
    throw new Error(
      "1Password CLI not found. Install it (brew install --cask 1password-cli), then in 1Password → Settings → Developer enable \"Integrate with 1Password CLI\".",
    );
  }
}

const openssl = (args, opts = {}) => run("/usr/bin/openssl", args, { stdio: "ignore", ...opts });

/** Writes a signing bundle: the p12 and its passphrase, as one file for 1Password. */
function writeBundle(file, p12, passphrase) {
  const bundle = { schema: BUNDLE_SCHEMA, passphrase, p12: fs.readFileSync(p12).toString("base64") };
  fs.writeFileSync(file, JSON.stringify(bundle) + "\n", { mode: 0o600 });
  return file;
}

/**
 * Reads a signing bundle fetched from 1Password into `tmp`: { p12, passphrase,
 * legacy }. A bare p12 (a bundle from before they carried a passphrase) takes its
 * passphrase from BLACKSAND_T3_SIGNING_PASSPHRASE.
 */
function readBundle(file, tmp) {
  const bytes = fs.readFileSync(file);
  const p12 = path.join(tmp, "blacksand-signing.p12");
  let bundle = null;
  try {
    bundle = JSON.parse(bytes.toString("utf8"));
  } catch {}
  if (bundle !== null) {
    if (bundle?.schema !== BUNDLE_SCHEMA || typeof bundle.passphrase !== "string" || !bundle.passphrase || typeof bundle.p12 !== "string") {
      throw new Error(`"${OP_ITEM}" in 1Password isn't a signing bundle this version reads`);
    }
    fs.writeFileSync(p12, Buffer.from(bundle.p12, "base64"), { mode: 0o600 });
    return { p12, passphrase: bundle.passphrase, legacy: false };
  }
  const passphrase = process.env[LEGACY_PASSPHRASE_ENV];
  if (!passphrase) {
    throw new Error(
      `"${OP_ITEM}" in 1Password was stored before signing bundles carried their passphrase. Set ${LEGACY_PASSPHRASE_ENV} to the passphrase it was made with and run \`blacksand t3 signing import\` again: it stores the bundle again with its passphrase, so you need the variable once. Or replace the item with \`blacksand t3 signing adopt\`.`,
    );
  }
  fs.writeFileSync(p12, bytes, { mode: 0o600 });
  return { p12, passphrase, legacy: true };
}

/** Stores a signing bundle in 1Password as OP_ITEM, replacing the item if `exists`. */
function storeBundle(file, exists, vaultArgs) {
  log(`${exists ? "replacing" : "storing"} "${OP_ITEM}" in 1Password (approve in the 1Password app)`);
  if (exists) run("op", ["document", "edit", OP_ITEM, file, "--file-name", BUNDLE_FILE, ...vaultArgs]);
  else run("op", ["document", "create", file, "--title", OP_ITEM, "--file-name", BUNDLE_FILE, ...vaultArgs]);
}

/**
 * Imports a p12 into the dedicated keychain. A self-signed one is never made trusted: codesign
 * and the Keychain need only the same certificate each time, not one macOS trusts.
 */
function installIdentity(p12, passphrase) {
  if (!fs.existsSync(SIGNING_KEYCHAIN)) createKeychain(SIGNING_KEYCHAIN, SIGNING_KEYCHAIN_PASS);
  const pass = fs.readFileSync(SIGNING_KEYCHAIN_PASS, "utf8").trim();
  securityWithPassword(["unlock-keychain", "-p", pass, SIGNING_KEYCHAIN], pass);
  securityWithPassword(["import", p12, "-k", SIGNING_KEYCHAIN, "-P", passphrase, "-T", "/usr/bin/codesign"], passphrase);
  securityWithPassword(["set-key-partition-list", "-S", "apple-tool:,apple:,codesign:", "-s", "-k", pass, SIGNING_KEYCHAIN], pass, { check: false });
  const identity = signingIdentity();
  if (!identity) throw new Error("certificate imported but codesign still sees no valid identity");
  log(`signing identity ready: ${identity.name} (${identity.hash.slice(0, 10)})`);
}

/** Splits `openssl pkcs12 -nodes` output into PEM blocks with their localKeyID. */
function pemBlocks(text) {
  return [...text.matchAll(/(?:Bag Attributes[\s\S]*?localKeyID: ([0-9A-F ]+)[\s\S]*?)?(-----BEGIN ([A-Z ]+)-----[\s\S]+?-----END \3-----)/g)].map(
    ([, keyId, pem, type]) => ({ keyId: keyId?.trim() ?? null, pem: pem + "\n", type }),
  );
}

const subjectOf = (pem) => capture("/usr/bin/openssl", ["x509", "-in", pem, "-noout", "-subject"]).replace(/^subject=\s*/, "");
const issuerOf = (pem) => capture("/usr/bin/openssl", ["x509", "-in", pem, "-noout", "-issuer"]).replace(/^issuer=\s*/, "");

/** The certificate that issued `certPem`, from the macOS keychains, or null. */
function issuerFromKeychains(certPem, tmp) {
  const issuer = issuerOf(certPem);
  const keychains = [
    path.join(os.homedir(), "Library", "Keychains", "login.keychain-db"),
    "/Library/Keychains/System.keychain",
    "/System/Library/Keychains/SystemRootCertificates.keychain",
  ];
  for (const keychain of keychains) {
    const all = childProcess.spawnSync("security", ["find-certificate", "-a", "-p", keychain], { encoding: "utf8" }).stdout ?? "";
    for (const [pem] of all.matchAll(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g)) {
      const candidate = path.join(tmp, "candidate.pem");
      fs.writeFileSync(candidate, pem + "\n");
      if (subjectOf(candidate) === issuer) return pem + "\n";
    }
  }
  return null;
}

/**
 * Apple's intermediate that issued `certPem`. Xcode doesn't always install the
 * current one (WWDR G3); then it's fetched from the URL in the certificate and
 * kept only if Apple's root, from the macOS trust store, verifies it.
 */
function findIssuer(certPem, tmp) {
  const local = issuerFromKeychains(certPem, tmp);
  if (local) return local;
  const text = capture("/usr/bin/openssl", ["x509", "-in", certPem, "-noout", "-text"]);
  const url = /CA Issuers - URI:(\S+)/.exec(text)?.[1];
  if (!url) throw new Error(`couldn't find the issuing certificate (${issuerOf(certPem)}) in your keychains`);
  log(`fetching Apple's intermediate certificate from ${url}`);
  const der = path.join(tmp, "issuer.der");
  const intermediate = path.join(tmp, "issuer.pem");
  run("curl", ["-fsSL", "--max-time", "30", "-o", der, url]);
  openssl(["x509", "-inform", "DER", "-in", der, "-out", intermediate]);
  if (subjectOf(intermediate) !== issuerOf(certPem)) throw new Error(`${url} isn't the certificate that issued yours`);
  const root = issuerFromKeychains(intermediate, tmp);
  if (!root) throw new Error(`no trusted root for ${subjectOf(intermediate)}`);
  const rootPem = path.join(tmp, "root.pem");
  fs.writeFileSync(rootPem, root);
  openssl(["verify", "-CAfile", rootPem, intermediate]);
  return fs.readFileSync(intermediate, "utf8");
}

/**
 * Takes the Apple Development (or Developer ID) identity Xcode created in the
 * login keychain, bundles it with Apple's intermediate so Macs without Xcode
 * can sign with it. With a vault, 1Password gets a copy.
 */
function adoptAppleIdentity(tmp, vaultArgs) {
  const login = path.join(os.homedir(), "Library", "Keychains", "login.keychain-db");
  // Not validOnly: if Xcode didn't install Apple's current intermediate, the
  // identity isn't "valid" here yet; findIssuer supplies it below.
  const apple = listIdentities(login, { validOnly: false }).filter((id) => APPLE_IDENTITY.test(id.name));
  if (!apple.length) {
    throw new Error(
      "no Apple Development certificate in your login keychain. In Xcode: Settings → Accounts → add your Apple ID → Manage Certificates → + → Apple Development",
    );
  }
  const { name } = apple.find((id) => id.name.startsWith("Developer ID")) ?? apple[0];
  log(`exporting "${name}" from your login keychain (macOS asks to allow the export)`);
  const exported = path.join(tmp, "exported.p12");
  const exportPass = newPassphrase();
  securityWithPassword(["export", "-k", login, "-t", "identities", "-f", "pkcs12", "-P", exportPass, "-o", exported], exportPass);
  const blocks = pemBlocks(
    capture("/usr/bin/openssl", ["pkcs12", "-in", exported, "-nodes", "-passin", `env:${PASS_ENV}`], { maxBuffer: 16 << 20, ...withPass(exportPass) }),
  );
  const cert = blocks.find((block) => {
    if (block.type !== "CERTIFICATE") return false;
    const file = path.join(tmp, "probe.pem");
    fs.writeFileSync(file, block.pem);
    return capture("/usr/bin/openssl", ["x509", "-in", file, "-noout", "-subject"]).includes(`CN=${name}`);
  });
  const key = blocks.find((block) => block.type.endsWith("PRIVATE KEY") && block.keyId && block.keyId === cert?.keyId);
  if (!cert || !key) throw new Error(`couldn't find the certificate and key for "${name}" in the export`);
  const certPem = path.join(tmp, "leaf.pem");
  const keyPem = path.join(tmp, "key.pem");
  const chainPem = path.join(tmp, "chain.pem");
  fs.writeFileSync(certPem, cert.pem);
  fs.writeFileSync(keyPem, key.pem, { mode: 0o600 });
  fs.writeFileSync(chainPem, findIssuer(certPem, tmp));
  const p12 = path.join(tmp, "blacksand-signing.p12");
  const passphrase = newPassphrase();
  openssl(["pkcs12", "-export", "-inkey", keyPem, "-in", certPem, "-certfile", chainPem, "-name", name, "-out", p12, "-passout", `env:${PASS_ENV}`], withPass(passphrase));
  if (vaultArgs.length) {
    const exists = childProcess.spawnSync("op", ["item", "get", OP_ITEM, ...vaultArgs], { stdio: "ignore" }).status === 0;
    storeBundle(writeBundle(path.join(tmp, BUNDLE_FILE), p12, passphrase), exists, vaultArgs);
  }
  return { p12, passphrase };
}

function createSelfSigned(tmp, vaultArgs) {
  const existing = vaultArgs.length ? null : signingIdentity();
  if (existing) throw new Error(`this Mac already signs with ${existing.name}; \`blacksand t3 signing adopt\` replaces it with an Apple Development certificate`);
  if (vaultArgs.length && childProcess.spawnSync("op", ["item", "get", OP_ITEM, ...vaultArgs], { stdio: "ignore" }).status === 0) {
    throw new Error(`"${OP_ITEM}" already exists in 1Password; use \`blacksand t3 signing import\``);
  }
  const cnf = path.join(tmp, "cert.cnf");
  fs.writeFileSync(
    cnf,
    [
      "[req]", "distinguished_name = dn", "x509_extensions = ext", "prompt = no",
      "[dn]", `CN = ${SIGNING_CN}`,
      "[ext]", "basicConstraints = critical,CA:false", "keyUsage = critical,digitalSignature",
      "extendedKeyUsage = critical,codeSigning",
    ].join("\n"),
  );
  const key = path.join(tmp, "key.pem");
  const cert = path.join(tmp, "cert-init.pem");
  const p12 = path.join(tmp, "blacksand-signing.p12");
  const passphrase = newPassphrase();
  openssl(["req", "-x509", "-newkey", "rsa:3072", "-nodes", "-keyout", key, "-out", cert, "-days", "3650", "-config", cnf]);
  openssl(["pkcs12", "-export", "-inkey", key, "-in", cert, "-out", p12, "-passout", `env:${PASS_ENV}`], withPass(passphrase));
  if (vaultArgs.length) storeBundle(writeBundle(path.join(tmp, BUNDLE_FILE), p12, passphrase), false, vaultArgs);
  return { p12, passphrase };
}

async function cmdSigning(opts, sub) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "blacksand-signing-"));
  try {
    if (sub === "status") {
      const identity = signingIdentity();
      console.log(identity ? `signing: ${identity.name} (${identity.hash})` : "signing: not set up (signing required)");
      return;
    }
    const vaultArgs = opts.vault ? ["--vault", opts.vault] : [];
    if (sub === "import" && !opts.vault) throw new Error("signing import reads 1Password; name the vault: blacksand t3 signing import --vault <name>");
    if (opts.vault) requireOp();
    let bundle;
    if (sub === "adopt") {
      bundle = adoptAppleIdentity(tmp, vaultArgs);
    } else if (sub === "init") {
      bundle = createSelfSigned(tmp, vaultArgs);
    } else if (sub === "import") {
      const fetched = path.join(tmp, "fetched");
      log(`fetching "${OP_ITEM}" from 1Password (approve in the 1Password app)`);
      run("op", ["document", "get", OP_ITEM, "--out-file", fetched, ...vaultArgs]);
      bundle = readBundle(fetched, tmp);
    } else {
      throw new Error("usage: blacksand t3 signing adopt|import|init|status [--vault <name>]");
    }
    installIdentity(bundle.p12, bundle.passphrase);
    // A bare p12 imported with the variable's passphrase is stored again as a
    // bundle with it, so the next import needs no variable.
    if (bundle.legacy) storeBundle(writeBundle(path.join(tmp, BUNDLE_FILE), bundle.p12, bundle.passphrase), true, vaultArgs);
    console.log("Builds from the next `blacksand t3 update` on are signed with it.");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------- notifications --

// macOS shows a notification with the icon of the app that sent it, which for a script is
// Script Editor's. This is a small app with ours. Opened any other way, as a click on the
// notification does, it opens T3 Code.
const NOTIFIER = `on run
	set noteTitle to system attribute "BLACKSAND_NOTE_TITLE"
	if noteTitle is "" then
		tell application id "run.blacksand.t3" to activate
	else
		display notification (system attribute "BLACKSAND_NOTE_BODY") with title noteTitle
		delay 1
	end if
end run
`;

/** Builds it once, at `notifier`: macOS remembers what you allowed by its signature. */
function createNotifier(notifier) {
  const dir = path.dirname(notifier), made = path.join(dir, "new.app"), resources = path.join(made, "Contents", "Resources");
  const quiet = { stdio: "ignore", timeout: 60_000 };
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.rmSync(made, { recursive: true, force: true });
  run("osacompile", ["-o", made, "-e", NOTIFIER], quiet);
  const plist = path.join(made, "Contents", "Info.plist");
  for (const [key, type, value] of [["CFBundleIdentifier", "-string", "run.blacksand.t3.notifier"], ["CFBundleName", "-string", path.basename(APP, ".app")], ["LSUIElement", "-bool", "true"]]) {
    run("plutil", ["-replace", key, type, value, plist], quiet);
  }
  // Its own icon would win over the file.
  childProcess.spawnSync("plutil", ["-remove", "CFBundleIconName", plist], quiet);
  fs.rmSync(path.join(resources, "Assets.car"), { force: true });
  fs.copyFileSync(path.join(APP, "Contents", "Resources", "icon.icns"), path.join(resources, "applet.icns"));
  const identity = signingIdentity();
  if (!identity) throw new Error("no signing identity");
  codesign(identity, made);
  fs.renameSync(made, notifier);
}

// --------------------------------------------------------------- launchd --

const agentPlist = (label) => path.join(os.homedir(), "Library", "LaunchAgents", `${label}.plist`);

function removeAgent(label) {
  childProcess.spawnSync("launchctl", ["bootout", `gui/${process.getuid()}`, agentPlist(label)]);
  fs.rmSync(agentPlist(label), { force: true });
}

/** Installs the root-owned daemon plist and (re)starts it; sudo asks for your password unless install.sh just did. */
function installDaemon(content) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "blacksand-daemon-"));
  try {
    const file = path.join(tmp, path.basename(DAEMON_PLIST));
    fs.writeFileSync(file, content);
    run("plutil", ["-lint", "-s", file]);
    run("sudo", ["install", "-o", "root", "-g", "wheel", "-m", "644", file, DAEMON_PLIST]);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  childProcess.spawnSync("sudo", ["launchctl", "bootout", `system/${UPDATE_LABEL}`], { stdio: "ignore" });
  run("sudo", ["launchctl", "bootstrap", "system", DAEMON_PLIST]);
}

function removeDaemon() {
  if (!fs.existsSync(DAEMON_PLIST)) return;
  childProcess.spawnSync("sudo", ["launchctl", "bootout", `system/${UPDATE_LABEL}`], { stdio: "ignore" });
  run("sudo", ["rm", "-f", DAEMON_PLIST]);
}

// --------------------------------------------------------------- platform --

export default {
  name: "macOS",
  installedPath: APP,
  pendingPath: APP_PENDING,
  // Where stage() puts a build it verifies before it installs or becomes the pending one.
  stagedPath: APP_STAGED,

  /** How to run an app bundle's own server: its Electron binary as Node, on the server in app.asar. */
  serverOf(appPath) {
    const macos = path.join(appPath, "Contents", "MacOS");
    const exec = fs.existsSync(macos) ? fs.readdirSync(macos).map((name) => path.join(macos, name))[0] : null;
    const entry = path.join(appPath, "Contents", "Resources", "app.asar", "apps", "server", "dist", "bin.mjs");
    return exec && fs.existsSync(path.join(appPath, "Contents", "Resources", "app.asar")) ? { exec, entry, electron: true } : null;
  },

  /** Whether the desktop app runs from the installed bundle, in any account (servers don't count: lib/platform/app.mjs). */
  isRunning() {
    const processes = childProcess.spawnSync("ps", ["-axww", "-o", "args="], { encoding: "utf8" }).stdout ?? "";
    return processes.split("\n").some((line) => isDesktopCommand(line.trim(), `${APP}/Contents/MacOS/`));
  },

  buildArgs: () => ["--platform", "mac", "--target", "dir", "--arch", process.arch === "arm64" ? "arm64" : "x64", "--keep-stage"],

  beginBuild() {
    const stages = trackStageDirs("mac");
    return {
      tmpdir: stages.tmpdir,
      findArtifact() {
        const [app] = findPaths([path.join(WORK, "release"), ...stages.ours()], (entry) => entry.isDirectory() && entry.name === "T3 Code (blacksand).app");
        if (!app) throw new Error("build finished but no 'T3 Code (blacksand).app' was found");
        return app;
      },
      cleanup: stages.cleanup,
    };
  },

  stage(appPath) {
    fs.mkdirSync(APPS, { recursive: true });
    fs.rmSync(APP_STAGED, { recursive: true, force: true });
    const copied = run("ditto", [appPath, APP_STAGED], { encoding: "utf8", stdio: ["ignore", 2, "pipe"] });
    if (copied.stderr?.trim()) throw new Error(`ditto reported an incomplete app copy: ${copied.stderr.trim().split("\n")[0]}`);
    // Our own artifact; make sure Gatekeeper doesn't treat it as downloaded.
    // Signing runs separately via platform.sign(staged) ONLY after scanArtifact
    // and packaged networkCheck pass (ADR 0006).
    childProcess.spawnSync("xattr", ["-dr", "com.apple.quarantine", APP_STAGED]);
    return APP_STAGED;
  },

  sign(stagedPath = APP_STAGED) {
    sign(stagedPath);
  },

  scanRoots: (staged) => [path.join(staged, "Contents", "Resources")],

  /** The app folders an install or rollback moves between (lib/platform/app.mjs). */
  slots: { installed: APP, previous: APP_PREVIOUS, outgoing: APP_OUTGOING },

  /** After a build went in: nothing more on macOS. */
  afterActivate: setUpSafeStorage,

  launch() {
    if (!fs.existsSync(APP)) throw new Error(`${APP} is not installed; run \`blacksand t3 update\` first`);
    // `open` hands the app the caller's environment; drop what a shell inside the
    // official T3 Code carries (ELECTRON_RUN_AS_NODE would start it as plain Node).
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(ELECTRON_|T3CODE_)/.test(key)));
    run("open", ["-a", APP], { env });
  },

  /**
   * `weekday`: 0 (Sunday) to 6 for weekly, null for daily, "hourly" for every hour.
   * The job also runs whenever a server here drops an update request. `role`
   * "host" (install.sh --role host): a LaunchDaemon running as you, which needs
   * no login; otherwise a LaunchAgent in your login session.
   */
  schedule(hour, weekday = null, { role = "ui" } = {}) {
    ensureRequestDir(UPDATE_REQUESTS);
    const daemon = role === "host" ? { user: os.userInfo().username, home: os.homedir() } : null;
    const content = launchdUpdateJob({
      label: UPDATE_LABEL,
      node: stableNodePath(),
      launcher: LAUNCHER,
      pathEnv: process.env.PATH ?? "/usr/bin:/bin",
      state: STATE,
      requests: UPDATE_REQUESTS,
      hour,
      weekday,
      daemon,
    });
    if (daemon) {
      removeAgent(UPDATE_LABEL);
      installDaemon(content);
      return;
    }
    removeDaemon();
    const plist = agentPlist(UPDATE_LABEL);
    fs.mkdirSync(path.dirname(plist), { recursive: true });
    fs.writeFileSync(plist, content);
    childProcess.spawnSync("launchctl", ["bootout", `gui/${process.getuid()}`, plist]);
    run("launchctl", ["bootstrap", `gui/${process.getuid()}`, plist]);
  },

  unschedule() {
    removeAgent(UPDATE_LABEL);
    removeDaemon();
  },

  /** "LaunchDaemon" or "LaunchAgent", whichever is loaded; false for neither. */
  isScheduled() {
    const loaded = (target) => childProcess.spawnSync("launchctl", ["print", target], { stdio: "ignore" }).status === 0;
    if (loaded(`system/${UPDATE_LABEL}`)) return "LaunchDaemon";
    return loaded(`gui/${process.getuid()}/${UPDATE_LABEL}`) ? "LaunchAgent" : false;
  },

  /** Servers in agent accounts can't fetch this; they copy what the updater publishes (lib/files/ssh-runner-blacksand.sh). */
  shareWithAccounts: (name, content) => publishShared(SHARED_DIR, name, content),

  requestsDir: UPDATE_REQUESTS,

  /** Whether macOS took the notification. It may still not show it (Focus, or a sender you haven't allowed). */
  notify(title, message) {
    if (process.env.BLACKSAND_T3_HEADLESS) return false;
    let first = true;
    try {
      const notifier = path.join(SHARED_STATE, "notifier", path.basename(APP));
      first = !fs.existsSync(notifier);
      if (first) createNotifier(notifier);
      const env = { ...process.env, BLACKSAND_NOTE_TITLE: title, BLACKSAND_NOTE_BODY: message };
      const sent = childProcess.spawnSync(path.join(notifier, "Contents", "MacOS", "applet"), [], { env, stdio: "ignore", timeout: 15_000 });
      if (sent.status !== 0) throw new Error("the notifier didn't run");
    } catch (error) {
      log(`notifying without the app's icon (${error.message.split("\n")[0]})`);
      first = true;
    }
    // macOS asks you to allow a new sender, and drops what it sent before you do.
    if (!first) return true;
    return childProcess.spawnSync("osascript", ["-e", `display notification ${JSON.stringify(message)} with title ${JSON.stringify(title)}`]).status === 0;
  },

  statusLines() {
    const identity = signingIdentity();
    if (!identity) return ["signing:   required (run ./install.sh, or `blacksand t3 signing adopt`)"];
    const note = APPLE_IDENTITY.test(identity.name) ? "" : fs.existsSync(SAFE_KEYCHAIN) ? " (self-signed)" : " (self-signed: Keychain prompts after each update)";
    return [`signing:   ${identity.name} (${identity.hash.slice(0, 10)})${note}`];
  },

  /** Fails fast (<1 s) before fetching/building when no macOS signing identity is configured. */
  checkSigningReady() {
    const identity = signingIdentity();
    if (!identity) {
      throw new Error("no configured signing identity; run ./install.sh, or `blacksand t3 signing adopt`, before updating");
    }
    // Sign something small, so a certificate macOS won't use stops here and not after a build.
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "blacksand-sign-"));
    try {
      const probe = path.join(tmp, "probe");
      fs.copyFileSync("/usr/bin/true", probe);
      patiently(identity, probe, "owner");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  },

  commands: { signing: cmdSigning },
};
