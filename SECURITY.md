# Security policy

## Reporting a vulnerability

Report it privately: email security@blacksand.run, or, where this repository's
**Security** tab offers **Report a vulnerability**, use that. Keep vulnerability reports out of public issues, pull
requests, and discussions.

Blacksand T3 has one maintainer. You can expect:

- The maintainer will acknowledge your report within 7 days.
- Once the maintainer reproduces the issue, you'll receive an assessment with a planned fix or
  an explanation.
- The maintainer will publish a GitHub security advisory for each confirmed issue and credit you
  if you ask.
- You and the maintainer will agree on a disclosure date before publication.

There's no bug bounty.

## Scope

Everything in this repository is in scope:

- the commit trust checks and the trust input they read (`src/trust/`, `.allowed_signers`);
- blacksand-t3:
  - the strip rules and the files they inject (`tooling/blacksand-t3/lib/rules.mjs`,
    `tooling/blacksand-t3/lib/files/`);
  - the build, verification and install pipeline (`tooling/blacksand-t3/bin/`,
    `tooling/blacksand-t3/lib/`);
  - self-update and the pin trust rules (`tooling/blacksand-t3/lib/selfupdate.mjs`);
  - the setup scripts (`tooling/blacksand-t3/install.sh`, `tooling/blacksand-t3/scripts/`);
- Everblack's report reader and its shared policy (`tooling/everblack/`);
- the history verifier, test runner and hooks (`scripts/`, `.githooks/`, the `blacksand`
  launcher);
- instructions in a README or `docs/` folder that would weaken a machine's security if
  followed as written.

Examples of what to report:

- a way for an agent account, a LAN peer, or a tailnet peer to gain access or deny
  service;
- a way for a commit not signed by a listed key, a compromised upstream release or a
  compromised npm package to get past the checks;
- a call home that survives T3's strip rules and the build's checks.

Out of scope:

- T3 Code itself, when blacksand-t3's changes didn't cause the issue. Report it to
  [pingdotgg/t3code](https://github.com/pingdotgg/t3code).
- Third-party software: the agent CLIs, Tailscale,
  macOS, Homebrew, npm packages and the rest. Report it to that project.
- The limits each component documents. For T3, that's the non-goals and accepted limits
  in its [threat model](tooling/blacksand-t3/docs/security/threat-model.md#non-goals), such as
  network enforcement at runtime, root or the admin account on a host, and power loss
  in the documented windows.

## What to include

- the commit (`git rev-parse HEAD`), macOS or Linux version, and CPU;
- for T3, the role (`ui`, `host` or `both`) and the setup steps that matter;
- the account, network, or key an attacker needs;
- steps to reproduce and what you expected to happen;
- logs with secrets, hostnames, usernames, and home paths removed.

## Checking what you run

Every change is a first-parent commit on `main` with an SSH signature from a key in
`.allowed_signers`. The repository's first commit is its own root, with no history before it
([T3-0001](docs/decisions/t3-0001-source-only-repository.md)). `.allowed_signers` lists one
key, the maintainer's 1Password SSH key, which signs commits and pins. No CI, deploy,
bot or contributor key is listed. Whoever holds that key can sign anything here, including a
change to `.allowed_signers`, so a compromise of it is a compromise of what machines run
([keys and incidents](tooling/blacksand-t3/docs/security/keys-and-incidents.md)).

Installing needs an anchor published independently of GitHub: this repository's root SHA,
its `.allowed_signers` file and the key's fingerprint, and a known-good checkpoint. The
repository never names its own root: a commit can't hold its own SHA, so every check that needs
it (`--root`) takes it from that anchor or your own records. **No anchor is published for this repository yet.** Until one is,
don't install from it or rely on its self-update. With one, check a new clone against it with
your system's `git` and `ssh-keygen` before you run anything from it, as
[cloning](tooling/blacksand-t3/docs/install/clone.md#put-it-at-the-commit-you-trust) shows.
`ssh-keygen` checks SSH signatures offline. Blacksand uses neither Sigstore nor X.509.

## Supported versions

Blacksand T3 supports only `main` and lands fixes there as signed commits. There are no release
branches, and no release tags. Machines running blacksand-t3 follow `main` through
[self-update](tooling/blacksand-t3/docs/updates/self-update.md).

## Security documentation

- [Threat model](tooling/blacksand-t3/docs/security/threat-model.md) for blacksand-t3
- [Privacy](tooling/blacksand-t3/docs/security/privacy.md)
- [Supply chain](tooling/blacksand-t3/docs/security/supply-chain.md)
- [Keys and incidents](tooling/blacksand-t3/docs/security/keys-and-incidents.md)
- [Host hardening and the CIS Benchmark](tooling/blacksand-t3/docs/security/hardening-cis.md)
- [Testing](tooling/blacksand-t3/docs/security/testing.md)
