# Prepared rule fixes

> **Applies to:** a maintainer's Mac. Off by default.

When upstream moves code a strip rule matches, the release is held until someone fixes the
rule. With this on, the maintainer's Mac drafts that fix as soon as its hourly check finds
the hold, so there's one to review instead of one to write.

```sh
blacksand t3 configure --dev-repo <your checkout> --prepare-fixes   # turn it on
blacksand t3 configure --no-prepare-fixes                           # turn it off
blacksand t3 prepare-fix                                            # try now; --force tries again
```

It needs Claude Code installed and signed in, and it uses that account's allowance.

## What happens

1. The build account exports upstream's source at the held release, as plain files.
2. Claude Code gets one folder: that source, what broke, and copies of `lib/` and `test/`.
   It edits the copies.
3. The changed rule, app and test files go onto a fresh copy of the signed code. A draft that
   changed anything else is thrown away whole.
4. The build account applies the rules, runs the fast tests, and does a full build with
   every check `check --build` does. If something fails, the agent gets one more try with
   what failed.
5. A notification says the fix is ready, or that it needs you. The draft is a patch in
   `~/.blacksand/t3/state/prepared/`, named by upstream's commit.

Each held release gets one attempt. A security hold never gets one. Nothing is committed,
signed, pushed, posted or installed. Reviewing it, landing it and signing the merge are
yours, as for any other change.

## Limits

Upstream's code could hold text written to steer the agent, and nobody is watching. This
assumes that works, and limits what it could do:

- **It has file tools only,** in that one folder: no commands, no web, none of your settings,
  plugins or MCP servers, and none of your environment's tokens. Claude Code enforces the
  folder and the tool list. macOS doesn't.
- **What it wrote never runs as you.** It runs in the build account, where upstream's own
  code already runs.
- **The checks on the built app come from the signed code,** not the draft, and it can't
  change the host list, dependency reviews, the app's content policy or its startup lockdown.
- **A passing draft can still be wrong.** One that quietly weakens a rule could pass, because
  its tests are its own too. Read every line before you apply it, the tests included.
