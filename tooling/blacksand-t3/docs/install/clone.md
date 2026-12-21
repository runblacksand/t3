# Cloning and checking the clone

> **Applies to:** every role, macOS and Linux.

## Where to clone

Any path works, except that on a host the clone must be outside `~/Documents`,
`~/Desktop` and `~/Downloads`. The host's updater is a LaunchDaemon, and macOS
privacy controls block daemons from those folders. Make the parent folder, then clone
with the block below, from that folder, rather than with a plain `git clone`:

```sh
mkdir -p ~/src && cd ~/src
```

The repository is `https://github.com/runblacksand/t3.git`. The block clones it in
full, never with `--depth`: the first build checks the whole history, and it refuses a
shallow clone with "make a full clone (git fetch --unshallow)".

## Put it at the commit you trust

A clone holds whatever `main` points to when you clone it, and nothing in it can vouch
for itself: a clone of a lookalike repository would print the same reassuring output.
A normal `git clone` also checks files out straight away, which runs this machine's git
hooks and filters on files nobody has checked yet. So clone without checking anything
out, check the history as objects with your system's own `git` and `ssh-keygen`, and
only then check out the commit you checked, against an anchor published independently of
GitHub:

> **No anchor is published for this repository yet.** Until one is, this repository is source to read and build from:
> don't install from it or rely on its self-update. The steps below are for once it is.

The anchor gives:

- the **genesis root**: the full SHA of the repository's first commit;
- the **genesis signers**: the exact `.allowed_signers` file that commit holds, with the
  fingerprint of its one key, the maintainer's 1Password SSH key. It's the only key with
  authority to sign commits on `main`;
- the **checkpoint**: the full SHA of a known-good later commit, updated on key changes
  and major milestones.

The genesis root and every checkpoint are only in the anchor: no commit can hold its own
SHA, so this repository never names its own root. For reference, the genesis signer's
fingerprint, which never changes (the anchor is the authority; a later key rotation
changes `.allowed_signers`, not the root):

| Principal | Fingerprint |
|---|---|
| `74082460+bmjcoding@users.noreply.github.com` | `SHA256:bhuFlUFnB8tiLTFqYDDTnrE1U1Dlm+CuQ0H8tP7P+EY` |

This repository's root is its own. It isn't the root of Blacksand's core repository, and a
clone of one never updates into the other.

Don't judge a commit by its author, subject or changed files, because anyone can
write those. First set the two SHAs from the anchor, and save its signers file, byte for
byte, in a folder only you can read:

```sh
export BLACKSAND_ROOT=<root SHA from the anchor>
export BLACKSAND_CHECKPOINT=<checkpoint SHA from the anchor>
export BLACKSAND_SIGNERS=<path to the anchor's .allowed_signers, saved in a folder only you can read>
```

