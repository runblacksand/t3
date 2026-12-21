# Self-update and commit trust

> **Applies to:** every role, macOS and Linux. Code:
> `src/trust/check.ts`, `src/trust/history.ts`, `tooling/blacksand-t3/lib/selfupdate.mjs`,
> `tooling/blacksand-t3/lib/git.mjs`, `tooling/blacksand-t3/lib/pin.mjs`. Tests:
> `src/trust/trust.test.ts`, `tooling/blacksand-t3/test/self-update.deep.test.mjs`,
> `tooling/blacksand-t3/test/commit-trust.deep.test.mjs`,
> `tooling/blacksand-t3/test/git-isolation.deep.test.mjs`.

Before it builds, every update fast-forwards the clone to origin's `main` while holding
the update lock. That's how a rule fix or new `pin.json` landed on `main` reaches every
machine. Signature checks stop someone who gets into the GitHub account from pushing code
the listed key didn't sign. They can't stop that person moving `main` to a commit the key
already signed on top of it, such as the maintainer's own unmerged branch
([T3-0001](../../../../docs/decisions/t3-0001-source-only-repository.md#consequences)).

## Shared verifier and records

Both the production updater and direct pre-build `verifyHead` call `src/trust/check.ts`.
There is no second history verifier.

Current checks record the verified tip in `.git/blacksand-trust-v1-verified`. Without a
current record on `main`'s `--first-parent` chain, verification starts from the genesis
root. A `HEAD` changed during verification is refused and not recorded. Isolated build
snapshots preserve `tooling/blacksand-t3` and `src/trust` so the same runtime imports
work in the worker.

## Which commits are taken

Every commit along `main`'s `--first-parent` chain must carry exactly one SSH signature
from a key listed in `.allowed_signers` **as that commit's first parent has the
file**, never as the commit itself would have it. Every commit in the reachable history
must share the single genesis root.

- **Trunk-based PR merges (`--first-parent`).** A pull request's own commits are second
  parents and aren't judged. The maintainer merges it locally with a `--no-ff` merge commit
  signed by the listed key, which vouches for the exact merged tree.
- **Key changes take effect on the next commit.** Only a first-parent commit signed by a
  listed key can change `.allowed_signers`, and the change applies from the next first-parent commit
  on. A removed key cannot sign anything after the commit that removes it.
- **No foreign histories.** Self-update refuses any history with more than one root commit
  (`git rev-list --max-parents=0`), blocking merges of unrelated histories.
- **SSH keys only.** OpenPGP and X.509 signatures are refused outright — including GitHub's
  Web UI Merge / Squash commits (signed with GitHub's OpenPGP `web-flow` key).
- **Exact commit fast-forward.** Self-update verifies the fetched `FETCH_HEAD` commit ID
  once and fast-forwards to that exact commit ID.
- **Rewritten or unsigned history is refused.** Self-update refuses any `origin/main` that
  does not advance this clone's first-parent history, leaves the clone untouched, and sends
  a notification.

`.allowed_signers` lists one key with full authority: the maintainer's 1Password SSH key
([keys](../security/keys-and-incidents.md)).

## A fresh clone

If self-update didn't bring a commit, `update` runs the same checks on `HEAD`
(`verifyHead`) before building or installing from `pin.json`. Trust comes from the history,
never from `HEAD`:

- Verification starts from the last commit recorded in `.git/blacksand-trust-v1-verified`,
  or from the genesis root if none is recorded. The genesis root must be signed by a key
  in its own `.allowed_signers`.
- `update` refuses a shallow or incomplete clone with "make a full clone
  (`git fetch --unshallow`)".
- Until verification passes, `update` builds nothing and says why. On a first install,
  `install.sh` stops there ([cloning](../install/clone.md#what-the-first-run-checks)).
- An explicit `--ref` is your choice and bypasses `pin.json`.

## Fetching

- `origin` must be one github.com URL for this repository (`https://github.com/runblacksand/t3.git`,
  `git@github.com:runblacksand/t3.git` or `ssh://git@github.com/runblacksand/t3.git`).
  Self-update then fetches exactly `https://github.com/runblacksand/t3.git`
  (`lib/selfupdate.mjs` `SELF_URL`), anonymously, over HTTPS,
  so it never waits on an SSH-agent prompt and never uses a login, token, credential helper
  or the GitHub CLI. An origin naming another repository is refused before any fetch.
- Self-update reads the URL from the clone's own `.git/config`, ignoring global/env
  `insteadOf` rewrites.
- Every git call against github.com goes through `tooling/blacksand-t3/lib/git.mjs`, which
  restricts `GIT_ALLOW_PROTOCOL=https`, drops global/system config and `GIT_*` overrides,
  disables prompts, and enforces per-operation deadlines.
- Self-update checks the clone's own `.git/config` before fetching and refuses URL rewrites,
  `http.*`, `credential.*`, proxies, transport programs, `protocol.*.allow`, or partial
  clones ([troubleshooting](../troubleshooting.md#self-update)).
- The upstream mirror belongs to the build account (`_blacksand-build`). Only that account
  fetches into the mirror or reads from it. The owner's reads (metadata, and one tracked
  file at a time for `blacksand t3 drift file --source`) run as that account through
  sudo, in a fixed set of argument forms, with `--no-lazy-fetch`.

## Limits

- **A signed branch can be taken.** The listed key signs the maintainer's branches too, and
  a signature doesn't say which branch it was for. Someone who can push can move `main` to a
  commit the key signed on top of it, and machines take it
  ([T3-0001](../../../../docs/decisions/t3-0001-source-only-repository.md#consequences)).
- **A refused commit stops updates.** Someone who can push to `main` can push an unsigned
  or untrusted commit; machines refuse it, keep building the pin they have, and notify
  "self-update refused" until the commit is removed
  ([keys and incidents](../security/keys-and-incidents.md#the-signing-key-is-stolen-or-a-hostile-signed-commit-landed)).
- **A leaked signing key can sign anything.** The one listed key has full authority and can
  edit `.allowed_signers`. It's a 1Password SSH key, not a hardware key: 1Password's vault and
  its approval prompt for each use are what protect it.
- **The update lock passes to the rerun after a self-update on fd 3**
  (`BLACKSAND_T3_LOCK_FD`).
