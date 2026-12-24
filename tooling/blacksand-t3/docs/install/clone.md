# Cloning and checking the clone

> **Applies to:** every role, macOS and Linux.

## Clone it

```sh
mkdir -p ~/src && cd ~/src
git clone https://github.com/runblacksand/t3.git blacksand-t3
cd blacksand-t3
```

Then run the installer ([desktop](desktop.md), [host](host.md)). Any folder works, except
that on a host it must be outside `~/Documents`, `~/Desktop` and `~/Downloads`. The host's
updater is a LaunchDaemon, and macOS privacy controls block daemons from those folders.

Don't use `--depth`: the first build checks the whole history, and it refuses a shallow
clone with "make a full clone (git fetch --unshallow)".

Your first clone trusts GitHub, as with any project you clone. From then on it doesn't have
to: every update must be signed by the maintainer's key, and your machine checks that
itself ([self-update](../updates/self-update.md)). Someone who took over the GitHub account
without that key couldn't get their own code onto your machine.

## Optional: check who signed it

To check that first clone too, compare the key that signed it with a copy of the fingerprint
you got somewhere other than this repository, such as from the maintainer. Run this in the
clone, before the installer:

<!-- signer-check:begin -->
```sh
awk '{ print $(NF-1), $NF }' .allowed_signers | ssh-keygen -lf -
git -c gpg.format=ssh -c gpg.ssh.program=ssh-keygen \
  -c gpg.ssh.allowedSignersFile="$PWD/.allowed_signers" verify-commit HEAD
```
<!-- signer-check:end -->

The first command prints one line, with the fingerprint of the only key that may sign. The
second prints `Good "git" signature` with the same fingerprint. That one signature covers
every file in the clone and all the history before it.

| Principal | Fingerprint |
|---|---|
| `74082460+bmjcoding@users.noreply.github.com` | `SHA256:bhuFlUFnB8tiLTFqYDDTnrE1U1Dlm+CuQ0H8tP7P+EY` |

The table is here for reference. A tampered copy of this page could say anything, which is
why the comparison only means something with a fingerprint from elsewhere. Don't judge a
commit by its author, subject or changed files either: anyone can write those.

## Optional: put it at a commit you recorded

This is stricter, for [rebuilding](../getting-started/rebuilding.md) a machine from values
you wrote down on one you trust. It checks the history as objects, with your system's own
`git` and `ssh-keygen`, before it writes any file, so none of this machine's git hooks or
filters run on files nobody has checked. You need:

- the **root**: `git rev-list --max-parents=0 HEAD`, the full SHA of the first commit;
- the **checkpoint**: `git rev-parse HEAD`, the full SHA of the commit to start from;
- the **signers**: `git show <root>:.allowed_signers`, saved byte for byte in a folder only
  you can read.

```sh
export BLACKSAND_ROOT=<the root SHA you recorded>
export BLACKSAND_CHECKPOINT=<the checkpoint SHA you recorded>
export BLACKSAND_SIGNERS=<path to the signers file you saved>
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
checkpoint and the clone's folder. Stop on any error and delete that clone: it isn't
what you recorded. The checkpoint's SHA pins every file and
every commit before it, so from here on the clone's own code may run: `cd blacksand`,
and `node scripts/verify-history.ts --root "$BLACKSAND_ROOT" --no-pin-check` checks that
`HEAD`'s only first commit is that root, that a key its first parent lists signed every
first-parent commit from the root to `HEAD`, and that the files on disk are `HEAD`'s.
It can't tell you whether to trust a clone you haven't checked some other way: it reports
what the clone says about itself.

From then on, the updater verifies newer signed commits and moves to them itself
([self-update](../updates/self-update.md)). 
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
