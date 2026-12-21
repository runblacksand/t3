// node --test test/ (deep): self-update over real HTTPS, anonymously. selfUpdate -> publicGit ->
// git's HTTPS transport, routed by a test-only git shim (a proxy and a CA added to `fetch`) into a
// loopback TLS server that plays https://github.com/runblacksand/t3.git with `git http-backend`.
// Protects: the canonical update fetches exactly SELF_URL, takes and verifies the signed tip, and
// never sends credentials: no Authorization header, no credential helper, no GitHub CLI (a `gh` on
// PATH that records any call, no ~/.netrc login), a server that asks for a login gets none, and a
// redirect isn't followed, so nothing is taken. Breaks if self-update starts authenticating,
// follows a redirect, or stops fetching the canonical URL. Deep: a TLS
// server, real git transfers and signed histories.
import { spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { fixture, run } from "./trust-fixtures.mjs";
import { SELF_URL } from "../lib/selfupdate.mjs";

const REPO_PATH = new URL(SELF_URL).pathname; // /runblacksand/t3.git
const realGit = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();

async function sandbox(body, mode = "serve") {
  const f = fixture();
  const bin = path.join(f.dir, "bin");
  fs.mkdirSync(bin);
  const calls = path.join(f.dir, "gh-calls");
  const requests = path.join(f.dir, "requests");
  const cert = path.join(f.dir, "cert.pem");
  const key = path.join(f.dir, "key.pem");
  const made = spawnSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=github.com", "-addext", "subjectAltName=DNS:github.com", "-keyout", key, "-out", cert], { stdio: "ignore" });
  assert.equal(made.status, 0, "openssl made the fixture's certificate");
  // A GitHub CLI that records any call: self-update must never make one.
  fs.writeFileSync(path.join(bin, "gh"), `#!${process.execPath}\nrequire("node:fs").appendFileSync(${JSON.stringify(calls)}, JSON.stringify(process.argv.slice(2)) + "\\n");\n`, { mode: 0o755 });
  const server = spawn(process.execPath, ["--input-type=module", "-e", `
    import https from "node:https"; import http from "node:http"; import net from "node:net"; import fs from "node:fs"; import { spawnSync } from "node:child_process";
    const server = https.createServer({ key: fs.readFileSync(${JSON.stringify(key)}), cert: fs.readFileSync(${JSON.stringify(cert)}) }, (req, res) => {
      fs.appendFileSync(${JSON.stringify(requests)}, JSON.stringify({ url: req.url, authorization: req.headers.authorization ?? null }) + "\\n");
      if (${JSON.stringify(mode)} === "login") { res.writeHead(401, { "www-authenticate": 'Basic realm="fixture"' }); res.end(); return; }
      if (${JSON.stringify(mode)} === "redirect" && req.url.startsWith(${JSON.stringify(REPO_PATH + "/")})) { res.writeHead(301, { location: req.url.replace(${JSON.stringify(REPO_PATH)}, "/other/repo.git") }); res.end(); return; }
      const chunks = []; req.on("data", (c) => chunks.push(c)); req.on("end", () => {
        const u = new URL(req.url, "https://github.com");
        if (!u.pathname.startsWith(${JSON.stringify(REPO_PATH + "/")}) && !(${JSON.stringify(mode)} === "redirect" && u.pathname.startsWith("/other/repo.git/"))) { res.writeHead(404); res.end(); return; }
        const r = spawnSync(${JSON.stringify(realGit)}, ["http-backend"], { input: Buffer.concat(chunks), env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_PROJECT_ROOT: ${JSON.stringify(f.dir)}, GIT_HTTP_EXPORT_ALL: "1", PATH_INFO: u.pathname.replace(${JSON.stringify(REPO_PATH)}, "/origin").replace("/other/repo.git", "/origin"), QUERY_STRING: u.search.slice(1), REQUEST_METHOD: req.method, CONTENT_TYPE: req.headers["content-type"] ?? "" } });
        const split = r.stdout.indexOf("\\r\\n\\r\\n"); let status = 200; const h = {};
        for (const line of r.stdout.subarray(0, split).toString().split("\\r\\n")) { const cut = line.indexOf(":"); const k = line.slice(0, cut); const v = line.slice(cut + 1).trim(); if (k.toLowerCase() === "status") status = parseInt(v); else h[k] = v; }
        res.writeHead(status, h); res.end(r.stdout.subarray(split + 4));
      });
    });
    server.listen(0, "127.0.0.1", () => {
      const proxy = http.createServer();
      proxy.on("connect", (req, client, head) => {
        if (req.url !== "github.com:443") { client.destroy(); return; }
        const socket = net.connect(server.address().port, "127.0.0.1", () => { client.write("HTTP/1.1 200 Connection Established\\r\\n\\r\\n"); if (head.length) socket.write(head); client.pipe(socket); socket.pipe(client); });
        socket.on("error", () => client.destroy()); client.on("error", () => socket.destroy());
      });
      proxy.listen(0, "127.0.0.1", () => console.log(proxy.address().port));
    });
  `], { stdio: ["ignore", "pipe", "pipe"] });
  let errors = "";
  server.stderr.on("data", (c) => (errors += c));
  const port = await new Promise((resolve, reject) => {
    server.stdout.once("data", (c) => resolve(Number(c.toString().trim())));
    server.once("exit", (code) => reject(new Error(`TLS fixture exited ${code}: ${errors}`)));
  });
  // The shim adds the proxy and the fixture's CA to HTTPS fetches only; everything else is the real git.
  fs.writeFileSync(path.join(bin, "git"), `#!${process.execPath}\nconst { spawnSync } = require("node:child_process"); const args = process.argv.slice(2); const i = args.indexOf("fetch");\nif (i !== -1 && args.slice(i).some((x) => x.startsWith("https://"))) args.splice(i, 0, "-c", ${JSON.stringify(`http.proxy=http://127.0.0.1:${port}`)}, "-c", ${JSON.stringify(`http.sslCAInfo=${cert}`)});\nconst r = spawnSync(${JSON.stringify(realGit)}, args, { stdio: "inherit", env: process.env }); process.exit(r.status ?? 1);\n`, { mode: 0o755 });
  const saved = { ...process.env };
  // A token in the environment, and a GitHub CLI config, that must never be used.
  // And a ~/.netrc login for github.com, which libcurl would send to a server that asks.
  fs.writeFileSync(path.join(f.dir, ".netrc"), "machine github.com login fixture password test-only-netrc-DO-NOT-USE\n", { mode: 0o600 });
  Object.assign(process.env, { PATH: `${bin}:${process.env.PATH}`, HOME: f.dir, NETRC: path.join(f.dir, ".netrc"), GH_TOKEN: "test-only-token-DO-NOT-USE", GITHUB_TOKEN: "test-only-token-DO-NOT-USE", GH_CONFIG_DIR: path.join(f.dir, "gh") });
  run(f.clone, ["remote", "set-url", "origin", SELF_URL]);
  try {
    await body({ f, calls, requests });
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
    server.kill("SIGTERM");
    await new Promise((resolve) => server.once("exit", resolve));
  }
}

const records = (file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map((x) => JSON.parse(x)) : []);

test("the canonical update fetches SELF_URL anonymously over HTTPS, then verifies and takes the signed tip", async () => {
  await sandbox(async ({ f, calls, requests }) => {
    const tip = f.commit(f.owner, { "lib/delivery.mjs": "// fixture\n" }, "fixture");
    assert.equal(await f.update({ remote: null }), "updated", f.logs.join("\n"));
    assert.equal(f.head(), tip);
    const seen = records(requests);
    assert.ok(seen.length > 0, "the fetch reached the fixture");
    assert.ok(seen.every((r) => r.url.startsWith(`${REPO_PATH}/`)), JSON.stringify(seen));
    assert.ok(seen.every((r) => r.authorization === null), "no request carried credentials");
    assert.deepEqual(records(calls), [], "the GitHub CLI was never called");
  });
});

test("a server that asks for a login gets none: nothing is sent, nothing is taken", async () => {
  await sandbox(async ({ f, calls, requests }) => {
    const before = f.head();
    f.commit(f.owner, { "lib/delivery.mjs": "// fixture\n" }, "fixture");
    assert.equal(await f.update({ remote: null }), "skipped");
    assert.equal(f.head(), before);
    assert.match(f.logs.at(-1), /self-update skipped: couldn't fetch/);
    const seen = records(requests);
    assert.ok(seen.length > 0);
    assert.ok(seen.every((r) => r.authorization === null), "no request carried credentials");
    assert.deepEqual(records(calls), [], "the GitHub CLI was never called");
    assert.doesNotMatch(f.logs.join("\n"), /test-only-token/);
  }, "login");
});

test("a redirect is not followed: nothing outside SELF_URL is asked for, nothing is taken", async () => {
  await sandbox(async ({ f, requests }) => {
    const before = f.head();
    f.commit(f.owner, { "lib/delivery.mjs": "// fixture\n" }, "fixture");
    assert.equal(await f.update({ remote: null }), "skipped");
    assert.equal(f.head(), before);
    const seen = records(requests);
    assert.ok(seen.length > 0, "the fetch reached the fixture");
    assert.ok(seen.every((r) => r.url.startsWith(`${REPO_PATH}/`)), JSON.stringify(seen));
  }, "redirect");
});