Then, from the folder the clone goes in (it makes `blacksand`, which mustn't exist yet):

<!-- bootstrap:begin -->
```sh
(
  set -eu
  : "${BLACKSAND_ROOT:?}" "${BLACKSAND_CHECKPOINT:?}" "${BLACKSAND_SIGNERS:?}"
  url=${BLACKSAND_REPO_URL:-https://github.com/runblacksand/t3.git}
  dir=${BLACKSAND_DIR:-blacksand}
  # One git and one ssh-keygen, named by absolute path, given only the variables
  # below: none of this shell's environment (no GIT_* override of any kind), none
  # of this machine's git configuration, and no hooks, templates or fsmonitor.
  git_bin=${BLACKSAND_GIT:-$(command -v git)}
  keygen=${BLACKSAND_SSH_KEYGEN:-$(command -v ssh-keygen)}
  case "$git_bin$keygen" in /*/*) ;; *) echo "git and ssh-keygen must be absolute paths" >&2; exit 1 ;; esac
  work=$(mktemp -d)
  trap 'rm -rf "$work"' EXIT # whether this succeeds or stops
  chmod 700 "$work"
  # HOME is that empty private folder, so no ~/.netrc login is sent; no credential
  # helper; redirects aren't followed.
  g() { /usr/bin/env -i PATH=/usr/bin:/bin HOME="$work" LANG=C GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 \
    GIT_NO_REPLACE_OBJECTS=1 GIT_TERMINAL_PROMPT=0 "$git_bin" -c core.hooksPath=/dev/null -c core.fsmonitor=false \
    -c credential.helper= -c http.followRedirects=false "$@"; }
  test ! -e "$dir"
  g clone --quiet --no-checkout --template= "$url" "$dir"
  cd "$dir"
  test "$(g rev-parse --is-shallow-repository)" = false
  # The fetched tip and the checkpoint each have exactly one first commit, the
  # published root, and the checkpoint is on the tip's history.
  tip=$(g rev-parse --verify "HEAD^{commit}")
  test "$(g rev-list --max-parents=0 "$tip")" = "$BLACKSAND_ROOT"
  test "$(g rev-list --max-parents=0 "$BLACKSAND_CHECKPOINT")" = "$BLACKSAND_ROOT"
  g merge-base --is-ancestor "$BLACKSAND_CHECKPOINT" "$tip"
  # The root lists exactly the published keys, as a regular file, and one of them signed it.
  test "$(g ls-tree "$BLACKSAND_ROOT" -- .allowed_signers | cut -c1-11)" = "100644 blob"
  g cat-file blob "$BLACKSAND_ROOT:.allowed_signers" > "$work/root.allowed_signers"
  test -s "$BLACKSAND_SIGNERS"
  cmp -s "$work/root.allowed_signers" "$BLACKSAND_SIGNERS"
  g -c gpg.format=ssh -c gpg.ssh.program="$keygen" -c gpg.ssh.allowedSignersFile="$BLACKSAND_SIGNERS" \
    verify-commit "$BLACKSAND_ROOT"
  # Only now are files written: the checkpoint's.
  g checkout --quiet -B main "$BLACKSAND_CHECKPOINT"
  test "$(g rev-parse HEAD)" = "$BLACKSAND_CHECKPOINT"
  clone_status=$(g status --porcelain --untracked-files=all)
  test -z "$clone_status"
  echo "anchored at $BLACKSAND_CHECKPOINT in $(pwd)"
)
```
<!-- bootstrap:end -->

It prints `Good "git" signature for 74082460+bmjcoding@users.noreply.github.com`, then
`anchored at` with the
checkpoint and the clone's folder. Stop on any error, and treat that clone like one that
doesn't match what was published: delete it. The checkpoint's SHA pins every file and
every commit before it, so from here on the clone's own code may run: `cd blacksand`,
and `node scripts/verify-history.ts --root "$BLACKSAND_ROOT" --no-pin-check` checks that
`HEAD`'s only first commit is that root, that a key its first parent lists signed every
first-parent commit from the root to `HEAD`, and that the files on disk are `HEAD`'s.
Never run it on a clone you haven't anchored this way to decide whether to trust it: it
reports what the clone says about itself.

From then on, the updater verifies newer signed commits and moves to them itself
([self-update](../updates/self-update.md)). To put a machine you already run back at a
commit you recorded on it ([rebuilding](../getting-started/rebuilding.md)), use that
SHA as `BLACKSAND_CHECKPOINT` in a new clone.

## The clock

blacksand-t3 measures dependency ages by this machine's clock. Before an update
relies on an age, it compares the clock with the `Date` header of an HTTPS response
from the npm registry. A clock more than 10 minutes ahead holds the update. On
macOS, keep **System Settings → General → Date & Time → Set time automatically** on.
On Linux, keep network time on.

## What the first run checks

Before its first build, `install.sh` verifies the clone's first-parent history itself. It
checks the SSH signature of every commit along `main`'s first-parent chain from the
genesis root, and confirms the repository has only that single genesis root
([self-update](../updates/self-update.md#a-fresh-clone)). Later runs start from the
recorded result. If the check fails, `install.sh` builds and schedules nothing, and prints
`refused`: for a shallow clone, run `git fetch --unshallow` and rerun; otherwise stop and
treat it like a clone that doesn't match what you recorded.

## Origin and pushing

Keep `origin` this repository's github.com URL, in one of the forms
`https://github.com/runblacksand/t3.git`, `git@github.com:runblacksand/t3.git` or
`ssh://git@github.com/runblacksand/t3.git`. Self-update fetches only
`https://github.com/runblacksand/t3.git`, anonymously over HTTPS: no login, token or
GitHub CLI. It never fetches an origin that names another repository or is an SSH host
alias, such as `git@github-work:…`. A machine with that kind of origin never takes new
commits or pins.

To push from a clone over SSH, set a push URL. You can use your SSH host alias in
place of `github.com`.

```sh
git remote set-url --push origin git@github.com:runblacksand/t3.git
```

Don't add `url.*.insteadOf`, `pushInsteadOf`, `http.*`, `credential.*`, proxy or
transport settings to the clone's own `.git/config`. Self-update refuses to fetch
while any are set ([self-update](../updates/self-update.md#fetching)). It ignores
rewrites in your global `~/.gitconfig` rather than refusing them.
