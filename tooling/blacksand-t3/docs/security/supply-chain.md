# Supply chain

> **Applies to:** this repository and every machine's updates, macOS and Linux.

What runs on a machine comes from four places: this repository, upstream T3 Code, the
npm registry, and the tools that build them. Each has its own control, and each
machine re-checks it. There's no CI here ([T3-0001](../../../../docs/decisions/t3-0001-source-only-repository.md)).

## This repository: signed commits

- **Machines take only signed history.** Self-update fast-forwards to `main` only
  when every new commit along `main`'s first-parent chain has exactly one SSH signature
  from a principal in `.allowed_signers`. It reads that list from each commit's first
  parent, so a commit can't add the key that signs it. It refuses OpenPGP and X.509
  signatures, unsigned commits, a second root, and a `main` that doesn't extend its own
  ([self-update](../updates/self-update.md)).
- **One principal.** `.allowed_signers` lists one key, the maintainer's 1Password SSH key,
  with full authority ([keys](keys-and-incidents.md)).
- **A fresh clone gets the same rule.** The same code verifies it from its first
  commit forward, and refuses a shallow clone.
- **GitHub's role is transport.** Someone who gets into the GitHub account can push,
  but machines refuse what the listed key didn't sign.

## Upstream releases: re-checked on each machine

- **Each machine is the authority.** It re-derives the gates from upstream's git, npm,
  the advisory sources and this repository, then strips, typechecks, scans and
  smoke-tests the release itself.
- Strict strip rules stop a release when their required anchors drift. The host
  scan stops unlisted, non-reserved hosts found in URL literals in the scanned app
  source. Neither audits arbitrary new code or proves that a release has no new
  outbound behaviour ([limits](../building/pipeline.md#limits)).

## npm dependencies

- **A minimum age.** Every dependency version a release adds must be at least 24 hours old,
  or 3 days for a new package name (`lib/gates.mjs`). The gate holds only new third-party
  packages, which is where a hijacked release does its damage. It doesn't hold upstream's
  own code. Provider CLIs are checked separately, on each machine, with a 4-hour minimum age by
  default (`lib/providers.mjs`, [provider updates](../updates/provider-updates.md)). That's
  version advice, not a pin: a vendor's own updater can install a newer release.
- **A dependency's identity includes its bytes.** The identity is the name, version,
  source and integrity. The gates refuse a changed tarball for an existing version,
  and a non-registry source needs an owner-signed entry
  ([dependencies](../building/dependencies.md)).
- **Install scripts run for five packages only.** These are the ones the desktop build
  needs. The build guards the packager's own production install and verifies it file
  by file.
- **Builds run as an unprivileged account.** That account can't read your home, and
  only root can change its tools ([build account](../building/build-account.md)).

## Build tools

| Tool | How it's trusted |
|---|---|
| pnpm | pinned version; registry tarballs pinned by SHA-512; the binary checked by SHA-256 before every run; never Corepack or `PATH` ([pnpm pin](../updates/pnpm-pin.md)) |
| Rust on Linux | rustup-init 1.29.2 pinned by SHA-256; toolchain 1.99.1 |
| git | 2.55.0 or later, checked before every call; run with the machine's git configuration ignored, HTTPS only |
| Node on Linux | v26.15.0 from nodejs.org, checked against a SHA-256 pinned in `install.sh`. The pin was taken from nodejs.org's `SHASUMS256.txt` after checking its signature with `gpgv`; the installer checks the digest, not the signature |
| Homebrew packages (macOS: git, Node, Rust, and the 1Password CLI if you use it) | Homebrew's own trust; not pinned or age-gated |
| Electron and native prebuilt binaries | versions pinned by upstream's lockfile; not built here |

## Advisories

Each machine checks the versions it installs and stages against the public OSV npm export
and signed revocations before it takes them, and the Everblack policy decides what blocks
([continuous npm protection](../updates/how-updates-arrive.md#continuous-npm-protection)).
Nothing here opens issues or sends alerts.

## Not done yet

- No SBOM is published. The inventory is `pin.json` and upstream's lockfile at the pinned
  commit.

The residual risks are listed in the [threat model](threat-model.md#residual-risks).
