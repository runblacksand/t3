# T3-0001: A source-only repository signed with one day-to-day key

- **Status:** Accepted
- **Amends:** [0005](0005-signed-pr-adoption.md) and [0006](0006-floating-updates-and-drift-handoff.md), for this repository only

## Context

[0005](0005-signed-pr-adoption.md) and [0006](0006-floating-updates-and-drift-handoff.md) were
made in Blacksand's core repository. That repository lands `main` with a hardware key and
pushes it through a deploy key and a set of GitHub rulesets. This repository is different. It
holds the T3 source and nothing else: no release endpoint, no deploy, and nothing published
from it but the source itself. Machines that run blacksand-t3 from here take only what the
signature checks accept.

## Decision

- **A new, independent root.** This repository's first commit has no parent and shares no
  history with the core repository. It doesn't continue the core's root, keys or checkpoints,
  and the core repository keeps those unchanged.
- **One signing key.** `.allowed_signers` lists one key: the maintainer's 1Password SSH key,
  which is also the GitHub account's signing key, so GitHub shows the commits as verified.
  No hardware key, deploy key, CI key or bot key is listed.
- **Ordinary signed pushes.** The maintainer pushes signed commits to `main` over SSH with the
  GitHub account's own key. A pull request is adopted by a signed `--no-ff` merge made
  locally. GitHub's merge, squash and rebase buttons aren't used: their commits aren't signed
  by the listed key, so machines would refuse them.
- **The checks don't change.** Every first-parent commit must be signed by a key its first
  parent's `.allowed_signers` lists. The history must have the single root that an
  independently published anchor names. None is published yet; until one is, nothing
  installs or updates from this repository. Self-update fetches
  anonymously and fast-forwards only. Anything else is refused, and the machine keeps what it
  has (0006's floors, holds, host allowlist and rule-drift routing all still apply).
- **Left out:** the core's local landing and push scripts, its GitHub rulesets and their
  checker, the trust profile of contributor keys, and the hardware-key PIN helper.

## Amendment (2026-12-24): installing needs no published anchor

This decision first said nothing installs from here until an anchor (the root, signer and a
checkpoint) is published outside GitHub. The owner dropped that. It protected only a first
clone, only if the GitHub account were taken over, and most people would have found the anchor
through this repository's own README. Meanwhile it told everyone not to install.

The first clone now trusts GitHub, like any project's. The signature checks are unchanged, and
they protect every update after it. The signing key's fingerprint is what's published outside
GitHub, for anyone who wants to check a first clone, and a passkey or hardware key on the
GitHub account guards against the takeover itself. If the account is taken over anyway, new
installs are at risk until it's noticed; existing ones aren't.

## Consequences

- **Simpler custody, weaker key.** A day-to-day key that unlocks without a hardware touch can
  sign anything here, including a change to `.allowed_signers`. Whoever holds it is the
  maintainer as far as machines can tell. The protection is 1Password's own (its vault, the
  approval prompt for each use), plus the signing key's
  fingerprint published outside GitHub.
- **GitHub account access alone can't sign.** A commit the listed key didn't sign is refused,
  and machines keep building what they have. It can still move `main` to any commit the key
  already signed on top of `main`, such as the maintainer's own unmerged branch: the key signs
  branches too, and a signature doesn't say which branch it was for. Push a branch only when
  you'd accept it on `main`.
- **No settings to keep in step.** Branch protection, signed-commit rules and similar GitHub
  settings are the owner's choice. The checks above don't depend on them.
- **Existing machines are unaffected.** A clone of the core repository can't move to this
  history: self-update refuses a tip that doesn't extend its own first-parent chain, or that
  has another root. A machine starts here only from a new clone, anchored as
  [cloning](../../tooling/blacksand-t3/docs/install/clone.md) shows.
