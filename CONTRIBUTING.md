# Contributing

Issues and pull requests are welcome. Follow the private reporting process in
[SECURITY.md](SECURITY.md) for vulnerabilities.

## The repository

| Path | What it is |
|---|---|
| `tooling/blacksand-t3/` | blacksand-t3: builds T3 Code from upstream source with its calls home removed, and keeps machines current |
| `tooling/everblack/` | Everblack: the dependency review policy T3 imports, and a reader for OSV-Scanner and Trivy reports |
| `src/trust/` | Commit trust checks: first-parent signatures, `pin.json`, the working tree |
| `scripts/` | Test runner, property-test replayer, the history verifier |
| `blacksand` | The launcher: `./blacksand t3 <command>` runs `tooling/blacksand-t3/bin/t3` |
| `.allowed_signers` | Who may sign first-parent commits on `main` |
| `docs/decisions/` | The architecture decisions T3's update policy rests on |

## Set up

You need Node.js 26 (not a later major), git, and [ShellCheck](https://www.shellcheck.net/) for shell
scripts. Run these commands once per clone:

```sh
npm ci                                # TypeScript, Node's types and fast-check, pinned, no install scripts
git config core.hooksPath .githooks   # typecheck, fast tests, ShellCheck, the floor check and main's signer check
```

## Build, lint and test

```sh
npm run typecheck    # tsc --noEmit, for src/ and scripts/, then tooling/blacksand-t3's TypeScript tests
npm test             # the fast tier: a few seconds
npm run test:deep    # signed histories, installer runs, real timeouts, property sweeps
shellcheck -S warning path/to/script.sh
```

The pre-push hook runs the type check, the fast tests, ShellCheck on changed shell
scripts, a check that a push to `main` is signed by a key in `.allowed_signers`, and, when a
push changes the strip rules,
`t3 check --floor`.

A test file named `*.deep.test.*` is in the deep tier. Every other `*.test.*` file is in the
fast tier. [scripts/test.ts](scripts/test.ts) says what belongs where. Property tests use
fast-check, in `fuzz-*.ts` files. They run a fixed seed in the fast tier and a fresh one in
the deep tier. A failure prints the seed and the command that replays it
([scripts/fuzz.ts](scripts/fuzz.ts)).

Changes under `tooling/blacksand-t3/bin/` or `tooling/blacksand-t3/lib/` also need a full
build: run `./blacksand t3 upgrade` (or `./blacksand t3 check --build`) on a Mac with the
build account. [Testing](tooling/blacksand-t3/docs/security/testing.md) describes the suite.

## Commits and sign-off

- One change per pull request, with the test that would fail without it.
- Describe what the commit changes.
- Sign every commit with your SSH signing key (for example, a 1Password SSH signing key
  registered on your GitHub account, so GitHub shows it as verified). A contributor's branch
  commits aren't checked by machines: the maintainer's signed merge adopts them. The
  maintainer's own branch commits are signed by the listed key, so machines would take them
  if `main` were moved to them.
- Sign off every commit (`git commit -s`). The `Signed-off-by` line certifies the
  [Developer Certificate of Origin 1.1](https://developercertificate.org/): that you wrote the
  change, or otherwise have the right to submit it under the licence of the files it changes
  ([PROVENANCE.md](PROVENANCE.md)). To add one to commits you've made, run
  `git rebase --signoff origin/main` and force-push your branch.
- State what each control does and where its protection ends.
- Never commit personal data, real hostnames, account IDs, tokens, or keys. Use the placeholders
  the docs use, such as `t3b-host`, `agent-claude`, `<owner>`, `example.com` and
  `123456789012`. Reproductions use fictional hosts, accounts and service names.

## How a change reaches `main`

Blacksand T3 uses trunk-based development. A machine running blacksand-t3 fast-forwards `main`
only when every commit along `main`'s `--first-parent` chain carries an SSH signature from a key
its first parent's `.allowed_signers` lists, and the repository has only its single root.
[Self-update](tooling/blacksand-t3/docs/updates/self-update.md) describes the checks, and
[T3-0001](docs/decisions/t3-0001-source-only-repository.md) why this repository works this way.

- **Open pull requests from a feature branch or a fork.**
- **Name branches `<type>/<description>`**, in lowercase with hyphens, where `<type>` is a
  conventional commit type: `feat`, `fix`, `chore`, `docs`, `refactor`, `test`, `ci`, `perf`,
  `build` or `revert` (for example `feat/floor-check` or `fix/login-timeout`). Branches are
  short-lived and always merge to `main`. The pre-push hook refuses any other branch name,
  including tool prefixes such as `t3/`. Deleting an old branch is still allowed.
- **The maintainer merges locally, signed.** Fetch the pull request, check that its head is
  the commit you reviewed, and merge it into an up-to-date `main` with
  `git merge --no-ff --gpg-sign <head SHA>`, signed with the key `.allowed_signers` lists.
  Run `npm run typecheck` and `npm test` on the result, then check the history from the
  published root before pushing:
  `node scripts/verify-history.ts --root <root SHA> --expect-head "$(git rev-parse HEAD)"`.
  Push with `git push origin main`. GitHub marks the pull request **Merged**, and every PR
  commit keeps its own signature on the second parent.
- **GitHub's merge, squash and rebase buttons aren't used for `main`.** GitHub signs web
  merges and squashes with its own `web-flow` key, and a rebase drops signatures. Machines
  refuse those commits, and stop updating until `main` is repaired.
- **`main` only moves forward.** Never force-push or delete it. Machines refuse a `main` that
  doesn't extend the history they have.

## Changes that need extra evidence

These files control what each machine trusts, what a build may contact, or what may land.
Explain any change in the pull request. The maintainer reviews the evidence before merging
the change.

| File | What it controls |
|---|---|
| `.allowed_signers` | who may sign first-parent commits on `main`: the maintainer's key |
| `src/trust/`, `scripts/verify-history.ts` | how machines and the maintainer verify first-parent signatures |
| `package.json`, `package-lock.json`, `.npmrc` | the dev dependencies (TypeScript, Node's types and fast-check), pinned with integrity hashes |
| `tooling/blacksand-t3/lib/rules.mjs`, `tooling/blacksand-t3/lib/features.mjs` | what is stripped and replaced, and which rules may be left out |
| `tooling/blacksand-t3/lib/overrides.json`, `tooling/blacksand-t3/lib/known-resolutions.txt`, `tooling/blacksand-t3/lib/protection.json` | security overrides, non-registry dependency sources, and reviewed dependency repairs |
| `tooling/blacksand-t3/lib/known-hosts.txt` | the hosts a build may reference |
| `tooling/blacksand-t3/lib/pnpm.mjs` | the pinned pnpm and its digests |
| `tooling/everblack/policy.mjs` | which advisory severities block an update |

When upstream moves code a strip rule depends on, the app shows a hold and a **Help fix it**
button. It opens an agent session that finds the change, fixes the rule, runs the checks and
offers you the pull request to post. Someone may have opened one already, so look first.

For a T3 rule change, include the output of `blacksand t3 check` against the pinned release,
and say which upstream commit moved the code. For a new dependency, say what it's for and why
nothing already in the tree does it.

## Reporting security issues

Report them privately, as [SECURITY.md](SECURITY.md) says, with the details it lists.
