// The repository's launcher (./blacksand): `./blacksand t3 ...` runs tooling/blacksand-t3/bin/t3 with its
// arguments, and anything else is a usage error, since there's no other command here.
// Breaks if the launcher stops passing arguments through to T3's CLI, or runs something for another command.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

test("./blacksand t3 passes its arguments to T3's CLI; another command, or none, is a usage error", () => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "launcher-")));
  try {
    const run = (args: string[]) => spawnSync(path.join(ROOT, "blacksand"), args, { cwd: home, encoding: "utf8", env: { PATH: process.env.PATH, HOME: home } });
    for (const args of [[], ["verify"], ["status"]]) {
      const refused = run(args);
      assert.equal(refused.status, 2, args.join(" "));
      assert.match(refused.stderr, /^usage: \.\/blacksand t3 <command>/m, args.join(" "));
    }
    const passed = run(["t3", "no-such-command"]);
    assert.equal(passed.status, 2);
    assert.match(passed.stderr, /^unknown command: no-such-command$/m, "T3's own CLI answered");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
