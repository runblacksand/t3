# Blacksand T3

Blacksand T3 builds [T3 Code](https://github.com/pingdotgg/t3code) from upstream source
with its telemetry, stock auto-updater, cloud sync and other calls home removed, and keeps
every machine current from signed commits. Each machine builds locally, in an isolated
build account, the release the signed policy in `pin.json` allows. Coding agents can also
run in separate macOS accounts on an always-on host, reached from the desktop app over SSH.

- **Start here:** [tooling/blacksand-t3/README.md](tooling/blacksand-t3/README.md), then the
  [documentation map](tooling/blacksand-t3/docs/README.md).
- **Dependency review elsewhere:** [Everblack](tooling/everblack/README.md) checks local
  OSV-Scanner and Trivy reports against the policy the T3 updater uses.

## How it's trusted

- **Signed `main`.** A machine takes a commit only when every commit along `main`'s
  first-parent chain carries an SSH signature from a key its first parent's
  `.allowed_signers` lists. That's one key, the maintainer's 1Password SSH key, which is
  also the GitHub account's signing key. Machines check it locally with `ssh-keygen`, so a
  push that key didn't sign is refused even when GitHub accepts it.
- **A root that needs an anchor outside GitHub.** Installing needs an anchor published independently of
  GitHub: the first commit's SHA, its `.allowed_signers` file and a known-good checkpoint.
  The repository never names its own root (a commit can't hold its own SHA), so every check
  that needs it takes it from that anchor or your own records. **No anchor is published for this repository yet.** Until one
  is, this is source to read and build from, not something to install or update from.
- **Anonymous updates.** Self-update fetches exactly `https://github.com/runblacksand/t3.git`
  over HTTPS, with no login, token or GitHub CLI, and verifies what it fetched before it
  moves ([self-update](tooling/blacksand-t3/docs/updates/self-update.md)).
- **Source only.** Nothing is deployed or released from this repository: there is no deploy
  key, release endpoint or CI signer. Changes reach `main` as ordinary signed commits
  ([CONTRIBUTING.md](CONTRIBUTING.md), [T3-0001](docs/decisions/t3-0001-source-only-repository.md)).

## Install

You need Node.js 26 (not a later major) and git. Run it as your own user: it refuses root.

1. Clone with the block in the
   [cloning guide](tooling/blacksand-t3/docs/install/clone.md#put-it-at-the-commit-you-trust).
   It fetches the repository without checking out files, checks the first commit, its keys
   and the checkpoint against an independently published anchor with your system's `git` and
   `ssh-keygen`, and only then checks out the checkpoint. **No anchor is published for this repository yet.** Wait for one
   before you install.
2. Check the history from the anchored root, in the clone:

   ```sh
   cd blacksand
   node scripts/verify-history.ts --root <root SHA from the anchor> --no-pin-check
   ```

3. Install: `tooling/blacksand-t3/install.sh` ([desktop](tooling/blacksand-t3/docs/install/desktop.md),
   [always-on host](tooling/blacksand-t3/docs/install/host.md)). Where something else owns the
   hourly update job, such as a machine's own configuration, use
   `tooling/blacksand-t3/install.sh --no-schedule`.

The docs write T3's commands as `blacksand t3 <command>`. From a clone, run them as
`./blacksand t3 <command>` (the launcher at the repository's root); after an install, the
shim `~/.blacksand/t3/bin/t3 <command>` runs the same CLI.

## License

Blacksand's own files are Apache-2.0 ([LICENSE](LICENSE)). Files that become part of the
T3 Code source a build compiles stay MIT ([LICENSE-MIT](LICENSE-MIT)), and T3 Code itself is
MIT-licensed by T3 Tools Inc. ([NOTICE](NOTICE)). [PROVENANCE.md](PROVENANCE.md) maps every
path to its licence, and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) keeps the notices of
third-party code quoted here. To report a vulnerability, see [SECURITY.md](SECURITY.md).
