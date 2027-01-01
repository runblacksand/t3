// node --test test/*.test.mjs: the slimmed strip rules fit upstream, stay strict
// when upstream moves, and enforce every privacy and execution barrier.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { gunzipSync } from "node:zlib";

import { checkSourceHosts, isReservedHost } from "../lib/build.mjs";
import { featureIndex } from "../lib/features.mjs";
import { makeRules } from "../lib/rules.mjs";
import { applyRules, defuseHosts, findAbsentViolations } from "../lib/strip-engine.mjs";

const rules = makeRules({ updater: { node: "/usr/bin/node", launcher: "/opt/t3b/bin/t3", path: "/usr/bin" }, build: null });
const byId = new Map(rules.map((rule) => [rule.id, rule]));
const index = featureIndex(rules);

function quiet(fn) {
  const log = console.log;
  console.log = () => {};
  try {
    return fn();
  } finally {
    console.log = log;
  }
}

function apply(id, source, rule = byId.get(id)) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "t3b-strip-rules-"));
  try {
    fs.mkdirSync(path.join(root, path.dirname(rule.file)), { recursive: true });
    fs.writeFileSync(path.join(root, rule.file), source);
    const failures = quiet(() => applyRules(root, [rule]));
    return { out: fs.readFileSync(path.join(root, rule.file), "utf8"), failures };
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const applies = (id, source) => {
  const { out, failures } = apply(id, source);
  assert.deepEqual(failures.map((failure) => failure.message), [], `${id} should apply`);
  return out;
};
const drifts = (id, source, pattern) => {
  const { failures } = apply(id, source);
  assert.equal(failures.length, 1, `${id} should stop`);
  if (pattern) assert.match(failures[0].message, pattern);
};

test("parallel packaging joins the monitor build before moving it into the copied resources", () => {
  const id = "build/parallel-monitor";
  const bundle = `  if (!options.skipBuild) {
    yield* Effect.log("[desktop-artifact] Building desktop/server/web artifacts...");
    yield* buildDesktopBundlesUnlocked(repoRoot, appVersion, options.verbose);
  }`;
  const stage = `  yield* stageResourceMonitor({
    repoRoot,
    stageResourcesDir,
    platform: options.platform,
    arch: options.arch,
    verbose: options.verbose,
  });`;
  const command = '  const spawnCommand = yield* resolveSpawnCommand("vp", ["run", "build:desktop"]);';
  const source = [command, bundle, "  yield* fs.copy(distDirs.desktopResources, stageResourcesDir);", stage].join("\n");
  const out = applies(id, source);
  assert.match(out, /yield\* Effect\.all\(\[[\s\S]*buildDesktopBundlesUnlocked[\s\S]*stageResourceMonitor[\s\S]*stageResourcesDir: monitorRoot[\s\S]*concurrency: 2/);
  assert.match(out, /fs\.copy\(distDirs\.desktopResources, stageResourcesDir\);[\s\S]*fs\.rename\(path\.join\(monitorRoot, "resource-monitor"\), monitorDestination\)/);
  assert.match(out, /joinOnly = desktopReady && process.env.BLACKSAND_T3_REUSE_SERVER === "1" && process.env.BLACKSAND_T3_REUSE_WEB === "1"/);
  assert.match(out, /joinOnly\s*\? yield\* resolveSpawnCommand\("node", \["apps\/server\/scripts\/cli.ts", "build", "--bundle-ready"\]/);
  assert.match(out, /desktopReady \? \["run", "--filter", "t3", "build"\] : \["run", "build:desktop"\]/);
  drifts(id, source.replace(command, ""));
  assert.equal(out.match(/stageResourceMonitor\(/g).length, 1);
  drifts(id, source + "\n" + stage);
  drifts(id, source.replace("buildDesktopBundlesUnlocked", "buildChanged"));
});

test("parallel tasks fall back together and always require fresh web and server outputs before the client copy", () => {
  const ids = ["targets", "desktop", "server", "client-copy", "monitor", "web"].map((part) => "build/parallel-" + part);
  for (const id of ids) {
    assert.equal(index.get(id), "parallel-build");
    const source = byId.get(id).edits.map((edit) => edit.find).join("\n");
    drifts(id, source + "\n" + source);
  }
  drifts(ids[0], '"build:desktop": "vp run --filter @t3tools/desktop build"');
  for (const helper of ["", "node scripts/build-mac-modifier-pair.ts && "]) {
    const command = `          "node scripts/build-browser-secret.mjs && ${helper}node scripts/build-preview-annotation-css.mjs && vp pack",\n`;
    const desktop = `${command}        dependsOn: ["t3#build"],\n        cache: false,\n`;
    assert.equal(applies(ids[1], desktop), `${command}        cache: false,\n`);
    drifts(ids[1], desktop.repeat(2));
    drifts(ids[1], desktop.replace("t3#build", "t3#other"));
  }
  const task = applies(ids[2], `        build: {
          command: "node scripts/cli.ts build",
          dependsOn: ["@t3tools/web#build"],
          cache: false,`);
  assert.match(task, /"blacksand-server": \{\s*command: "node --run build:bundle",\s*cache: false/);
  assert.match(task, /build --bundle-ready",\s*dependsOn: \[/);
  assert.match(task, /REUSE_WEB === "1" \? \[\] : \["@t3tools\/web#build"\]/);
  assert.match(task, /REUSE_SERVER === "1" \? \[\] : \["blacksand-server"\]/);
  const cli = applies(ids[3], byId.get(ids[3]).edits.map((edit) => edit.find).join("\n"));
  assert.match(cli, /bundleReady: Flag\.Boolean\("bundle-ready"\)\.pipe\(Flag\.withDefault\(false\)\)/);
  assert.match(cli, /if \(!config\.bundleReady\) yield\* runCommand/);
});

test("the web never looks up T3's npm releases through a server", () => {
  const source =
    "  return config.environment.capabilities.npmReleaseLookup === true\n" +
    "    ? null\n" +
    "    : new ServerNpmReleaseError({\n" +
    "        reason: msg(\n" +
    '          "This server does not support registry lookups. Update it before switching tracks.",\n' +
    "        ),\n" +
    "      });\n";
  const out = applies("web/no-npm-release-poll", source);
  assert.match(out, /return new ServerNpmReleaseError\(/);
  assert.doesNotMatch(out, /npmReleaseLookup/);
  drifts("web/no-npm-release-poll", source.replace("npmReleaseLookup", "releaseLookup"));
});

test("the server answers every npm release lookup itself, never with npm or the registry", () => {
  const source = 'import * as NpmRelease from "./cloud/npmRelease.ts";\nconst layer = live.pipe(\n).pipe(Layer.provide(NpmRelease.layer));\n';
  const out = applies("server/no-npm-release-lookup", source);
  assert.match(out, /Layer\.succeed\(\n\s+NpmRelease\.NpmRelease,/);
  assert.doesNotMatch(out, /Layer\.provide\(NpmRelease\.layer\)/);
  drifts("server/no-npm-release-lookup", source.replace("NpmRelease.layer", "NpmRelease.live"));
});

test("no GitHub star prompt, and no automatic GitHub check behind it", () => {
  const source = 'import { recordPromptSent } from "../GitHubStarPrompt";\nfunction send() {\n        void recordPromptSent(environmentId);\n}\n';
  const out = applies("web/no-github-star-check", source);
  assert.doesNotMatch(out, /recordPromptSent|GitHubStarPrompt/);
  drifts("web/no-github-star-check", source.replace("recordPromptSent(environmentId)", "recordPromptSent()"));
});

test("packages/tailscale never mutates Tailscale Serve configuration", () => {
  const source =
    'export const ensureTailscaleServe = Effect.fn("tailscale.ensureTailscaleServe")(function* (input: {\n' +
    "  return yield* runTailscaleCommand(args, TAILSCALE_SERVE_TIMEOUT);\n" +
    "});\n" +
    "export const disableTailscaleServe = () => {\n" +
    "  return yield* runTailscaleCommand(\n" +
    "    tailscaleServeOffArgs({\n" +
    "      servePort: input.servePort ?? DEFAULT_TAILSCALE_SERVE_PORT,\n" +
    '      mount: input.mount ?? "/",\n' +
    "    })!,\n" +
    "    TAILSCALE_SERVE_TIMEOUT,\n" +
    "  );\n" +
    "};\n" +
    "export const disableTailscaleServeTcp = (servePort: number) =>\n" +
    "  runTailscaleCommand(tailscaleServeOffArgs({ servePort })!, TAILSCALE_SERVE_TIMEOUT);\n";
  const out = applies("server/no-tailscale-serve-config", source);
  assert.doesNotMatch(out, /runTailscaleCommand\(/);
  assert.match(out, /blacksandRefuseTailscaleServe/);
  assert.equal(index.get("server/no-tailscale-serve-config"), undefined);
});

test("unfamiliar hosts in comments and unshipped files are made dead, and the host scan still stops live ones", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "t3-defuse-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dirs = ["apps/desktop", "apps/server", "apps/web", "packages"];
  const known = new Set(["github.com"]);
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  };
  const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
  const defuse = () => defuseHosts(root, dirs, (host) => !isReservedHost(host) && !known.has(host));
  for (const dir of dirs) fs.mkdirSync(path.join(root, dir), { recursive: true });

  write("packages/shared/src/rtf.ts", "// https://www.unicode.org/symbol.txt\n * see https://spec.dev/a and https://github.com/b\nconst a = 1;\n");
  write("packages/client-runtime/stories/Any.story.ts", 'const lan = "http://192.168.1.62:3773";\nconst v6 = "http://[fd00::1]:80/x";\nconst t = `https://${id}.other.dev/y`;\n');
  write("packages/client-runtime/testkit/story/Help.ts", '"https://git.other.dev/pull/1"');
  write("apps/server/benchmarks/Wire.ts", '"https://bench.ts.net/"');
  write("apps/server/src/provider/testFixtures/wire.json", '{"url":"https://files.other.dev/a"}');
  assert.equal(defuse().length, 8);
  assert.equal(read("packages/shared/src/rtf.ts"), "// https://www.unicode.org.invalid/symbol.txt\n * see https://spec.dev.invalid/a and https://github.com/b\nconst a = 1;\n");
  assert.equal(read("packages/client-runtime/stories/Any.story.ts"), 'const lan = "http://192.168.1.62.invalid:3773";\nconst v6 = "http://defused.invalid/x";\nconst t = `https://${id}.other.dev.invalid/y`;\n');
  assert.deepEqual(checkSourceHosts(root, known), ["github.com"]);
  assert.equal(defuse().length, 0, "a second pass changes nothing");

  // Code is never touched, so the gate still stops it: a trailing comment's line, a string, a block's body.
  const live = 'fetch("https://live.dev/a"); // https://note.dev\n/*\nhttps://bare.dev/b\n*/\n';
  write("apps/web/src/live.ts", live);
  assert.equal(defuse().length, 0);
  assert.equal(read("apps/web/src/live.ts"), live);
  assert.throws(() => checkSourceHosts(root, known), (error) => {
    assert.equal(error.needs, "maintainer");
    assert.deepEqual(error.hosts.map(({ host }) => host), ["bare.dev", "live.dev", "note.dev"]);
    return true;
  });
  // Code disguised as a comment line ends up dead, not hidden.
  write("apps/web/src/live.ts", '*/ fetch("https://live.dev/a");\n');
  defuse();
  assert.equal(read("apps/web/src/live.ts"), '*/ fetch("https://live.dev.invalid/a");\n');
});

test("sample addresses in shown text go to a reserved name, and any that code could use still stop", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "t3-sample-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dirs = ["apps/desktop", "apps/server/src", "apps/web", "packages"];
  for (const dir of dirs) fs.mkdirSync(path.join(root, dir), { recursive: true });
  const known = new Set(["example.com", "api.example.com"]);
  const file = path.join(root, "apps/server/src/a.ts");
  const run = (text) => {
    fs.writeFileSync(file, text);
    defuseHosts(root, dirs, (host) => !isReservedHost(host) && !known.has(host));
    let held = [];
    try {
      checkSourceHosts(root, known);
    } catch (error) {
      held = error.hosts.map(({ host }) => host);
    }
    return { out: fs.readFileSync(file, "utf8"), held };
  };

  for (const [text, out] of [
    // Nightly 6787's proxy hint and Bitbucket's placeholder.
    ["`such as http://proxy.example.com:8080, and percent-encode`", "`such as http://proxy.example:8080/, and percent-encode`"],
    ['{ placeholder: "https://bitbucket.example.com" }', '{ placeholder: "https://bitbucket.example/" }'],
    ['<Input placeholder="https://example.net" />', '<Input placeholder="https://site.example/" />'],
    ['"Use wss://user:pw@Git.Example.ORG:1/x, or https://git.example.com?q"', '"Use wss://user:pw@Git.example:1/x, or https://git.example?q"'],
  ]) {
    assert.deepEqual(run(text), { out, held: [] }, text);
    assert.equal(run(out).out, out, "a second pass changes nothing");
  }
  // Text after the name can't become the host.
  assert.equal(new URL(/https:[^"]+/.exec(run('"see https://git.example.com,tag@collector.dev/x"').out)[0]).hostname, "git.example");

  // A URL code could use stays for the review, however it's joined up.
  for (const text of [
    '"https://git.example.com"',
    'fetch("https://git.example.com/x")',
    '"https://git.example.com,tag@collector.dev/x"',
    '"https://git.example.com\\x40collector.dev/x"',
    '"https://git.example.com"\n  + ".collector.dev/"',
    'new URL("https://git.example.com").origin + ".collector.dev/"',
    '"https://git.example.com".replace(/\\/+$/, "") + ".collector.dev/"',
    "`see https://${id}.git.example.com/x`",
    "`see https://git.example.com:${port}/x`",
  ]) assert.deepEqual(run(text), { out: text, held: ["git.example.com"] }, text);
  for (const [text, host] of [
    ['"see https://git.example.com.collector.dev/"', "git.example.com.collector.dev"],
    ['"see https://git.example.com@collector.dev/"', "collector.dev"],
    ['"see https://notexample.com/"', "notexample.com"],
    ['"see https://example.community/"', "example.community"],
  ]) assert.deepEqual(run(text), { out: text, held: [host] }, text);

  // A listed sample host was reviewed as it is, so it stays.
  assert.equal(run('"https://api.example.com/"').out, '"https://api.example.com/"');
});

test("an address in a sentence that is only compared goes dead and is reported, and any other still stops", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "t3-compared-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dirs = ["apps/desktop", "apps/server/src", "apps/web", "packages"];
  for (const dir of dirs) fs.mkdirSync(path.join(root, dir), { recursive: true });
  const file = path.join(root, "apps/server/src/a.ts");
  const run = (text) => {
    fs.writeFileSync(file, text);
    const dead = defuseHosts(root, dirs, (host) => !isReservedHost(host));
    let held = [];
    try { checkSourceHosts(root, new Set()); } catch (error) { held = error.hosts.map(({ host }) => host); }
    return { out: fs.readFileSync(file, "utf8"), held, compared: dead.filter(({ compared }) => compared).map(({ host }) => host) };
  };
  // Nightly 7124's own line, then the forms a formatter makes of it.
  for (const text of [
    '  if (\n    intro !==\n    "Learn more about [Vercel for GitHub](https://vercel.link/github-learn-more)."\n  ) {\n',
    'if (body === "See https://vercel.link/a") return true;\n',
    "const routine = body !== 'See https://vercel.link/a' && other;\n",
  ]) assert.deepEqual(run(text), { out: text.replace("vercel.link", "vercel.link.invalid"), held: [], compared: ["vercel.link"] }, text);

  for (const text of [
    'if (url === "https://vercel.link/a") open(url);\n', // the whole string is an address
    'fetch("See https://vercel.link/a");\n',
    'const text = "See https://vercel.link/a";\n',
    'if (text = "See https://vercel.link/a") open(text);\n', // assigned
    'const f = (x) => "See https://vercel.link/a";\n',
    'if (n >= "See https://vercel.link/a") go();\n',
    'if (x === "See https://vercel.link/a" + y) go();\n', // joined
    'if (x ===\n  "See https://vercel.link/a"\n  + y) go();\n',
    'if (x === "See https://vercel.link/a".slice(4)) go();\n',
    'x === "See https://vercel.link/a", open("https://vercel.link/a");\n',
    'if (x === "See https://vercel.link") go();\n', // text joined on could extend the host
    'if (x === `See https://vercel.link/a`) go();\n',
    'if (x === "a") open("See https://vercel.link/a");\n',
    'if (x === "a \\" https://vercel.link/a") go();\n',
  ]) assert.deepEqual(run(text), { out: text, held: ["vercel.link"], compared: [] }, text);
  // One harmless use doesn't excuse another.
  const both = run('if (x === "See https://vercel.link/a") fetch("https://vercel.link/b");\n');
  assert.deepEqual([both.held, both.compared], [["vercel.link"], ["vercel.link"]]);
});

test("stock release downloads and paginated lookups use only the disabled base URL", () => {
  const id = "shared/no-stock-releases";
  const source =
    "const CLI_RELEASE_DEFAULT_BASE_URL = `https://github.com/${CLI_RELEASE_REPOSITORY}/releases/download`;\n" +
    '  return `${(baseUrl?.trim() || CLI_RELEASE_DEFAULT_BASE_URL).replace(/\\/+$/, "")}/v${version}`;\n' +
    "  return `https://api.github.com/repos/${CLI_RELEASE_REPOSITORY}/releases?per_page=${pageSize}&page=${page}`;\n";
  const out = applies(id, source);
  assert.doesNotMatch(out, /github\.com|baseUrl\?\.trim/);
  assert.ok(out.includes('const CLI_RELEASE_DEFAULT_BASE_URL = "https://stock-releases-disabled-by-blacksand.invalid";'));
  assert.ok(out.includes("return `${CLI_RELEASE_DEFAULT_BASE_URL}/releases?per_page=${pageSize}&page=${page}`;"));
  drifts(id, source.replace("pageSize", "limit"));
});

test("the desktop omits both the Windows registry reader and its native runtime dependencies", () => {
  const reader = "desktop/no-windows-path-reader";
  const packages = "desktop/no-koffi-packages";
  assert.equal(index.get(reader), undefined);
  assert.equal(index.get(packages), undefined);
  const source = `import { WindowsPathRegistry, makeWindowsPathReader } from "@t3tools/shared/shell";
const layerDesktopShellEnvironment = DesktopShellEnvironment.layer.pipe(
  Layer.provide(
    Layer.succeed(
      WindowsPathRegistry,
      makeWindowsPathReader(() => import("koffi")),
    ),
  ),
);
`;
  // Nightly 7124 names the registry layer once and gives it to the t3 command's installer too.
  const shared = `import { WindowsPathRegistry, makeWindowsPathReader } from "@t3tools/shared/shell";
const layerWindowsPathRegistry = Layer.succeed(
  WindowsPathRegistry,
  makeWindowsPathReader(() => import("koffi")),
);
const layerDesktopShellEnvironment = DesktopShellEnvironment.layer.pipe(
  Layer.provide(layerWindowsPathRegistry),
);
  DesktopCliCommand.layer.pipe(
    Layer.provide(layerWindowsPathRegistry),
`;
  for (const shape of [source, shared]) {
    const out = applies(reader, shape);
    assert.match(out, /Layer\.succeed\(\s*WindowsPathRegistry,\s*undefined,\s*\)/);
    assert.doesNotMatch(out, /koffi|makeWindowsPathReader/);
    drifts(reader, shape.replace('import("koffi")', "loadNative()"));
    drifts(reader, shape + 'const second = makeWindowsPathReader(() => import("koffi"));\n');
  }
  const deps = '  "ffi-rs",\n  "koffi",\n  "@koromix/",\n  "@yuuang/",\n';
  assert.equal(applies(packages, deps), '  "ffi-rs",\n  "@yuuang/",\n');
  drifts(packages, deps.replace("@koromix/", "@other/"));
});

test("the desktop bundle never compiles the Apple Speech helper, and keeps every other build step", () => {
  const id = "speech/no-apple-speech-build";
  assert.equal(index.get(id), undefined);
  const before = '          "node scripts/build-browser-secret.mjs && ';
  const speech = "node scripts/build-apple-speech.mjs && ";
  const after = 'node scripts/build-preview-annotation-css.mjs && vp pack",\n';
  for (const extra of ["", "node scripts/build-mac-modifier-pair.ts && "]) {
    assert.equal(applies(id, before + speech + extra + after), before + extra + after);
    drifts(id, before + extra + after);
    drifts(id, (before + speech + extra + after).repeat(2));
  }
  drifts(id, `${before + speech}node scripts/build-other.mjs && ${after}`);
});

test("a held update keeps its tooltip, button and popover, whatever upstream's own texts say", () => {
  const id = "web/blacksand-sidebar-update-drift";
  const rule = byId.get(id);
  const edits = rule.edits.filter(({ find }) => /^ {2}const (?:tooltip|showReleaseNotesPopover) |^ {4}: runsEverything\n/.test(find));
  assert.equal(edits.length, 3);
  // Nightly 6787's summary, and 7124's text for a server that refused the update.
  for (const summary of ["    ? everything.summary\n", "    ? showsRefusalOnly\n      ? gt`Update available`\n      : everything.summary\n"]) {
    const source =
      `  const tooltip = runsEverything\n${summary}    : showUpdateDetails;\n` +
      "  const disabled = showCheckIcon\n    ? true\n    : runsEverything\n      ? false\n      : showUpdateDetails;\n" +
      "  const showReleaseNotesPopover =\n    !isRunningEverything && shouldUseSidebarUpdateReleaseNotesPopover(showUpdateDetails, state);\n";
    const { out, failures } = apply(id, source, { ...rule, edits });
    assert.deepEqual(failures, []);
    assert.ok(out.startsWith(`  const tooltip = iconStatus === "needs-rules"\n    ? review.tooltip\n    : runsEverything\n${summary}`));
    assert.match(out, /: iconStatus === "needs-rules" \|\| runsEverything\n {6}\? false\n/);
    assert.match(out, /iconStatus !== "needs-rules" && !isRunningEverything && shouldUse/);
    assert.match(out, /const showDriftPopover = !isRunningEverything && !showReleaseNotesPopover && hasDriftHold;/);
    for (const { find } of edits) assert.equal(apply(id, source.replace(find, ""), { ...rule, edits }).failures.length, 1);
  }
});

test("the hold's own check-again button drives whichever provider-check state upstream has", () => {
  const id = "web/blacksand-sidebar-update-drift";
  const rule = byId.get(id);
  const edits = rule.edits.filter(({ alternatives }) => alternatives);
  assert.equal(edits.length, 1);
  const old = '  const [providerCheck, setProviderCheck] = useState<"button" | "dialog" | null>(null);\n';
  const split = "  const [isCheckingProviders, setIsCheckingProviders] = useState(false);\n";
  const run = (source) => apply(id, source, { ...rule, edits });
  assert.match(run(old).out, /const setHoldCheckingProviders = \(on: boolean\) => setProviderCheck\(on \? "button" : null\);\n$/);
  assert.match(run(split).out, /const setHoldCheckingProviders = setIsCheckingProviders;\n$/);
  for (const source of ["", old + split, old + old, split.replace("false", "true")]) assert.equal(run(source).failures.length, 1, source);
  // No other edit may call upstream's setters, which only the typecheck of a real build would catch.
  const others = rule.edits.filter((edit) => !edits.includes(edit)).map(({ replace }) => replace).join("\n");
  assert.match(others, /setHoldCheckingProviders\(true\)[\s\S]*setHoldCheckingProviders\(false\)/);
  assert.doesNotMatch(others, /setProviderCheck|setIsCheckingProviders/);
});

test("the packaged icon is ours: upstream's compiled one and its name are left out", () => {
  const id = "desktop/app-icon-liquid-glass";
  const rule = byId.get(id);
  const [icon, catalog, name] = rule.edits;
  const pin = JSON.parse(fs.readFileSync(new URL("./fixtures/pin-file-digests.json", import.meta.url), "utf8"));
  for (const edit of [catalog, name]) assert.ok(edit.absentIn.includes(pin.files[rule.file]));
  const source = `${icon.find}\n${catalog.find}      extendInfo: {\n${name.find}        NSOther: true,\n      },\n`;
  const out = applies(id, source);
  assert.equal(out, `${icon.replace}\n      extendInfo: {\n        NSOther: true,\n      },\n`);
  drifts(id, source.replace('to: "Assets.car"', 'to: "Other.car"'));
  drifts(id, source.replace(name.find, ""), /none of the audited upstream versions/);
});

test("vercel.link leaves the one comparison that names it, and stays unfamiliar everywhere else", (t) => {
  const id = "server/no-vercel-link-host";
  const rule = byId.get(id);
  assert.equal(index.get(id), undefined);
  const known = new Set(fs.readFileSync(new URL("../lib/known-hosts.txt", import.meta.url), "utf8").split("\n").map((line) => line.replace(/#.*/, "").trim()));
  assert.ok(known.has("github.com"));
  assert.ok(![...known].some((host) => host.includes("vercel.link")), "the address isn't allowed");

  const intro = "The latest updates on your projects. Learn more about [Vercel for GitHub](https://vercel.link/github-learn-more).";
  const source = `  const [, intro, ...lines] = body.split(/\\r?\\n/);\n  if (\n    intro !==\n    "${intro}"\n  ) {\n    return false;\n  }\n`;
  const out = applies(id, source);
  assert.doesNotMatch(out, /vercel\.link/);

  // The same comments are recognized as before, and no others.
  const pattern = /^ {4}!\/(.+)\/\.test\(intro \?\? ""\)$/m.exec(out);
  assert.ok(pattern, out);
  const routine = new RegExp(pattern[1]);
  assert.ok(routine.test(intro));
  for (const other of ["", `${intro} Deployment failed.`, `Failed. ${intro}`, intro.replace("latest", "failed"), intro.replace("github-learn-more", "other"), intro.replace("https:", "http:"), intro.replace("vercel.link", "a.dev/b")]) {
    assert.ok(!routine.test(other), other);
  }

  // Changed wording or a second copy stops the update. Only the two audited files may lack it.
  drifts(id, source.replace("latest", "newest"));
  drifts(id, source + source);
  drifts(id, "const other = 1;\n", /none of the audited upstream versions/);
  const pin = JSON.parse(fs.readFileSync(new URL("./fixtures/pin-file-digests.json", import.meta.url), "utf8"));
  assert.ok(rule.edits[0].absentIn.includes(pin.files[rule.file]));

  // The host gate itself is unchanged: any real use is still held.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "t3-vercel-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const dir of ["apps/desktop", "apps/server/src", "apps/web", "packages"]) fs.mkdirSync(path.join(root, dir), { recursive: true });
  const file = path.join(root, "apps/server/src/a.ts");
  fs.writeFileSync(file, out);
  checkSourceHosts(root, known);
  for (const use of ['fetch("https://vercel.link/github-learn-more");\n', 'openExternal("https://vercel.link/x");\n', source]) {
    fs.writeFileSync(file, out + use);
    assert.throws(() => checkSourceHosts(root, known), (error) => error.needs === "maintainer" && error.hosts.some(({ host }) => host === "vercel.link"), use);
  }
});

test("desktop background polls cannot start builds, while explicit downloads remain", () => {
  const id = "desktop/updater-manual-checks-only";
  const source = `import * as ElectronUpdater from "../electron/ElectronUpdater.ts";
    allowDowngrade: boolean,
  ) {
    const restoreDowngrade = yield* electronUpdater.allowDowngrade;
    if (allowDowngrade && !manualInstall) yield* electronUpdater.setAllowDowngrade(true);
    return yield* electronUpdater
      .checkForUpdates(manualInstall)
      .pipe(
      return yield* runUpdaterCheck(allowDowngrade).pipe(
      checkForUpdates("channel-change", "held")
    if (!(yield* checkForUpdates(poller))) return;
    if (yield* networkCost.isMetered()) return;
    yield* downloadAvailableUpdate("background");
      const result = yield* downloadAvailableUpdate("explicit");
`;
  const out = applies(id, source);
  assert.match(out, /runUpdaterCheck\(allowDowngrade, reason\)/);
  // Nightly 7124 keeps a pending track switch's older release on offer; the reason still goes along.
  const switching = source.replace("runUpdaterCheck(allowDowngrade)", "runUpdaterCheck(allowDowngrade || switchPending)");
  assert.match(applies(id, switching), /runUpdaterCheck\(allowDowngrade \|\| switchPending, reason\)/);
  drifts(id, switching.replace("switchPending", "other"));
  drifts(id, switching + "      return yield* runUpdaterCheck(allowDowngrade).pipe(\n");
  assert.match(out, /checkForUpdates\(poller\)/);
  assert.match(out, /downloadAvailableUpdate\("explicit"\)/);
  assert.doesNotMatch(out, /downloadAvailableUpdate\("background"\)/);
  drifts(id, source.replace('"background"', '"explicit"'));
  drifts(id, source + '    yield* downloadAvailableUpdate("background");\n');
});

test("stock runtime installers, updaters, launchers and service installs fail closed", () => {
  const pinned =
    "  override get message(): string {\n    return this.exitCode === undefined\n      ? `Pinned runtime install failed while ${this.step}.`\n" +
    "  input: PinnedRuntimeInstallInput,\n) {\n  const { fs } = input;\n  const paths = pinnedRuntimePaths(input.path, input.baseDir, input.version, input.platform);\n";
  assert.match(applies("server/no-stock-runtime", pinned), /step: "blacksand"/);

  const launcher = "export class Launcher {\n  readonly #baseDir: string;\n    } = {},\n  ) {\n    this.#baseDir = baseDir;\nexport async function main(options: LauncherOptions = {}): Promise<void> {\n";
  assert.equal(applies("server/no-stock-service-launcher", launcher).match(/refuseStockRuntime\(\);/g).length, 2);

  const cliUpdate = "    Effect.gen(function* () {\n      const logLevel = yield* GlobalFlag.LogLevel;\n      const config = yield* resolveCliAuthConfig(flags, logLevel);\n      return yield* runUpdate({\n";
  assert.match(applies("server/no-stock-update-cli", cliUpdate), /new CliUpdateError/);

  const boot = '    return "Could not set up the T3 Code background service.";\n  }) {\n    let manager = yield* requireManager;\n';
  assert.match(applies("server/no-stock-service-install", boot), /new BootServiceInstallError\(\{ cause: "blacksand" \}\)/);
});

test("T3 Connect reachability reaches nothing: no tunnel probe, no public DNS", () => {
  const source =
    'const PUBLIC_DNS_OVER_HTTPS = "https://1.1.1.1/dns-query";\n' +
    "    const managedTunnelConfigured = Option.isSome(\n" +
    "      yield* secrets.get(CLOUD_ENDPOINT_RUNTIME_CONFIG).pipe(Effect.orElseSucceed(Option.none)),\n" +
    "    );\n";
  const out = applies("server/connect-reachability-off", source);
  assert.doesNotMatch(out, /1\.1\.1\.1/);
  assert.match(out, /const managedTunnelConfigured = false as boolean;/);
});

test("opening a managed provider's setup looks nothing up in the background", () => {
  const source =
    "        Effect.tap(({ route }) =>\n" +
    "          settings.getSettings.pipe(\n" +
    "            Effect.flatMap((current) =>\n" +
    "              current.enableProviderUpdateChecks\n" +
    "                ? Effect.forkDetach(route.checkForUpdate)\n" +
    "                : Effect.void,\n" +
    "            ),\n" +
    "            Effect.ignore,\n" +
    "          ),\n" +
    "        ),\n";
  assert.equal(applies("provider/managed-install-on-demand", source), "");
});

test("device tools are disabled both locally and over SSH", () => {
  assert.match(applies("server/device-tools-disabled", "  if (yield* isInstalled(fs, paths, spec.version)) return paths;\n"), /DeviceToolchainInstallError/);
  assert.match(applies("server/device-tools-ssh-disabled", "async function install(name, version, entry) {\n"), /throw new Error\("Device tools are disabled/);
});

test("absent guards catch Google internal API, non-true agy autoupdate, and analytics sign-in reads", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "t3b-absent-"));
  try {
    fs.mkdirSync(path.join(root, "apps/server/src/provider"), { recursive: true });
    fs.mkdirSync(path.join(root, "apps/server/src/telemetry"), { recursive: true });
    fs.mkdirSync(path.join(root, "packages/shared/src"), { recursive: true });
    fs.writeFileSync(path.join(root, "apps/server/src/provider/bad.ts"), 'const u = "https://cloudcode-pa.googleapis.com/v1internal";\nconst env = { AGY_CLI_DISABLE_AUTO_UPDATE: "1" };\n');
    fs.writeFileSync(path.join(root, "apps/server/src/telemetry/bad.ts"), 'const p = ".credentials.json";\n');
    assert.ok(findAbsentViolations(root, byId.get("provider/antigravity-limits-none-left")).length > 0);
    assert.ok(findAbsentViolations(root, byId.get("provider/antigravity-autoupdate-none-left")).length > 0);
    assert.ok(findAbsentViolations(root, byId.get("server/analytics-owner-read-none-left")).length > 0);
    // Clearing AGY_CLI_DISABLE_AUTO_UPDATE to undefined for explicit `agy update` is allowed.
    fs.writeFileSync(path.join(root, "apps/server/src/provider/bad.ts"), 'const env = { AGY_CLI_DISABLE_AUTO_UPDATE: undefined };\nconst ok = { AGY_CLI_DISABLE_AUTO_UPDATE: "true" };\n');
    assert.deepEqual(findAbsentViolations(root, byId.get("provider/antigravity-autoupdate-none-left")), []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("download progress carries the step through IPC and broadcasts the first five percent", () => {
  for (const [part, expected] of [["contracts", /blacksandStep: Schema/], ["desktop", /blacksandStep: progress.step/], ["web", /buildProgress \?\?/]]) {
    const id = part + "/download-progress";
    const edits = byId.get(id).edits;
    const last = edits.at(-1);
    for (const variant of last.alternatives ?? [last]) {
      const source = [...edits.slice(0, -1), variant].map((edit) => edit.find).join("\n");
      assert.match(applies(id, source), expected);
      drifts(id, source + source);
      drifts(id, source.slice(5));
    }
  }
  const broadcast = new Function("currentPercent", "nextPercent", byId.get("desktop/download-progress").edits[1].replace);
  assert.ok(broadcast(0, 5));
  assert.ok(broadcast(5, 6));
  assert.ok(!broadcast(5, 5.5));
});

test("the favicon rule removes only the reviewed Google request", () => {
  const id = "shared/no-google-favicons";
  const request = 'return `https://t2.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&nfrp=2&url=${encodeURIComponent(`http://${url.hostname}`)}&size=${size}`;';
  assert.equal(applies(id, request), "return null;");
  drifts(id, request + request);
  drifts(id, request.replace("t2.", "t3."));
});

test("the mobile app's store lookup names no live host", () => {
  const lookup = "    `https://itunes.apple.com/lookup?bundleId=${encodeURIComponent(device.bundleId)}`,\n";
  assert.match(applies("client/no-app-store-lookup", lookup), /`https:\/\/app-store-lookup\.invalid\/lookup\?bundleId=/);
  drifts("client/no-app-store-lookup", lookup.replace("itunes.", "store."));
});

test("telemetry is locked off where every sender asks, with no ingest host left", () => {
  const tier = "  if (input.deniedByPolicy !== undefined) {\n    return locked(";
  assert.match(applies("shared/telemetry-tier-off", tier), /^ {2}if \(true as boolean\) return locked\("off", "T3 Code \(blacksand\)"\);\n {2}if \(input\.deniedByPolicy/);
  drifts("shared/telemetry-tier-off", tier + tier);
  const host = 'Config.withDefault("https://ingest.t3.codes"),';
  assert.equal(applies("server/analytics-defaults", host), 'Config.withDefault(""),');
  drifts("server/analytics-defaults", host.replace("ingest.", "ingest2."));
  for (const id of ["shared/telemetry-tier-off", "server/analytics-defaults"]) assert.equal(index.get(id), undefined, id + " stays strict");
});

test("the Cursor SDK worker trusts the OS's roots like the server, and a moved launch leaves out only that", () => {
  const id = "provider/cursor-worker-system-ca";
  const source = `  return {
    command,
    args: [...(isExecutable ? [] : [entry]), "__cursor-sdk-worker"],
  };
`;
  const out = applies(id, source);
  const args = (isExecutable) => new Function("isExecutable", "entry", "command", out)(isExecutable, "bin.mjs", "app").args;
  // Node reads the flag only before the script; a standalone binary would take it as a command.
  assert.deepEqual(args(false), ["--use-system-ca", "bin.mjs", "__cursor-sdk-worker"]);
  assert.deepEqual(args(true), ["__cursor-sdk-worker"]);
  drifts(id, source.replace("[entry]", "[entry, flag]"));
  drifts(id, source + source);
  assert.equal(index.get(id), "cursor-worker-system-ca", "never holds an update");
});

test("the handoff adapter requires the reviewed migration, exact pin and reviewed source", () => {
  const deps = fix => makeRules({ updater: {}, build: { repairs: [fix] } }).filter(rule => rule.id.startsWith("deps/server-tar-"));
  const fix = { selector: "tar@7.5.22", version: "8.2.3", parents: {}, serverTar: true };
  for (const change of [{ serverTar: false }, { parents: null }, { version: "7.9.0" }, { version: "9.0.0" }, { version: "8.3.0-rc.1" }, { selector: "tar@7.5.21" }]) {
    assert.equal(deps({ ...fix, ...change }).length, 0);
  }
  const [pin, adapter] = deps(fix);
  const line = '    "tar": "7.5.22",';
  assert.deepEqual(apply(pin.id, line, pin), { out: '    "tar": "8.2.3",', failures: [] });
  assert.equal(apply(pin.id, line + line, pin).failures.length, 1);
  assert.match(apply(pin.id, line, deps({ ...fix, version: "8.3.0" })[0]).out, /"tar": "8\.3\.0"/, "a checked successor is pinned exactly too");
  assert.equal(apply(adapter.id, "unreviewed", adapter).failures.length, 1);
  // Upstream's files at 283517ff and 890b3d08. Imports may move; the reviewed code and the tar import may not.
  for (const at of ["283517ff", "890b3d08"]) {
    const reviewed = gunzipSync(fs.readFileSync(new URL(`./fixtures/upstream-HandoffScratch-${at}.ts.gz`, import.meta.url)), { maxOutputLength: 1 << 20 }).toString();
    const { out, failures } = apply(adapter.id, reviewed, adapter);
    assert.deepEqual(failures, []);
    assert.match(out, /Tar\.extract\(\{\n {6}input: archive,[\s\S]*codecs: \[\],[\s\S]*catch: \(\) => invalid,/);
    assert.doesNotMatch(out, /extractor|zstd|brotli/);
    assert.deepEqual(apply(adapter.id, reviewed.replace("@t3tools/contracts/peerLink", "@t3tools/contracts"), adapter).failures, []);
    for (const [from, to] of [["strict: true", "strict: false"], ["0o7000", "0o4000"], ["keep: true,", ""], ['from "tar"', 'from "tar-fork"'], ["const fs = yield*", "import(\"x\"); const fs = yield*"]]) {
      assert.ok(reviewed.includes(from), from);
      assert.equal(apply(adapter.id, reviewed.replace(from, to), adapter).failures.length, 1, to);
    }
    // Nothing but imports may stand above the reviewed code, and the tar import must be real.
    const tar = 'import * as Tar from "tar";';
    for (const changed of [
      'fetch("x");\n' + reviewed, 'import("x");\n' + reviewed, reviewed.replace(tar, tar + '\nfetch("x");'),
      reviewed.replace(tar, "/*\n" + tar + '\n*/\nimport * as Tar from "./other";'), reviewed.replace(tar, "// " + tar),
    ]) {
      assert.deepEqual(apply(adapter.id, changed, adapter).failures.map(({ file }) => file), [adapter.file], "refused, and the hold names the file");
    }
  }
});

test("the lazy CLI retains trace suppression and drops the hidden worker, failing on partial drift", () => {
  const current = makeRules({ updater: {}, build: null });
  const trace = current.find(rule => rule.id === "server/no-trace-headers");
  const worker = current.find(rule => rule.id === "speech/no-worker-cli");
  for (const rule of [trace, worker]) {
    const source = rule.edits.map(edit => edit.find).join("");
    const { out, failures } = apply(rule.id, source, rule);
    assert.deepEqual(failures, []);
    if (rule === trace) {
      assert.match(out, /Effect\.provideService\(HttpClient\.TracerPropagationEnabled, false\)/);
      assert.match(out, /Effect\.provide\(layerCliRuntime\),\n    blacksandWithoutTraceHeaders,/);
    } else assert.equal(out, "");
    for (const { find } of rule.edits) {
      assert.equal(apply(rule.id, source.replace(find, ""), rule).failures.length, 1);
      assert.equal(apply(rule.id, source + find, rule).failures.length, 1);
    }
  }
});
