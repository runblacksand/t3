# Architecture decisions

Each record gives a decision's context, the decision with the alternatives it was weighed
against, and its consequences. A record changes only by a later one that says what it
replaces.

| Record | Decision |
|---|---|
| [0005](0005-signed-pr-adoption.md) | Use signed pull requests with hardware-signed merges to `main`, and retire the automated update signer *(amended by [0006](0006-floating-updates-and-drift-handoff.md); here, by [T3-0001](t3-0001-source-only-repository.md))* |
| [0006](0006-floating-updates-and-drift-handoff.md) | Allow signed floating channels with a verified floor, blocking host allowlist, local ledger/receipts, and taint-separated rule-drift handoff *(here, signed as [T3-0001](t3-0001-source-only-repository.md) says)* |
| [T3-0001](t3-0001-source-only-repository.md) | This repository: source only, a new independent root, one 1Password signing key, ordinary signed pushes |

0005 and 0006 were made in Blacksand's core repository, and are carried here because T3's
update policy rests on them. Their numbers are the core repository's. The records they
supersede (0002 to 0004) stay with the core repository, as does 0001. Records made here are
numbered `T3-`.
