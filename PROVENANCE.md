# Provenance and licences

Every file in this repository falls under exactly one row below. A path is listed by name
when it isn't Apache-2.0. Blacksand's files are Copyright 2026 SRA Syndicate LLC.

| Paths | Origin | Licence |
|---|---|---|
| `tooling/blacksand-t3/lib/rules.mjs` | Blacksand's strip rules, which quote T3 Code's source as the anchors they find and replace | MIT ([LICENSE-MIT](LICENSE-MIT)); the quoted T3 Code source is T3 Tools Inc.'s, under MIT ([NOTICE](NOTICE)) |
| `tooling/blacksand-t3/lib/files/BlacksandDriftPopover.tsx`, `BlacksandNightSky.tsx`, `BlacksandUpdater.ts`, `blacksand-csp.ts`, `blacksand.css`, `blacksandCsp.ts`, `blacksandHostUpdate.ts`, `blacksandProviderVersions.ts`, `boot-env.ts`, `ssh-runner-blacksand.sh` | Blacksand's additions to T3 Code: a build copies them into T3 Code's source tree, where they implement and import its interfaces | MIT ([LICENSE-MIT](LICENSE-MIT)), with T3 Code under MIT ([NOTICE](NOTICE)) |
| `tooling/blacksand-t3/lib/files/migrations/node-gyp-tar8.patch` | Blacksand's patch to node-gyp 12.4.0; its context lines are node-gyp's | Blacksand's lines MIT ([LICENSE-MIT](LICENSE-MIT)); node-gyp's lines MIT ([THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md#node-gyp)) |
| `tooling/blacksand-t3/lib/files/migrations/node-pre-gyp-tar8.patch` | Blacksand's patch to @mapbox/node-pre-gyp 2.0.3; its context and removed lines are node-pre-gyp's | Blacksand's lines MIT ([LICENSE-MIT](LICENSE-MIT)); node-pre-gyp's lines BSD-3-Clause ([THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md#mapboxnode-pre-gyp)) |
| `tooling/blacksand-t3/test/fixtures/sharp-0.35.5/LICENSE`, `operation.cjs.gz`, `operation.mjs.gz` | sharp 0.35.5's own files, byte for byte, from its npm tarball | Apache-2.0, sharp's (its `LICENSE`, kept beside them) |
| `tooling/blacksand-t3/test/fixtures/upstream-pnpm-lock-84537c4d.yaml.gz` | T3 Code's `pnpm-lock.yaml` at one upstream commit, byte for byte | MIT, T3 Tools Inc.'s ([NOTICE](NOTICE)) |
| `tooling/blacksand-t3/test/fixtures/upstream-HandoffScratch-283517ff.ts.gz` | T3 Code's `HandoffScratch.ts` at one upstream commit, byte for byte | MIT, T3 Tools Inc.'s ([NOTICE](NOTICE)) |
| `LICENSE` | The Apache License, Version 2.0, byte for byte | its own terms |
| `LICENSE-MIT`, `NOTICE` | The MIT licence texts for Blacksand's MIT files and for T3 Code, kept as they were | their own terms |
| `THIRD_PARTY_NOTICES.md` | The notices of the third-party code quoted above | their own terms |
| Everything else, including `tooling/blacksand-t3/` (but the files above), `tooling/everblack/`, `src/`, `scripts/`, `docs/`, the root files and the brand assets in `tooling/blacksand-t3/lib/files/` | Blacksand's own work | Apache-2.0 ([LICENSE](LICENSE)) |

Short excerpts of T3 Code's source that a Blacksand file quotes (in a test's input, or a
document) remain T3 Tools Inc.'s, under MIT ([NOTICE](NOTICE)). The Apache-2.0 licence grants
no rights to the Blacksand names and marks (its section 6).

## History

These files were first published in Blacksand's core repository, all under MIT
(`LICENSE-MIT`). This repository starts from a reviewed export of the T3 parts of that
repository, with its own first commit and no history before it. Blacksand's own files are
relicensed to Apache-2.0 here by their copyright holder; the files above that become part of
T3 Code stay MIT, so a build of T3 Code stays under T3 Code's own licence.
