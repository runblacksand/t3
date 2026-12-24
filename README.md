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
- **Your first clone trusts GitHub, and later updates don't have to.** After the first install,
  a machine takes only commits the maintainer's key signed, so taking over the GitHub account
  isn't enough to get other code onto it. To check the first clone too, compare the signing
  key's fingerprint ([how](tooling/blacksand-t3/docs/install/clone.md#optional-check-who-signed-it)).
- **Anonymous updates.** Self-update fetches exactly `https://github.com/runblacksand/t3.git`
  over HTTPS, with no login, token or GitHub CLI, and verifies what it fetched before it
  moves ([self-update](tooling/blacksand-t3/docs/updates/self-update.md)).
- **Source only.** Nothing is deployed or released from this repository: there is no deploy
  key, release endpoint or CI signer. Changes reach `main` as ordinary signed commits
  ([CONTRIBUTING.md](CONTRIBUTING.md), [T3-0001](docs/decisions/t3-0001-source-only-repository.md)).

## Install

Check the [prerequisites](tooling/blacksand-t3/docs/getting-started/prerequisites.md): on a
Mac, that includes Homebrew and the 1Password app. Then, as your own user, not root:

```sh
git clone https://github.com/runblacksand/t3.git blacksand-t3
cd blacksand-t3
tooling/blacksand-t3/install.sh
```

The installer checks the clone's signed history, builds T3 Code on your machine, checks the
result and installs it. The first build takes a few minutes. See
[desktop](tooling/blacksand-t3/docs/install/desktop.md) for what it does, or
[always-on host](tooling/blacksand-t3/docs/install/host.md) for a Mac your agents run on.
Where something else owns the hourly update job, such as a machine's own configuration, use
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
