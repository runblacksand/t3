# Keys, tokens and incident playbooks

> **Applies to:** the repository's maintainer, and every machine's operator. macOS
> details where noted.

## Keys and tokens

| Secret | What it can do | Where it lives | Rotation |
|---|---|---|---|
| Signing key (the maintainer's 1Password SSH key) | sign first-parent commits on `main`, `--no-ff` merges of pull requests; push to GitHub as the maintainer's account. Full authority, from the root, including over `.allowed_signers` | the maintainer's 1Password vault, used through 1Password's SSH agent, which asks before each use; its public half in `.allowed_signers`, and on the maintainer's GitHub account as both an authentication and a signing key | planned: [rotate it](#rotating-the-signing-key); lost or stolen: the playbooks below |
| SSH key agent accounts accept | log in to every agent account | your SSH agent; its public half in root's `/etc/ssh/blacksand/authorized_keys/<account>` on each machine | rerun `sudo tooling/blacksand-t3/scripts/add-agent-account.sh <account> --key <new.pub>` for every account; the file is rewritten |
| Claude Code token (`claude setup-token`) | use your Claude subscription from that agent account | `~/.blacksand/t3/server.env` in the agent account (owner only) | yearly: `claude setup-token`, then `/usr/local/libexec/blacksand/set-claude-token`; switch the environment off and on; revoke the old token |
| Codex login | use your OpenAI account from that agent account | `~/.codex/auth.json` in the agent account | `codex logout`, `codex login` |
| GitHub CLI login (yours) | read a private repository; with admin rights, change repository settings | your account only, never an agent account | revoke at GitHub → Settings → Applications when you rebuild a machine |
| GitHub account (the maintainer's) | push to the repository, change its settings, and add or remove the account's SSH and signing keys | the account, with a hardware security key or passkey as its second factor | change the password and revoke sessions in the playbooks below |
| Apple Development certificate (macOS) | sign apps that your Keychain treats as T3 Code (blacksand) | `state/signing.keychain-db` on each Mac; the 1Password item "Blacksand T3 code signing" if you share it | yearly ([signing](../install/signing-macos.md#renewal)) |
| Tailscale node keys | be a device in your tailnet | each machine; the host's has key expiry disabled | remove the device in the admin console and re-join |
| Tailnet Lock keys and disablement secrets | sign devices in; turn the lock off | each signing node; secrets in your password manager | `tailscale lock revoke-keys` ([Tailscale](../networking/tailscale.md#tailnet-lock-optional)) |
| Phone sessions | act as that agent account's server | the paired phone | revoke in the desktop app: the environment → **Settings → Sharing & access → Authorized clients** |
| Admin passwords, FileVault recovery keys | everything on that Mac | your password manager | change in System Settings |

Rules that apply to all of them:

- **One key signs `main`.** No CI, deploy, bot or contributor key is listed in
  `.allowed_signers`, and nothing is deployed or released from this repository
  ([T3-0001](../../../../docs/decisions/t3-0001-source-only-repository.md)).
- No GitHub token with `workflow` scope on an agent account. Your own account should not
  carry `delete_repo`. Rotate tokens when you rebuild a machine.
- Secrets stay out of command arguments and logs. `set-claude-token` reads a hidden
  prompt and stores an owner-only file. The server exports its Claude token to the
  processes that need it. Code running as the receiving account can read its credentials.

Where this stops: the same key signs and pushes, and it isn't on hardware. Whoever can
use it (an unlocked 1Password on a compromised machine, say) can push a commit machines
take. GitHub account access alone can't sign: machines refuse a commit the listed key
didn't sign. It can still move `main` to any commit the key already signed on top of
`main`, such as the maintainer's own unmerged branch, since the key signs branches too and
a signature doesn't say which branch it was for. Push a branch only when you'd accept it on
`main`.

### Before every push to `main`

From the clone you push from, with `main` at the commit you mean to push:

1. `npm run typecheck` and `npm test`.
2. `node scripts/verify-history.ts --root <root SHA> --expect-head "$(git rev-parse HEAD)"`,
   with the root from your own records. It checks every first-parent commit against its first parent's
   `.allowed_signers`, the working tree and `pin.json` (and the upstream tags the pin
   names).
3. `git push origin main`. The pre-push hook refuses a `main` its listed key didn't sign.
   Never force-push `main`.

GitHub's own "verified" badge isn't this check: it knows nothing of `.allowed_signers` or
of first parents, and a commit it verified once can stay verified after its key is
removed from the account.

### Rotating the signing key

Two commits, so the new key has signed something machines take before the old one goes:

1. Make the new key in 1Password, and add it to the GitHub account as an authentication
   and a signing key **before** anything is pushed.
2. **Commit A**, signed with the **old** key: add the new key to `.allowed_signers`, and to
   `CURRENT` in `scripts/signers.test.ts`. Machines and the pre-push hook judge it by its
   parent's list, which holds the old key. Push it.
3. **Commit B**, signed with the **new** key: remove the old key from both. It's judged by
   A's list, which holds the new key, so it shows the new key works. Push it. From then on,
   the old key is refused.
4. Remove the old key from the GitHub account, and replace the fingerprint wherever you publish
   it outside GitHub. The fingerprints in [cloning](../install/clone.md) and `SECURITY.md`
   change with commit B; `scripts/signers.test.ts` checks them. The root doesn't change.

### Why SSH signatures, not Sigstore

Machines check signatures offline with `ssh-keygen`, against the list in the history
itself (`src/trust/`), and refuse OpenPGP and X.509 signatures by design. Keyless
Sigstore signing would add an online dependency and record the signer's identity in a
public transparency log for good.

### The public root

The repository starts with a single reviewed first commit, with no history before it and
none shared with Blacksand's core repository. Its `.allowed_signers` lists only the
maintainer's key, and that key signs it. Its SHA isn't written anywhere in the repository,
since a commit can't hold its own SHA: a check that needs a particular root takes it from
your own records (`--root`). An install takes the root its first clone had, and never moves
to a history with another one.

If the root ever turns out to hold private data or a key that shouldn't be there, a
forward fix leaves that in the first commit for good. Then the repository is deleted and
replaced, following GitHub's guidance on removing sensitive data; a new root is cut and
published with an incident notice; and every install starts again from a new clone
([cloning](../install/clone.md)).

## Playbooks

### Stopping updates without running the clone

When the clone itself may be what's in doubt, stop its scheduled job through the system, not
through `blacksand t3`, which runs the clone's code:

- macOS desktop: `launchctl bootout gui/$(id -u)/run.blacksand.update`, then
  `rm ~/Library/LaunchAgents/run.blacksand.update.plist` (otherwise it loads again at the next
  login)
- macOS host: `sudo launchctl bootout system/run.blacksand.update`, then
  `sudo rm /Library/LaunchDaemons/run.blacksand.update.plist` (otherwise it loads again at the
  next restart)
- Linux: `systemctl --user disable --now blacksand-update.timer`
- an install whose job is managed elsewhere (`install.sh --no-schedule`): stop it where
  it's managed.

Then don't run `update`, `poll`, `launch` or `apply`, don't restart the app, and don't press
the update button or **Update everything**. Stopping the schedule doesn't disable those.
`blacksand t3 schedule` turns the job back on.

### The signing key is lost

There's no second listed key, so no commit machines would take can follow the last one.
Machines keep what they have and refuse anything new.

1. Remove the lost key from the GitHub account.
2. Cut a new root signed by a new key, as [the public root](#the-public-root) describes,
   and publish it with an incident notice.
3. Set up every machine again from a new clone ([cloning](../install/clone.md)).

### The signing key is stolen, or a hostile signed commit landed

1. **Stop the pushes.** Remove the key from the GitHub account (both as an authentication
   and a signing key), revoke the account's sessions and tokens, and change its password.
2. **Stop machines taking new commits**, through the system
   ([above](#stopping-updates-without-running-the-clone)), until you've checked `main`.
3. **If nothing hostile reached `main`**, rotate as [above](#rotating-the-signing-key),
   signing the rotation with the old key from a clean machine, before anyone else can.
4. **If a hostile signed commit reached `main`**, machines that took it ran it: treat
   their accounts as exposed, rotate what they could read, and set them up again from a
   new clone. The thief's key could also have rewritten `.allowed_signers`, so the
   history after the last good commit can't be trusted: cut a new root as
   [the public root](#the-public-root) describes, and publish it with an incident notice.
5. Publish an incident notice either way, with the new key's fingerprint, also somewhere
   outside GitHub.

### A machine was lost or stolen

FileVault protects the encrypted volume until it's unlocked at boot. A screen lock
restricts interactive access but doesn't relock the mounted volume, and running
processes keep access. Revoke credentials right away, even if the stolen Mac was
screen-locked.

1. Remove it from your tailnet (**admin console → Machines → … → Remove**). With
   Tailnet Lock, if it was a signing node, run `tailscale lock revoke-keys` from
   another signing node.
2. Revoke the GitHub CLI login and any tokens it held. If its 1Password was unlocked, or it
   held a signing key in a file, follow
   [the signing key is stolen](#the-signing-key-is-stolen-or-a-hostile-signed-commit-landed).
3. Revoke its provider tokens (Claude, Codex) and its phone sessions.
4. If it held the SSH key agent accounts accept, rotate it on every remaining machine.
5. If it was a desktop with an `--allow-from` entry on the host, rerun
   `add-agent-account.sh` with the replacement's addresses, or with `--tailnet-only`.
6. Lock it or erase it remotely through Find My, if it's enrolled.

### An upstream release or npm package is compromised

Two waits give the registry and security researchers time to pull a hijacked version
before a machine takes it: a floating channel's soak (an upstream release must be that many
hours old) and the dependency age gate (a new npm version must be 24 hours old). Neither
guarantees they will, so if a bad version may already be pinned or eligible:

1. **Stop update activity** on each machine ([above](#stopping-updates-without-running-the-clone)).
   The clone isn't in doubt here, so `blacksand t3 unschedule` also works.
2. **Check what each machine has.** `blacksand t3 status` shows the installed build and any
   staged one ("staged: …, subject to recheck on restart"). Read `pin.json` and the release's
   lockfile at the pinned commit.
3. **Hold the channel, in a signed commit.** A floating channel keeps taking newer releases,
   so moving its floor isn't enough. Set the channel in `pin.json` to
   `{ "mode": "held", "reason": "<why>", "floor": <the last good release's floor entry> }`,
   or to `"pinned"` at a release you've reviewed, push it to `main` signed, and note its SHA
   (the hold, `H`). Change nothing else in that commit: an override in
   `tooling/blacksand-t3/lib/overrides.json` changes the build, so it could rebuild the
   release you're containing. Add one in a later signed commit, after step 7.
4. **Remove a staged build of the bad release** before anything restarts the app: a staged
   build is activated on restart. On macOS it's `.T3 Code (blacksand).pending.app` (and
   `.new.app`) beside the app; on Linux, `app.pending` (and `app.new`) in the install folder.
5. **Roll back a machine that installed it.** `blacksand t3 rollback` goes back one build;
   `blacksand t3 status` must then show a good installed build. Treat that machine's account
   as exposed, and rotate the tokens it could read. For a malicious install script, treat the
   build account as exposed too.
6. **Bring each clone to the hold by hand, without `update`.** In the clone, stopping at the
   first failure:
   ```sh
   git fetch origin main
   test "$(git rev-parse FETCH_HEAD)" = <H>
   git merge --ff-only <H>
   node scripts/verify-history.ts --root <root SHA> --expect-head <H>
   ```
   `H` is the commit you signed, so its SHA pins what you're taking; the root comes from your
   own records. Don't run `update` here: a fetch that fails is skipped, and `update` then
   carries on under the policy the clone already has.
7. **Confirm containment, then resume.** Once every machine's `status` shows a good build, no
   staged bad one, and the held pin, run `blacksand t3 schedule` (or turn the job back on
   where it's managed). Return the channel to `floating`, with a floor at or above a fixed
   release, only in a later signed commit.

### A vulnerability report arrives

Reports come by email, or through GitHub's private vulnerability reporting where it's
on ([SECURITY.md](../../../../SECURITY.md)).

1. Acknowledge within 7 days.
2. Reproduce it on the current `main`. Decide severity by what an attacker needs
   beforehand, against the [threat model](threat-model.md).
3. Fix it in a private fork from the advisory, with a test that fails without the
   fix. Push it to `main` as a signed commit.
4. Online machines take the fix at their next scheduled check, once it verifies and
   builds. Publish the advisory once the fix is on `main`, and credit the reporter if
   they want that.
5. If it's upstream's bug, not blacksand-t3's, help the reporter take it to upstream.
